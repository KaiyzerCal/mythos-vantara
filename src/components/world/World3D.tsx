// The city in real 3D: fly around it, or walk its streets among the residents. Same data and taps as the flat map.
// The looks live in ./city3d: sky and sea, streets and plants, buildings, and the residents' bodies.
import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { type Building, type Npc } from "@/lib/world";
import { MAP_BLOCKS, key } from "@/lib/city";
import { type Focus, type Pick, type Scene } from "./WorldMap";
import { artKey, type Art } from "@/hooks/useOasisArt";
import { Batch, Spots, buildingSheet, clear, clock, halo, surface, tint } from "./city3d/kit";
import { makeIslets, makeMotes, makeSea, makeSky, makeSkyline, makeTraffic, moodFor, type Mote } from "./city3d/sky";
import { palm, plotOnly, raise, scaffold, stage as stand } from "./city3d/buildings";
import { PLOT, layLand, solidMaterial } from "./city3d/streets";
import { GESTURES, makeBody, makeFlat, nameTag, outfitFor, pose, type Body, type Gesture } from "./city3d/people";
import { loadCast, makeRig, type Cast } from "./city3d/cast";

/** A building stands on a 3x3 plot; this is its middle. */
const centre = (b: Building) => new THREE.Vector3(b.at[0] * 4 + 2.5, 0, b.at[1] * 4 + 2.5);
const solid = (color: THREE.ColorRepresentation, glow = 0) => new THREE.MeshLambertMaterial({ color, emissive: color, emissiveIntensity: glow });
function mesh(geometry: THREE.BufferGeometry, material: THREE.Material, x: number, y: number, z: number, id?: Pick) {
  const m = new THREE.Mesh(geometry, material);
  m.position.set(x, y, z);
  if (id) m.userData.pick = id;
  return m;
}

/** Names keep about the same size on screen near and far, so they never cover what they name. */
function fit(tags: THREE.Object3D[], camera: THREE.Camera, at = new THREE.Vector3()) {
  for (const o of tags) {
    const size = o.userData.size as [number, number];
    const k = THREE.MathUtils.clamp(camera.position.distanceTo(o.getWorldPosition(at)) / 24, 0.28, 1.25);
    o.scale.set(size[0] * k, size[1] * k, 1);
  }
}

interface Block { g: THREE.Group; box: THREE.Box3; hidden: boolean }
/** Whatever stands between the camera and you turns see-through, so you never lose yourself behind it. */
function seeThrough(blocks: Block[], camera: THREE.Camera, you: THREE.Vector3 | null) {
  const ray = new THREE.Ray(), hit = new THREE.Vector3();
  const reach = you ? camera.position.distanceTo(you) : 0;
  if (you) ray.set(camera.position, you.clone().sub(camera.position).normalize());
  for (const b of blocks) {
    const hides = !!you && (b.box.containsPoint(camera.position) || (!!ray.intersectBox(b.box, hit) && hit.distanceTo(camera.position) < reach));
    if (hides === b.hidden) continue;
    b.hidden = hides;
    b.g.traverse((o: any) => {
      const m = o.material as THREE.Material | undefined;
      if (!m) return;
      if ((m as THREE.ShaderMaterial).isShaderMaterial) { o.visible = !hides; return; }
      m.userData.was ??= { transparent: m.transparent, opacity: m.opacity, depthWrite: m.depthWrite };
      m.transparent = hides || m.userData.was.transparent;
      m.opacity = hides ? 0.14 * m.userData.was.opacity : m.userData.was.opacity;
      m.depthWrite = hides ? false : m.userData.was.depthWrite;
      m.needsUpdate = true;
    });
  }
}

/** A resident with a rigged body in place of the simple one. */
function rigged(cast: Cast, id: string, color: string): Body {
  const rig = makeRig(cast, id, color), g = new THREE.Group();
  g.add(rig.scene);
  return { g, mesh: new THREE.SkinnedMesh(), bones: {} as Body["bones"], go: 0, beat: 0, seed: (id.length * 7) % 6, rig };
}

/** A painted picture standing on the ground, always turned to the camera. */
function picture(img: HTMLImageElement, longest: number, id: Pick) {
  const map = new THREE.Texture(img);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  map.needsUpdate = true;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map, alphaTest: 0.08, fog: false, toneMapped: false }));
  const k = longest / Math.max(img.width, img.height);
  sprite.scale.set(img.width * k, img.height * k, 1);
  sprite.center.set(0.5, 0.06);
  sprite.userData.pick = id;
  return sprite;
}

interface Walker { id: string; body: Body; tag: THREE.Object3D; tx: number; tz: number; side: [number, number]; speed: number; pace: number; act: Gesture; rest: number; chat: number; heading: number }
function turn(w: Walker, size: number) {
  const x = Math.round(w.tx - 0.5), z = Math.round(w.tz - 0.5);
  const options = [[4, 0], [-4, 0], [0, 4], [0, -4]].map(([dx, dz]) => [x + dx, z + dz]).filter(([a, b]) => a >= 0 && b >= 0 && a < size && b < size);
  const [a, b] = options[Math.floor(Math.random() * options.length)];
  w.tx = a + 0.5 + w.side[0]; w.tz = b + 0.5 + w.side[1];
}
/** Turns someone towards a direction the short way round, instead of snapping. */
function face(g: THREE.Object3D, dx: number, dz: number, ease = 1) {
  if (!dx && !dz) return;
  const gap = Math.atan2(dx, dz) - g.rotation.y;
  g.rotation.y += Math.atan2(Math.sin(gap), Math.cos(gap)) * ease;
}

/** The soft shadow and the faint light someone carries with them. */
function underfoot(color: string) {
  const dark = new Spots(), glow = new Spots(), g = new THREE.Group();
  dark.add("#ffffff", 0.75, 0.05, 0.016, -0.03, 0.62, 0.5); glow.add(color, 0.3, 0, 0.018, 0, 1.15);
  const [a, b] = [dark.mesh(true), glow.mesh()];
  a.raycast = b.raycast = () => {};
  return g.add(a, b);
}

/** A hooded shade waiting at the edge of the city for an overdue quest. */
function shade() {
  const b = new Batch();
  b.add(new THREE.LatheGeometry([[0.5, 0], [0.4, 0.12], [0.3, 0.5], [0.24, 0.85], [0.2, 1.05], [0.17, 1.2], [0, 1.42]].map(([r, y]) => new THREE.Vector2(r, y)), 9), "#4a1428", { ao: false });
  b.add(new THREE.SphereGeometry(0.15, 10, 8), "#0b0309", { y: 1.12, z: 0.1, ao: false });
  for (const s of [1, -1]) b.ball(0.032, s * 0.055, 1.14, 0.235, "#ff3b3b", { glow: 3, ao: false }, 6).add(new THREE.ConeGeometry(0.05, 0.34, 6), "#2a0a18", { x: s * 0.16, y: 1.42, rz: -s * 0.5, ao: false }).add(new THREE.ConeGeometry(0.07, 0.5, 6), "#5c1830", { x: s * 0.33, y: 0.72, z: 0.1, rz: s * 2.6, ao: false });
  return b.geometry();
}

interface World {
  renderer: THREE.WebGLRenderer; camera: THREE.PerspectiveCamera; controls: OrbitControls; things: THREE.Group; people: THREE.Group; chosen: THREE.Group; blocks: Block[];
  tags: THREE.Object3D[]; walkers: Walker[]; you: Body; youTag: THREE.Object3D; pulses: THREE.Object3D[]; spins: THREE.Object3D[]; size: number; land: number;
  env: THREE.Texture | null; low: boolean; light: (size: number) => void;
  walk: boolean; goal: THREE.Vector3 | null; follow: string | null; stick: { x: number; y: number }; met: string | null;
}

export default function World3D({ scene, buildings, levels, npcs, selected, focus, onPick, onFail, art: arriving }: {
  art: Art;
  scene: Scene; buildings: Building[]; levels: Record<string, number>; npcs: Npc[]; selected: Pick | null; focus: Focus | null;
  onPick: (p: Pick | null) => void; onFail: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const world = useRef<World | null>(null);
  const live = useRef({ scene, buildings, selected, onPick });
  live.current = { scene, buildings, selected, onPick };
  const [walking, setWalking] = useState(false);
  // Pictures arrive one by one; waiting for a pause means the city is rebuilt once, not for each of them.
  const [art, setArt] = useState(arriving);
  useEffect(() => {
    const wait = window.setTimeout(() => setArt(arriving), 300);
    return () => window.clearTimeout(wait);
  }, [arriving]);
  const [knob, setKnob] = useState({ x: 0, y: 0 });

  useEffect(() => {
    const el = box.current!;
    let renderer: THREE.WebGLRenderer;
    try { renderer = new THREE.WebGLRenderer({ antialias: true }); } catch { onFail(); return; }
    // A phone with a weak chip gets fewer pixels, smaller shadows and sparser grass.
    const low = window.matchMedia?.("(pointer: coarse)").matches || ((navigator as any).deviceMemory ?? 8) <= 4;
    let sharp = Math.min(window.devicePixelRatio, low ? 1.25 : 1.75);
    renderer.setPixelRatio(sharp);
    renderer.toneMapping = THREE.NeutralToneMapping;
    renderer.toneMappingExposure = 1.12;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.shadowMap.autoUpdate = false; // the city stands still, so its shadows are drawn only when it changes
    el.appendChild(renderer.domElement);
    const stage = new THREE.Scene();
    const mood = moodFor(new Date().getHours());
    stage.background = new THREE.Color(mood.fog);
    stage.fog = new THREE.Fog(mood.fog, 42, 150);
    const sky = new THREE.Group(), dome = makeSky(mood, low ? 1024 : 2048);
    sky.add(dome, makeSkyline(mood));
    stage.add(sky);
    // windows and puddles mirror this sky, caught once in a tiny cube
    const mirror = new THREE.WebGLCubeRenderTarget(low ? 32 : 64, { generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
    new THREE.CubeCamera(1, 500, mirror).update(renderer, stage);
    const sea = makeSea(mood);
    stage.add(sea.mesh, new THREE.HemisphereLight(mood.above, mood.below, mood.fill));
    const sun = new THREE.DirectionalLight(mood.sun, mood.sunPower);
    sun.castShadow = true;
    sun.shadow.mapSize.setScalar(1024);
    sun.shadow.bias = -0.0006;
    sun.shadow.normalBias = 0.035;
    sun.shadow.intensity = 0.82;
    const glowSide = new THREE.DirectionalLight(mood.night ? "#7a4dff" : "#ff7ab8", 0.55); // a second, coloured edge from across the water
    glowSide.position.set(0.8, 0.35, -0.6);
    stage.add(sun, sun.target, glowSide);
    const light = (size: number) => {
      const c = size / 2, r = size * 0.72;
      sun.target.position.set(c, 0, c);
      sun.position.copy(mood.sunAt).normalize().multiplyScalar(60).add(sun.target.position);
      Object.assign(sun.shadow.camera, { left: -r, right: r, top: r, bottom: -r, near: 10, far: 110 });
      sun.shadow.camera.updateProjectionMatrix();
      sea.fit(size);
      renderer.shadowMap.needsUpdate = true;
    };
    const islets = new THREE.Mesh(makeIslets(palm, low).geometry(), surface({ map: buildingSheet().map, side: THREE.DoubleSide }));
    const traffic = makeTraffic(low ? 10 : 18);
    stage.add(islets, traffic.mesh);
    const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 700);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.target.set(8.5, 0.6, 8.5);
    // opens lower than a map would, with the sea and far shore behind the roofs
    const tallScreen = el.clientHeight > el.clientWidth;
    camera.position.set(8.5, 0, 8.5).add(tallScreen ? new THREE.Vector3(16.5, 18, 16.5) : new THREE.Vector3(15.2, 10.4, 15.2));
    controls.minDistance = 4;
    controls.maxDistance = 70;
    controls.maxPolarAngle = Math.PI * 0.47; // never under the ground
    controls.screenSpacePanning = false;
    const things = new THREE.Group(), people = new THREE.Group(), chosen = new THREE.Group();
    const you = makeBody(outfitFor("operator", "#facc15"));
    const youTag = nameTag("You", "#facc15", 0.34);
    youTag.position.y = 1.3;
    you.g.add(youTag, underfoot("#facc15"));
    you.g.position.set(8.5, 0, 8.5);
    you.g.visible = false;
    stage.add(things, people, chosen, you.g);
    const w: World = (world.current = { renderer, camera, controls, things, people, chosen, blocks: [], tags: [], walkers: [], you, youTag, pulses: [], spins: [], size: 17, land: 17, env: low ? null : mirror.texture, low, light, walk: false, goal: null, follow: null, stick: { x: 0, y: 0 }, met: null });

    const resize = () => {
      const width = el.clientWidth || 1, height = el.clientHeight || 1;
      renderer.setSize(width, height);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      const tall = height * renderer.getPixelRatio() / (2 * Math.tan((camera.fov * Math.PI) / 360));
      stage.traverse((o: any) => { if (o.isPoints && o.material.uniforms?.uTall) o.material.uniforms.uTall.value = tall; });
      w.things.userData.tall = tall;
    };
    resize();
    const watch = new ResizeObserver(resize);
    watch.observe(el);

    const keys = new Set<string>();
    const typing = (e: KeyboardEvent) => /input|textarea|select/i.test((e.target as HTMLElement)?.tagName ?? "");
    const keydown = (e: KeyboardEvent) => { if (w.walk && !typing(e) && /^(Arrow|Key[WASD])/.test(e.code)) { keys.add(e.code); e.preventDefault(); } };
    const keyup = (e: KeyboardEvent) => keys.delete(e.code);
    window.addEventListener("keydown", keydown);
    window.addEventListener("keyup", keyup);

    // A tap picks what it lands on, or walks there; a drag only turns the camera.
    let down = { x: 0, y: 0 };
    const press = (e: PointerEvent) => { down = { x: e.clientX, y: e.clientY }; w.follow = null; };
    const release = (e: PointerEvent) => {
      if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 8) return;
      const r = renderer.domElement.getBoundingClientRect();
      const ray = new THREE.Raycaster();
      ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
      const { scene } = live.current;
      const hit = ray.intersectObjects([people, things], true).find((h) => h.object.userData.pick || h.object.userData.ground);
      const pick = hit?.object.userData.pick as Pick | undefined;
      if (pick && !scene.placing) return live.current.onPick(pick);
      if (!hit) return live.current.onPick(null);
      const block = `${Math.floor(hit.point.x / 4)},${Math.floor(hit.point.z / 4)}`;
      if (scene.placing || scene.edge.has(block)) return live.current.onPick(scene.open.has(block) || scene.edge.has(block) ? { kind: "block", id: block } : null);
      if (w.walk) w.goal = new THREE.Vector3(hit.point.x, 0, hit.point.z);
      live.current.onPick(null);
    };
    renderer.domElement.addEventListener("pointerdown", press);
    renderer.domElement.addEventListener("pointerup", release);

    const blocked = (x: number, z: number) => x < 0.1 || z < 0.1 || x > w.size + 3 || z > w.size + 3 || live.current.buildings.some((b) => {
      const c = centre(b);
      return Math.abs(x - c.x) < 1.2 && Math.abs(z - c.z) < 1.2;
    });

    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    clock.value = 12;
    /** Moves you by the joystick, the keys or towards a tapped spot, and keeps the camera with you. */
    const stroll = (dt: number, t: number) => {
      const at = you.g.position;
      const dx = w.stick.x + (keys.has("KeyD") || keys.has("ArrowRight") ? 1 : 0) - (keys.has("KeyA") || keys.has("ArrowLeft") ? 1 : 0);
      const dy = w.stick.y + (keys.has("KeyS") || keys.has("ArrowDown") ? 1 : 0) - (keys.has("KeyW") || keys.has("ArrowUp") ? 1 : 0);
      let move = new THREE.Vector3();
      if (dx || dy) {
        w.goal = null;
        // "up" means away from the camera
        const ahead = new THREE.Vector3().subVectors(controls.target, camera.position).setY(0).normalize();
        move = ahead.clone().multiplyScalar(-dy).add(new THREE.Vector3(-ahead.z, 0, ahead.x).multiplyScalar(dx));
        if (move.length() > 1) move.normalize();
      } else if (w.goal) {
        move.subVectors(w.goal, at).setY(0);
        if (move.length() < 0.15) { w.goal = null; move.set(0, 0, 0); } else move.normalize();
      }
      const moving = move.lengthSq() > 0.01;
      if (moving) {
        const step = move.multiplyScalar(3.2 * dt);
        const before = at.clone();
        if (!blocked(at.x + step.x, at.z)) at.x += step.x;
        if (!blocked(at.x, at.z + step.z)) at.z += step.z;
        if (before.distanceTo(at) < 0.001) w.goal = null;
        face(you.g, step.x, step.z, Math.min(1, dt * 12));
      }
      const onPlot = ((at.x % 4) + 4) % 4 > 1 && ((at.z % 4) + 4) % 4 > 1;
      at.y += ((onPlot ? PLOT : 0) - at.y) * Math.min(1, dt * 14);
      pose(you, t, dt, moving ? 2.6 * Math.min(1, Math.hypot(dx, dy) || 1) : 0, "idle", still);
      const shift = at.clone().setY(0.6).sub(controls.target).multiplyScalar(Math.min(1, dt * 8));
      controls.target.add(shift);
      camera.position.add(shift);
    };

    let frame = 0, before = performance.now();
    let slow = 0, seen = 0;
    const draw = (now: number) => {
      frame = requestAnimationFrame(draw);
      const dt = Math.min(0.05, (now - before) / 1000);
      before = now;
      const t = now / 1000;
      if (!still) clock.value += dt;
      // A phone that cannot keep up draws fewer pixels rather than fewer frames.
      if (!document.hidden && ++seen > 30) {
        slow = slow * 0.96 + (dt > 0.038 ? 0.04 : 0);
        if (slow > 0.7 && sharp > 1) { sharp = Math.max(1, sharp - 0.25); slow = 0; seen = 0; renderer.setPixelRatio(sharp); resize(); }
      }
      for (const n of w.walkers) {
        const g = n.body.g, p = g.position;
        // Someone you walk up to stops, turns to you, waves and opens their card.
        const away = w.walk ? p.distanceTo(you.g.position) : Infinity;
        if (away < 1.3) {
          face(g, you.g.position.x - p.x, you.g.position.z - p.z, Math.min(1, dt * 8));
          if (w.met !== n.id) { w.met = n.id; n.rest = t + 2.4; n.act = "wave"; live.current.onPick({ kind: "npc", id: n.id }); }
          else if (t > n.rest) n.act = Math.floor(t / 4) % 2 ? "talk" : "listen";
          pose(n.body, t, dt, 0, n.act, still);
          continue;
        }
        if (w.met === n.id && away > 2.5) w.met = null;
        if (still) { pose(n.body, 1, 1, 0, "idle", true); continue; }
        // Two who cross paths stop for a word, taking turns to speak.
        if (t > n.chat) {
          const other = w.walkers.find((m) => m !== n && t > m.chat && m.body.g.position.distanceTo(p) < 0.95);
          if (other) for (const [one, two] of [[n, other], [other, n]]) { one.rest = t + 7; one.chat = t + 30; one.act = one === n ? "talk" : "listen"; one.heading = Math.atan2(two.body.g.position.x - one.body.g.position.x, two.body.g.position.z - one.body.g.position.z); }
        }
        if (t < n.rest) {
          if (n.act === "talk" || n.act === "listen") face(g, Math.sin(n.heading), Math.cos(n.heading), Math.min(1, dt * 6));
          const swap = n.rest - t < 3.5 && n.rest - t > 0.8 && n.chat - t > 23;
          pose(n.body, t, dt, 0, swap ? (n.act === "talk" ? "listen" : n.act === "listen" ? "talk" : n.act) : n.rest - t < 0.8 ? "idle" : n.act, false);
          continue;
        }
        const dx = n.tx - p.x, dz = n.tz - p.z, d = Math.hypot(dx, dz);
        n.pace += (n.speed - n.pace) * Math.min(1, dt * 3);
        const step = n.pace * dt;
        if (d <= step) {
          p.x = n.tx; p.z = n.tz; turn(n, w.size);
          if (Math.random() < 0.45) { n.rest = t + 3 + Math.random() * 4; n.act = GESTURES[Math.floor(Math.random() * GESTURES.length)]; n.pace = 0; }
        } else { p.x += (dx / d) * step; p.z += (dz / d) * step; face(g, dx, dz, Math.min(1, dt * 7)); }
        pose(n.body, t, dt, n.pace, "idle", false);
      }
      if (w.walk) stroll(dt, t);
      else if (w.follow) {
        const walker = w.walkers.find((n) => n.id === w.follow);
        const b = live.current.buildings.find((v) => v.id === w.follow);
        const to = walker?.body.g.position ?? (b ? centre(b) : null);
        if (to) {
          const shift = to.clone().sub(controls.target).multiplyScalar(Math.min(1, dt * 4));
          controls.target.add(shift);
          camera.position.add(shift);
          const off = camera.position.clone().sub(controls.target);
          if (off.length() > 11) camera.position.copy(controls.target).add(off.setLength(off.length() - (off.length() - 11) * Math.min(1, dt * 3)));
        }
      }
      if (!still) {
        for (const o of w.pulses) { o.scale.setScalar(1 + Math.sin(now / 300) * 0.2); o.rotation.y = t; }
        for (const o of w.spins) o.rotation.y = t * 0.4;
        dome.rotation.y = Math.sin(t * 0.004) * 0.06;
      }
      traffic.fly(still ? 20 : t, w.land);
      controls.update();
      seeThrough(w.blocks, camera, w.walk ? you.g.position.clone().setY(0.7) : null);
      fit(w.tags, camera);
      fit(w.walkers.map((n) => n.tag), camera);
      if (w.walk) fit([youTag], camera);
      renderer.render(stage, camera);
    };
    frame = requestAnimationFrame(draw);

    return () => {
      cancelAnimationFrame(frame);
      watch.disconnect();
      window.removeEventListener("keydown", keydown);
      window.removeEventListener("keyup", keyup);
      controls.dispose();
      clear(stage);
      mirror.dispose();
      sun.shadow.map?.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
      world.current = null;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Rebuild what stands on the ground only when it changes, so the camera stays where you left it.
  const signature = JSON.stringify([
    buildings.map((b) => [b.id, b.at, levels[b.id], b.name]), [...scene.open], [...scene.edge], scene.era, scene.placing, scene.layer,
    [...scene.markers], scene.raids.length, Object.entries(scene.progress).map(([id, p]) => [id, Math.round(p * 20)]),
    scene.layer === "happiness" ? scene.moods : null, scene.layer === "income" ? scene.incomes : null, Object.keys(art).length,
  ]);
  useEffect(() => {
    const w = world.current;
    if (!w) return;
    clear(w.things);
    w.pulses = [];
    w.blocks = [];
    w.tags = [];
    w.spins = [];
    const used = new Set(buildings.map((b) => key(b.at)));
    const last = Math.max(3, ...[...scene.open, ...scene.edge].flatMap((k) => k.split(",").map(Number)), ...buildings.flatMap((b) => b.at));
    const extent = Math.min(MAP_BLOCKS * 4 + 1, last * 4 + 5);
    w.size = Math.max(3, ...buildings.flatMap((b) => b.at)) * 4 + 5;
    w.land = extent;
    const tag = (text: string, color: string, size: number, x: number, y: number, z: number) => { const s = nameTag(text, color, size); s.position.set(x, y, z); w.tags.push(s); w.things.add(s); return s; };
    const { group, lights, shade: dark } = layLand({ extent, era: scene.era, open: scene.open, edge: scene.edge, used, low: w.low, env: w.env });
    w.things.add(group);
    const smoke: Mote[] = [], sparks: Mote[] = [];
    for (const k of scene.edge) {
      const [x, z] = k.split(",").map(Number);
      tag("?", "#9fb2e8", 0.6, x * 4 + 2.5, 0.75, z * 4 + 2.5);
      // land nobody has explored lies under drifting mist
      smoke.push({ at: [x * 4 + 2.2, 0.15, z * 4 + 2.2], go: [0.1, 0.04, 0.05], life: 14, size: 1.9, color: "#8d9fe0", n: w.low ? 3 : 6, spread: 3.4 });
      lights.add("#5a7dff", 0.3, x * 4 + 2.5, 0.01, z * 4 + 2.5, 3);
    }
    for (const k of scene.open) if (!used.has(k)) { const [x, z] = k.split(",").map(Number); sparks.push({ at: [x * 4 + 2.5, 0.35, z * 4 + 2.5], go: [0.05, 0.1, 0.05], life: 7, size: 0.085, color: "#f2ff9a", n: 7, spread: 2.6 }); }
    if (scene.placing) for (const k of scene.open) {
      if (used.has(k)) continue;
      const [x, z] = k.split(",").map(Number);
      const plot = mesh(new THREE.BoxGeometry(2.9, 0.06, 2.9), new THREE.MeshBasicMaterial({ color: "#22d3ee", transparent: true, opacity: 0.35 }), x * 4 + 2.5, PLOT + 0.05, z * 4 + 2.5);
      plot.userData.ground = true;
      w.things.add(plot);
    }
    for (const b of buildings) {
      const level = levels[b.id] ?? 1;
      const at = centre(b).setY(PLOT);
      const id: Pick = { kind: "building", id: b.id };
      const img = level ? art[artKey("building", b.id, "kind" in b)] : undefined;
      const g = new THREE.Group();
      const body = (made: Batch) => { const m = mesh(made.geometry(), solidMaterial(buildingSheet(), w.env), 0, 0, 0, id); m.castShadow = m.receiveShadow = true; g.add(m); return m; };
      const here = (m: Mote): Mote => ({ ...m, at: [m.at[0] + at.x, m.at[1] + at.y, m.at[2] + at.z] });
      let top: number;
      if (img) {
        body(stand(b));
        const long = (b.id === "core" ? 4.2 : 3) + level * 0.22, painted = picture(img, long, id), high = (img.height / Math.max(img.width, img.height)) * long;
        painted.position.y = 0.3;
        // the picture is flat and turns with you, so a stand-in casts its shadow
        const ghost = mesh(new THREE.CylinderGeometry(high * 0.12, painted.scale.x * 0.36, high * 0.92, 8), new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false }), 0, 0.2 + high * 0.46, 0);
        ghost.castShadow = true; ghost.raycast = () => {};
        const aura = halo(b.color, high * 1.55, 0.34);
        aura.position.y = high * 0.45; aura.renderOrder = -1; aura.raycast = () => {};
        g.add(aura, painted, ghost);
        top = high + 0.35;
        sparks.push({ at: [at.x, 0.4, at.z], go: [0, 0.4, 0], life: 4.5, size: 0.085, color: b.color, n: 12, spread: 2.4 });
      } else if (level) {
        const made = raise(b, level), m = body(made.solid);
        for (const extra of made.extras) { extra.userData.pick = id; g.add(extra); }
        for (const { part, y } of made.spin) { const o = mesh(part.geometry(), surface(), 0, y, 0, id); w.spins.push(o); g.add(o); }
        for (const mote of made.motes) (mote.color === "#b9b6d6" ? smoke : sparks).push(here(mote));
        m.geometry.computeBoundingBox();
        top = m.geometry.boundingBox!.max.y + 0.15;
      } else {
        body(plotOnly(b));
        const edges = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1.9, 1.1, 1.9)), new THREE.LineBasicMaterial({ color: b.color, transparent: true, opacity: 0.55 }));
        edges.position.y = 0.62; edges.raycast = () => {};
        g.add(edges);
        top = 1.35;
      }
      if (level) { lights.add(b.color, 0.42, at.x, PLOT + 0.014, at.z, 5.2); lights.add("#ffca85", 0.35, at.x, PLOT + 0.016, at.z + 1.35, 1.5); lights.add("#ffca85", 0.35, at.x + 1.35, PLOT + 0.016, at.z, 1.5); }
      dark.add("#ffffff", 0.72, at.x, PLOT + 0.01, at.z, 4.1);
      g.position.copy(at);
      w.things.add(g);
      // only the building itself can hide you, not the light around it
      w.blocks.push({ g, box: new THREE.Box3(new THREE.Vector3(at.x - 1.3, 0, at.z - 1.3), new THREE.Vector3(at.x + 1.3, top - 0.3, at.z + 1.3)), hidden: false });
      const progress = scene.progress[b.id];
      if (progress !== undefined) {
        const height = Math.max(1 + progress * 1.5, Math.min(top, 2.4));
        const frame = mesh(scaffold(height, true).geometry(), solidMaterial(buildingSheet(), null), at.x, PLOT, at.z, id);
        frame.castShadow = true;
        w.things.add(frame);
        sparks.push({ at: [at.x + 0.6, 0.9, at.z + 0.9], go: [0.3, 0.9, 0.2], life: 0.8, size: 0.07, color: "#ffc04d", n: 14, spread: 0.3, fall: 3 });
        tag(`building ${Math.round(progress * 100)}%`, "#f59e0b", 0.38, at.x, top + 0.62, at.z);
      }
      tag(level ? `${b.name} · ${level}` : `${b.name} · unbuilt`, b.color, 0.42, at.x, top + PLOT, at.z);
      if (scene.layer === "happiness") {
        const mood = scene.moods[b.id] ?? 60;
        w.things.add(mesh(new THREE.BoxGeometry(3, 0.05, 3), new THREE.MeshBasicMaterial({ color: mood >= 75 ? "#22c55e" : mood >= 45 ? "#f59e0b" : "#ef4444", transparent: true, opacity: 0.55 }), at.x, 0.13, at.z));
      }
      if (scene.layer === "income" && scene.incomes[b.id]) tag(`+${scene.incomes[b.id]}/h`, "#fde68a", 0.4, at.x, top + 0.62, at.z);
      if (scene.markers.has(b.id)) {
        const dot = mesh(new THREE.OctahedronGeometry(0.26), solid("#22d3ee", 1), at.x, top + 1.1, at.z, id);
        dot.add(halo("#22d3ee", 1.5, 0.7));
        w.pulses.push(dot);
        w.things.add(dot);
      }
    }
    scene.raids.slice(0, 5).forEach((raid, i) => {
      const id: Pick = { kind: "raid", id: raid.id };
      const x = 3 + i * 2.5, z = 17.6;
      const wraith = mesh(shade(), surface({ side: THREE.DoubleSide }, { rim: "#ff2d4a" }), x, 0, z, id);
      wraith.castShadow = true;
      w.things.add(wraith);
      lights.add("#ff2038", 0.8, x, 0.02, z, 2.6);
      smoke.push({ at: [x, 0.1, z], go: [0, 0.22, 0], life: 3.5, size: 0.42, color: "#3a0c22", n: 8, spread: 0.7 });
      sparks.push({ at: [x, 0.2, z], go: [0, 0.5, 0], life: 2.4, size: 0.07, color: "#ff4050", n: 8, spread: 0.9 });
      if (scene.layer === "raids") w.pulses.push(wraith);
    });
    const points = [makeMotes(smoke, true), makeMotes(sparks, false)];
    for (const p of points) { (p.material as THREE.ShaderMaterial).uniforms.uTall.value = w.things.userData.tall ?? 800; p.raycast = () => {}; }
    const pools = lights.mesh(), shadows = dark.mesh(true);
    pools.raycast = shadows.raycast = () => {};
    w.things.add(shadows, pools, ...points);
    w.light(extent);
  }, [signature]); // eslint-disable-line react-hooks/exhaustive-deps

  // The chosen building stands in a column of light. Kept apart, so a tap never rebuilds the city.
  useEffect(() => {
    const w = world.current;
    if (!w) return;
    clear(w.chosen);
    const b = selected?.kind === "building" && buildings.find((v) => v.id === selected.id);
    if (!b) return;
    const ring = mesh(new THREE.TorusGeometry(2.05, 0.05, 8, 64), new THREE.MeshBasicMaterial({ color: "#ffffff", toneMapped: false }), 0, 0.16, 0);
    ring.rotation.x = Math.PI / 2;
    const beam = mesh(new THREE.CylinderGeometry(2.05, 2.05, 1.2, 48, 1, true), new THREE.MeshBasicMaterial({ color: b.color, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending }), 0, 0.75, 0);
    const pool = new Spots();
    pool.add("#ffffff", 0.22, 0, PLOT + 0.02, 0, 6);
    w.chosen.add(ring, beam, pool.mesh());
    w.chosen.position.copy(centre(b));
  }, [selected, signature]); // eslint-disable-line react-hooks/exhaustive-deps

  const [cast, setCast] = useState<Cast | null>(null);
  useEffect(() => {
    let gone = false;
    loadCast().then((c) => { if (!gone) setCast(c); }).catch((e) => console.warn("[oasis] characters did not load:", e));
    return () => { gone = true; };
  }, []);

  // your own body swaps over as soon as the characters arrive
  useEffect(() => {
    const you = world.current?.you;
    if (!you || !cast || you.rig) return;
    you.rig = makeRig(cast, "operator", "#facc15");
    you.mesh.visible = false;
    you.g.add(you.rig.scene);
  }, [cast]);

  const who = JSON.stringify([!!cast, ...npcs.map((n) => [n.id, n.name, n.color, !!art[artKey("npc", n.id)]])]);
  useEffect(() => {
    const w = world.current;
    if (!w) return;
    const stood = new Map(w.walkers.map((n) => [n.id, n.body.g.position.clone()]));
    clear(w.people);
    w.walkers = npcs.map((npc, i) => {
      const img = art[artKey("npc", npc.id)], id: Pick = { kind: "npc", id: npc.id };
      // rigged characters when they have loaded; otherwise the painting, or a simple body
      const body = cast ? rigged(cast, npc.id, npc.color) : img ? makeFlat(picture(img, 1.45, id), npc.id) : makeBody(outfitFor(npc.id, npc.color)), tag = nameTag(npc.name.split(" — ")[0], npc.color, 0.34);
      tag.position.y = cast ? 1.48 : img ? 1.5 : 1.28;
      tag.userData.pick = id;
      // a plain invisible shape takes the taps, which is far cheaper than testing a moving body
      const reach = mesh(new THREE.CapsuleGeometry(0.32, 0.7, 2, 6), new THREE.MeshBasicMaterial(), 0, 0.65, 0, id);
      reach.visible = false;
      body.mesh.raycast = () => {};
      body.g.add(tag, reach, underfoot(npc.color));
      const side: [number, number] = [((i % 3) - 1) * 0.2, (((i + 1) % 3) - 1) * 0.2];
      body.g.position.set(((i * 4) % 17) + 0.5, 0, ((Math.floor(i / 5) * 4) % 17) + 0.5);
      const was = stood.get(npc.id);
      if (was) body.g.position.copy(was);
      w.people.add(body.g);
      const p = body.g.position;
      const walker: Walker = { id: npc.id, body, tag, side, tx: Math.round(p.x - 0.5) + 0.5, tz: Math.round(p.z - 0.5) + 0.5, speed: 0.55 + (i % 4) * 0.12, pace: 0, act: "idle", rest: 0, chat: 0, heading: 0 };
      turn(walker, w.size);
      return walker;
    });
  }, [who]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { if (world.current && focus) world.current.follow = focus.id; }, [focus]);

  const setWalk = (on: boolean) => {
    const w = world.current;
    if (!w) return;
    w.walk = on;
    w.goal = null;
    w.follow = null;
    w.met = null;
    w.you.g.visible = on;
    w.controls.enablePan = !on;
    w.controls.maxDistance = on ? 14 : 70;
    w.controls.minDistance = on ? 3 : 4;
    const target = on ? w.you.g.position.clone().setY(0.6) : w.controls.target.clone();
    w.controls.target.copy(target);
    w.camera.position.copy(target).add(on ? new THREE.Vector3(0, 3.4, 5.2) : new THREE.Vector3(13.5, 17, 13.5));
    setWalking(on);
  };

  const steer = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    let x = (e.clientX - r.left - r.width / 2) / (r.width / 2), y = (e.clientY - r.top - r.height / 2) / (r.height / 2);
    const long = Math.hypot(x, y);
    if (long > 1) { x /= long; y /= long; }
    if (world.current) world.current.stick = { x, y };
    setKnob({ x, y });
  };
  const rest = () => { if (world.current) world.current.stick = { x: 0, y: 0 }; setKnob({ x: 0, y: 0 }); };

  return (
    <div className="relative h-full w-full">
      <div ref={box} aria-label="The city in 3D" className="h-full w-full overflow-hidden touch-none [&>canvas]:block" />
      {/* keeps the page's title readable against a bright sky */}
      <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-32 bg-gradient-to-b from-background/85 via-background/40 to-transparent" />
      <div className="absolute z-40 right-3 top-24 flex flex-col gap-1.5">
        {[false, true].map((on) => (
          <button key={String(on)} aria-pressed={walking === on} onClick={() => setWalk(on)} className={`rounded border px-3 py-1.5 text-xs font-mono bg-background/90 ${walking === on ? "border-primary text-primary" : "border-border text-muted-foreground"}`}>
            {on ? "Walk" : "Fly"}
          </button>
        ))}
      </div>
      {walking && (
        <div
          role="application" aria-label="Joystick" className={`absolute z-40 left-3 ${selected ? "bottom-64" : "bottom-32"} h-24 w-24 rounded-full border border-primary/40 bg-background/60 touch-none`}
          onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); steer(e); }}
          onPointerMove={(e) => { if (e.buttons) steer(e); }}
          onPointerUp={rest} onPointerCancel={rest}
        >
          <span className="pointer-events-none absolute left-1/2 top-1/2 h-10 w-10 rounded-full bg-primary/70" style={{ transform: `translate(calc(-50% + ${knob.x * 28}px), calc(-50% + ${knob.y * 28}px))` }} />
        </div>
      )}
    </div>
  );
}
