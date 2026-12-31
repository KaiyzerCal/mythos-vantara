// The city in real 3D: fly around it, or walk its streets among the residents. Same data and taps as the flat map.
import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { type Building, type Npc } from "@/lib/world";
import { ERAS, MAP_BLOCKS, key } from "@/lib/city";
import { type Focus, type Pick, type Scene } from "./WorldMap";
import { artKey, type Art } from "@/hooks/useOasisArt";

const isRoad = (i: number) => i % 4 === 0;
/** A building stands on a 3x3 plot; this is its middle. */
const centre = (b: Building) => new THREE.Vector3(b.at[0] * 4 + 2.5, 0, b.at[1] * 4 + 2.5);
const tall = (level: number) => (level === 0 ? 0.12 : 0.7 + level * 0.45);

function label(text: string, color: string, size: number) {
  const c = document.createElement("canvas");
  const g = c.getContext("2d")!;
  g.font = "600 40px monospace";
  c.width = Math.ceil(g.measureText(text).width) + 32;
  c.height = 56;
  g.font = "600 40px monospace";
  g.fillStyle = "rgba(5,7,18,.85)";
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = color;
  g.textBaseline = "middle";
  g.fillText(text, 16, 30);
  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map, depthTest: false }));
  sprite.scale.set((size * c.width) / c.height, size, 1);
  sprite.renderOrder = 2;
  sprite.userData.size = [(size * c.width) / c.height, size];
  return sprite;
}

function clear(group: THREE.Object3D) {
  group.traverse((o: any) => {
    o.geometry?.dispose?.();
    for (const m of [o.material].flat()) { m?.map?.dispose?.(); m?.dispose?.(); }
  });
  group.clear();
}

const solid = (color: THREE.ColorRepresentation, glow = 0) => new THREE.MeshLambertMaterial({ color, emissive: color, emissiveIntensity: glow });
function mesh(geometry: THREE.BufferGeometry, material: THREE.Material, x: number, y: number, z: number, id?: Pick) {
  const m = new THREE.Mesh(geometry, material);
  m.position.set(x, y, z);
  if (id) m.userData.pick = id;
  return m;
}

/** One building, built from plain solids so every roof reads at a glance. */
function raise(b: Building, level: number): THREE.Group {
  const g = new THREE.Group();
  const id: Pick = { kind: "building", id: b.id };
  const w = b.id === "core" ? 2.6 : 2;
  const h = tall(level);
  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number) => g.add(mesh(geo, mat, x, y, z, id));
  add(new THREE.BoxGeometry(2.9, 0.08, 2.9), solid(new THREE.Color(b.color).multiplyScalar(level ? 0.22 : 0.12)), 0, 0.04, 0);
  if (level === 0) {
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(w, 0.8, w)), new THREE.LineBasicMaterial({ color: b.color, transparent: true, opacity: 0.6 }));
    edges.position.y = 0.45;
    g.add(edges);
    return g;
  }
  if (b.roof === "garden") {
    for (let i = 0; i < 2 + level; i++) {
      const x = -0.9 + (i % 3) * 0.9, z = -0.7 + Math.floor(i / 3) * 0.8;
      add(new THREE.CylinderGeometry(0.07, 0.1, 0.5, 6), solid("#4a2f1b"), x, 0.33, z);
      add(new THREE.SphereGeometry(0.36 + level * 0.03, 10, 8), solid(new THREE.Color(b.color).multiplyScalar(i % 2 ? 0.75 : 0.55)), x, 0.85, z);
    }
    return g;
  }
  if (b.roof === "water") {
    add(new THREE.CylinderGeometry(1.2, 1.2, 0.14, 32), solid(b.color, 0.35), 0, 0.12, 0);
    add(new THREE.CylinderGeometry(0.08, 0.14, 0.4 + level * 0.25, 8), solid("#e2e8f0", 0.3), 0, 0.3 + level * 0.12, 0);
    return g;
  }
  if (b.roof === "portal") {
    add(new THREE.TorusGeometry(0.6 + level * 0.14, 0.16, 12, 36), solid(b.color, 0.5), 0, 0.75 + level * 0.14, 0);
    add(new THREE.CircleGeometry(0.55 + level * 0.14, 32), new THREE.MeshBasicMaterial({ color: b.color, transparent: true, opacity: 0.3, side: THREE.DoubleSide }), 0, 0.75 + level * 0.14, 0);
    return g;
  }
  add(new THREE.BoxGeometry(w, h, w), solid(new THREE.Color(b.color).multiplyScalar(0.6)), 0, h / 2, 0);
  // lit windows, one band a level
  for (let row = 0; row < level; row++) add(new THREE.BoxGeometry(w + 0.02, 0.09, w * 0.72), solid("#fde68a", 0.8), 0, 0.4 + row * 0.45, 0);
  if (b.roof === "peak") {
    const roof = mesh(new THREE.ConeGeometry(w * 0.74, 0.9, 4), solid(b.color, 0.15), 0, h + 0.45, 0, id);
    roof.rotation.y = Math.PI / 4;
    g.add(roof);
  } else if (b.roof === "dome") {
    add(new THREE.SphereGeometry(w * 0.46, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2), solid(b.color, 0.2), 0, h, 0);
  } else if (b.roof === "spire" || b.roof === "crown") {
    const spires = b.roof === "crown" ? [[0, 0, 1.8], [-1, -1, 0.7], [1, -1, 0.7], [-1, 1, 0.7], [1, 1, 0.7]] : [[0, 0, 1.5]];
    for (const [x, z, height] of spires) {
      add(new THREE.ConeGeometry(0.24, height, 8), solid(b.color, 0.25), x * w * 0.36, h + height / 2, z * w * 0.36);
      add(new THREE.SphereGeometry(0.08, 8, 6), solid("#ffffff", 1), x * w * 0.36, h + height, z * w * 0.36);
    }
  } else {
    add(new THREE.BoxGeometry(w * 0.45, 0.35, w * 0.45), solid(b.color, 0.2), 0, h + 0.17, 0);
  }
  return g;
}

/** Names stay readable up close: they shrink as the camera nears, instead of filling the screen. */
function fit(root: THREE.Object3D, camera: THREE.Camera, at = new THREE.Vector3()) {
  root.traverse((o) => {
    const size = o.userData.size as [number, number] | undefined;
    if (!size) return;
    const k = THREE.MathUtils.clamp(camera.position.distanceTo(o.getWorldPosition(at)) / 14, 0.45, 1);
    o.scale.set(size[0] * k, size[1] * k, 1);
  });
}
/** Whatever stands between the camera and you turns see-through, so you never lose yourself behind it. */
function seeThrough(blocks: { g: THREE.Group; box: THREE.Box3 }[], camera: THREE.Camera, you: THREE.Vector3 | null) {
  const ray = new THREE.Ray(), hit = new THREE.Vector3();
  const reach = you ? camera.position.distanceTo(you) : 0;
  if (you) ray.set(camera.position, you.clone().sub(camera.position).normalize());
  for (const b of blocks) {
    const hides = !!you && (b.box.containsPoint(camera.position) || (!!ray.intersectBox(b.box, hit) && hit.distanceTo(camera.position) < reach));
    b.g.traverse((o: any) => {
      const m = o.material as THREE.Material | undefined;
      if (!m || o.userData.size) return;
      m.userData.was ??= { transparent: m.transparent, opacity: m.opacity };
      m.transparent = hides || m.userData.was.transparent;
      m.opacity = hides ? 0.14 : m.userData.was.opacity;
      m.depthWrite = !hides;
    });
  }
}

/** A painted picture standing on the ground, always turned to the camera. */
function picture(img: HTMLImageElement, longest: number, id: Pick) {
  const map = new THREE.Texture(img);
  map.colorSpace = THREE.SRGBColorSpace;
  map.needsUpdate = true;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map, alphaTest: 0.05, fog: false }));
  const k = longest / Math.max(img.width, img.height);
  sprite.scale.set(img.width * k, img.height * k, 1);
  sprite.center.set(0.5, 0.06);
  sprite.userData.pick = id;
  return sprite;
}

/** A round wash of light, used under buildings and lamps. */
let lightMap: THREE.CanvasTexture | null = null;
function light(color: string, size: number, opacity = 0.55) {
  if (!lightMap) {
    const c = document.createElement("canvas");
    c.width = c.height = 128;
    const g = c.getContext("2d")!;
    const fade = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    fade.addColorStop(0, "rgba(255,255,255,1)");
    fade.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = fade;
    g.fillRect(0, 0, 128, 128);
    lightMap = new THREE.CanvasTexture(c);
  }
  const m = new THREE.Mesh(new THREE.PlaneGeometry(size, size), new THREE.MeshBasicMaterial({ map: lightMap, color, transparent: true, opacity, depthWrite: false, blending: THREE.AdditiveBlending }));
  m.rotation.x = -Math.PI / 2;
  return m;
}

/** Bright outlines on every solid, the neon look of the city. */
function outline(g: THREE.Group, color: string) {
  for (const o of [...g.children] as THREE.Mesh[]) {
    if (!o.isMesh || !/Box|Cone|Cylinder/.test(o.geometry.type)) continue;
    const line = new THREE.LineSegments(new THREE.EdgesGeometry(o.geometry, 25), new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.75 }));
    line.position.copy(o.position);
    line.rotation.copy(o.rotation);
    g.add(line);
  }
}

/** A small figure with legs that swing as it walks. */
function figure(color: string, name: string, id?: Pick, img?: HTMLImageElement) {
  const g = new THREE.Group();
  if (img && id) {
    const body = picture(img, 1.45, id);
    const tag = label(name, color, 0.3);
    tag.position.y = 1.65;
    g.add(light(color, 1.2, 0.5), body, tag);
    g.children[0].position.y = 0.03;
    return { g, legs: [] as THREE.Mesh[], body };
  }
  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number) => { const m = mesh(geo, mat, x, y, z, id); g.add(m); return m; };
  const leg = () => { const geo = new THREE.BoxGeometry(0.1, 0.26, 0.11); geo.translate(0, -0.13, 0); return geo; };
  const legs = [add(leg(), solid("#1f2937"), -0.09, 0.27, 0), add(leg(), solid("#1f2937"), 0.09, 0.27, 0)];
  add(new THREE.CapsuleGeometry(0.17, 0.22, 4, 10), solid(color, 0.25), 0, 0.53, 0);
  add(new THREE.SphereGeometry(0.15, 14, 10), solid("#f5d0b5", 0.15), 0, 0.88, 0);
  add(new THREE.SphereGeometry(0.155, 14, 10, 0, Math.PI * 2, 0, Math.PI / 2.4), solid(color, 0.1), 0, 0.91, -0.015);
  add(new THREE.BoxGeometry(0.035, 0.035, 0.02), solid("#111827"), -0.05, 0.9, 0.145);
  add(new THREE.BoxGeometry(0.035, 0.035, 0.02), solid("#111827"), 0.05, 0.9, 0.145);
  const tag = label(name, color, 0.3);
  tag.position.y = 1.35;
  g.add(tag);
  return { g, legs, body: null as THREE.Sprite | null };
}

interface Walker { id: string; g: THREE.Group; body: THREE.Sprite | null; legs: THREE.Mesh[]; tx: number; tz: number; speed: number }
function turn(w: Walker, size: number) {
  const x = Math.round(w.tx - 0.5), z = Math.round(w.tz - 0.5);
  const options = [[4, 0], [-4, 0], [0, 4], [0, -4]].map(([dx, dz]) => [x + dx, z + dz]).filter(([a, b]) => a >= 0 && b >= 0 && a < size && b < size);
  const [a, b] = options[Math.floor(Math.random() * options.length)];
  w.tx = a + 0.5; w.tz = b + 0.5;
}
const swing = (legs: THREE.Mesh[], t: number, moving: boolean) => legs.forEach((l, i) => { l.rotation.x = moving ? Math.sin(t / 110 + i * Math.PI) * 0.6 : 0; });
function face(g: THREE.Object3D, dx: number, dz: number) { if (dx || dz) g.rotation.y = Math.atan2(dx, dz); }

interface World {
  camera: THREE.PerspectiveCamera; controls: OrbitControls; things: THREE.Group; people: THREE.Group; blocks: { g: THREE.Group; box: THREE.Box3 }[];
  walkers: Walker[]; you: ReturnType<typeof figure>; pulses: THREE.Object3D[]; size: number;
  walk: boolean; goal: THREE.Vector3 | null; follow: string | null; stick: { x: number; y: number }; met: string | null;
}

export default function World3D({ scene, buildings, levels, npcs, selected, focus, onPick, onFail, art }: {
  art: Art;
  scene: Scene; buildings: Building[]; levels: Record<string, number>; npcs: Npc[]; selected: Pick | null; focus: Focus | null;
  onPick: (p: Pick | null) => void; onFail: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const world = useRef<World | null>(null);
  const live = useRef({ scene, buildings, selected, onPick });
  live.current = { scene, buildings, selected, onPick };
  const [walking, setWalking] = useState(false);
  const [knob, setKnob] = useState({ x: 0, y: 0 });

  useEffect(() => {
    const el = box.current!;
    let renderer: THREE.WebGLRenderer;
    try { renderer = new THREE.WebGLRenderer({ antialias: true }); } catch { onFail(); return; }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    el.appendChild(renderer.domElement);
    const stage = new THREE.Scene();
    const hour = new Date().getHours();
    const night = hour >= 19 || hour < 6;
    stage.background = new THREE.Color(night ? "#050712" : "#0b1230");
    stage.fog = new THREE.Fog(stage.background as THREE.Color, 35, 110);
    stage.add(new THREE.HemisphereLight("#cbd5ff", "#1a1030", night ? 1.4 : 2.2));
    const sun = new THREE.DirectionalLight("#fff1d6", night ? 0.6 : 1.6);
    sun.position.set(10, 18, 6);
    stage.add(sun);
    const stars = new Float32Array(900);
    for (let i = 0; i < stars.length; i += 3) {
      const a = Math.random() * Math.PI * 2, up = 0.08 + Math.random() * 1.4;
      stars.set([Math.cos(a) * Math.cos(up) * 180 + 8, Math.sin(up) * 180, Math.sin(a) * Math.cos(up) * 180 + 8], i);
    }
    const sky = new THREE.BufferGeometry();
    sky.setAttribute("position", new THREE.BufferAttribute(stars, 3));
    stage.add(new THREE.Points(sky, new THREE.PointsMaterial({ color: "#cbd5ff", size: 1.4, sizeAttenuation: false, fog: false })));
    const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 400);
    camera.position.set(22, 17, 22);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.target.set(8.5, 0, 8.5);
    controls.minDistance = 4;
    controls.maxDistance = 70;
    controls.maxPolarAngle = Math.PI * 0.46; // never under the ground
    controls.screenSpacePanning = false;
    const things = new THREE.Group(), people = new THREE.Group();
    const you = figure("#facc15", "You");
    you.g.position.set(8.5, 0, 8.5);
    you.g.visible = false;
    stage.add(things, people, you.g);
    const w: World = (world.current = { camera, controls, things, people, blocks: [], walkers: [], you, pulses: [], size: 17, walk: false, goal: null, follow: null, stick: { x: 0, y: 0 }, met: null });

    const resize = () => {
      const width = el.clientWidth || 1, height = el.clientHeight || 1;
      renderer.setSize(width, height);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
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

    /** Moves you by the joystick, the keys or towards a tapped spot, and keeps the camera with you. */
    const stroll = (dt: number, t: number) => {
      const at = you.g.position;
      let dx = w.stick.x + (keys.has("KeyD") || keys.has("ArrowRight") ? 1 : 0) - (keys.has("KeyA") || keys.has("ArrowLeft") ? 1 : 0);
      let dy = w.stick.y + (keys.has("KeyS") || keys.has("ArrowDown") ? 1 : 0) - (keys.has("KeyW") || keys.has("ArrowUp") ? 1 : 0);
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
        face(you.g, step.x, step.z);
      }
      swing(you.legs, t, moving);
      const shift = at.clone().setY(0.6).sub(controls.target).multiplyScalar(Math.min(1, dt * 8));
      controls.target.add(shift);
      camera.position.add(shift);
    };

    let frame = 0, before = performance.now();
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const draw = (now: number) => {
      frame = requestAnimationFrame(draw);
      const dt = Math.min(0.05, (now - before) / 1000);
      before = now;
      for (const n of w.walkers) {
        const p = n.g.position;
        // Someone you walk up to stops, turns to you and opens their card.
        const near = w.walk && p.distanceTo(you.g.position) < 1.3;
        if (near) {
          face(n.g, you.g.position.x - p.x, you.g.position.z - p.z);
          swing(n.legs, now, false);
          if (w.met !== n.id) { w.met = n.id; live.current.onPick({ kind: "npc", id: n.id }); }
          continue;
        }
        if (w.met === n.id && p.distanceTo(you.g.position) > 2.5) w.met = null;
        if (still) continue;
        const dx = n.tx - p.x, dz = n.tz - p.z, d = Math.hypot(dx, dz), step = n.speed * dt;
        if (d <= step) { p.x = n.tx; p.z = n.tz; turn(n, w.size); } else { p.x += (dx / d) * step; p.z += (dz / d) * step; face(n.g, dx, dz); }
        swing(n.legs, now, true);
        if (n.body) n.body.position.y = Math.abs(Math.sin(now / 160 + p.x)) * 0.09;
      }
      if (w.walk) stroll(dt, now);
      else if (w.follow) {
        const walker = w.walkers.find((n) => n.id === w.follow);
        const b = live.current.buildings.find((v) => v.id === w.follow);
        const to = walker?.g.position ?? (b ? centre(b) : null);
        if (to) {
          const shift = to.clone().sub(controls.target).multiplyScalar(Math.min(1, dt * 4));
          controls.target.add(shift);
          camera.position.add(shift);
          const off = camera.position.clone().sub(controls.target);
          if (off.length() > 11) camera.position.copy(controls.target).add(off.setLength(off.length() - (off.length() - 11) * Math.min(1, dt * 3)));
        }
      }
      if (!still) for (const o of w.pulses) o.scale.setScalar(1 + Math.sin(now / 300) * 0.25);
      controls.update();
      seeThrough(w.blocks, camera, w.walk ? you.g.position.clone().setY(0.7) : null);
      fit(stage, camera);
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
    scene.layer === "happiness" ? scene.moods : null, scene.layer === "income" ? scene.incomes : null, selected, Object.keys(art).length,
  ]);
  useEffect(() => {
    const w = world.current;
    if (!w) return;
    clear(w.things);
    w.pulses = [];
    w.blocks = [];
    const era = ERAS[scene.era];
    const used = new Set(buildings.map((b) => key(b.at)));
    const last = Math.max(3, ...[...scene.open, ...scene.edge].flatMap((k) => k.split(",").map(Number)), ...buildings.flatMap((b) => b.at));
    const extent = Math.min(MAP_BLOCKS * 4 + 1, last * 4 + 5);
    w.size = Math.max(3, ...buildings.flatMap((b) => b.at)) * 4 + 5;
    const tile = new THREE.BoxGeometry(1, 0.2, 1);
    const paints = new Map<string, THREE.MeshLambertMaterial>();
    const paint = (c: string) => paints.get(c) ?? paints.set(c, solid(c)).get(c)!;
    const openAt = (i: number, j: number) => scene.open.has(`${Math.floor(i / 4)},${Math.floor(j / 4)}`);
    for (let i = 0; i < extent; i++) for (let j = 0; j < extent; j++) {
      const block = `${Math.floor(i / 4)},${Math.floor(j / 4)}`;
      const road = isRoad(i) || isRoad(j);
      const open = openAt(i, j) || (road && (openAt(i - 1, j) || openAt(i, j - 1)));
      if (!open && road) continue;
      const color = !open ? (scene.edge.has(block) ? "#1b2036" : "#0a0d1a") : road ? era.road : era.ground[(i + j) % 2];
      const ground = mesh(tile, paint(color), i + 0.5, open ? -0.1 : -0.18, j + 0.5);
      ground.userData.ground = true;
      w.things.add(ground);
      if (open && isRoad(i) && isRoad(j)) {
        const lamp = light("#7dd3fc", 2.4, 0.5);
        lamp.position.set(i + 0.5, 0.02, j + 0.5);
        const bulb = mesh(new THREE.SphereGeometry(0.07, 8, 6), solid("#bae6fd", 1), i + 0.5, 0.75, j + 0.5);
        w.things.add(lamp, bulb, mesh(new THREE.CylinderGeometry(0.02, 0.03, 0.75, 6), paint("#334155"), i + 0.5, 0.37, j + 0.5));
      }
      if (open && !road && !used.has(block) && (i * 7 + j * 13) % 5 === 0) {
        w.things.add(mesh(new THREE.ConeGeometry(0.32, 0.9, 7), paint("#166534"), i + 0.5, 0.45, j + 0.5));
      }
    }
    for (const k of scene.open) {
      const [x, z] = k.split(",").map(Number);
      const rim = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.PlaneGeometry(3, 3)), new THREE.LineBasicMaterial({ color: "#22d3ee", transparent: true, opacity: 0.45 }));
      rim.rotation.x = -Math.PI / 2;
      rim.position.set(x * 4 + 2.5, 0.03, z * 4 + 2.5);
      w.things.add(rim);
    }
    for (const k of scene.edge) {
      const [x, z] = k.split(",").map(Number);
      const tag = label("?", "#94a3b8", 0.9);
      tag.position.set(x * 4 + 2.5, 0.8, z * 4 + 2.5);
      w.things.add(tag);
    }
    if (scene.placing) for (const k of scene.open) {
      if (used.has(k)) continue;
      const [x, z] = k.split(",").map(Number);
      const plot = mesh(new THREE.BoxGeometry(2.9, 0.06, 2.9), new THREE.MeshBasicMaterial({ color: "#22d3ee", transparent: true, opacity: 0.35 }), x * 4 + 2.5, 0.05, z * 4 + 2.5);
      plot.userData.ground = true;
      w.things.add(plot);
    }
    for (const b of buildings) {
      const level = levels[b.id] ?? 1;
      const at = centre(b);
      const img = level ? art[artKey("building", b.id, "kind" in b)] : undefined;
      let g: THREE.Group;
      if (img) {
        const id: Pick = { kind: "building", id: b.id };
        const pad = mesh(new THREE.CylinderGeometry(1.45, 1.5, 0.08, 32), solid(new THREE.Color(b.color).multiplyScalar(0.25)), 0, 0.04, 0, id);
        g = new THREE.Group();
        g.add(pad, picture(img, (b.id === "core" ? 4.2 : 3) + level * 0.22, id));
      } else {
        g = raise(b, level);
        outline(g, b.color);
      }
      if (level) { const wash = light(b.color, 4.6, 0.35); wash.position.y = 0.1; g.add(wash); }
      g.position.copy(at);
      w.things.add(g);
      const top = img
        ? (img.height / Math.max(img.width, img.height)) * ((b.id === "core" ? 4.2 : 3) + level * 0.22) + 0.25
        : tall(level) + (b.roof === "crown" || b.roof === "spire" || b.roof === "portal" ? 2.3 : 1.3);
      // only the building itself can hide you, not the light around it
      w.blocks.push({ g, box: new THREE.Box3(new THREE.Vector3(at.x - 1.3, 0, at.z - 1.3), new THREE.Vector3(at.x + 1.3, top - 0.6, at.z + 1.3)) });
      const tag = label(level ? `${b.name} · ${level}` : `${b.name} · unbuilt`, b.color, 0.42);
      tag.position.set(at.x, top, at.z);
      w.things.add(tag);
      if (selected?.kind === "building" && selected.id === b.id) {
        const ring = mesh(new THREE.TorusGeometry(2.05, 0.07, 8, 48), solid("#ffffff", 1), at.x, 0.12, at.z);
        ring.rotation.x = Math.PI / 2;
        w.things.add(ring);
      }
      const progress = scene.progress[b.id];
      if (progress !== undefined) {
        const frame = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(2.4, 1 + progress * 1.5, 2.4)), new THREE.LineBasicMaterial({ color: "#f59e0b" }));
        frame.position.set(at.x, (1 + progress * 1.5) / 2, at.z);
        const note = label(`building ${Math.round(progress * 100)}%`, "#f59e0b", 0.36);
        note.position.set(at.x, top + 0.55, at.z);
        w.things.add(frame, note);
      }
      if (scene.layer === "happiness") {
        const mood = scene.moods[b.id] ?? 60;
        w.things.add(mesh(new THREE.BoxGeometry(3, 0.05, 3), new THREE.MeshBasicMaterial({ color: mood >= 75 ? "#22c55e" : mood >= 45 ? "#f59e0b" : "#ef4444", transparent: true, opacity: 0.55 }), at.x, 0.11, at.z));
      }
      if (scene.layer === "income" && scene.incomes[b.id]) {
        const gain = label(`+${scene.incomes[b.id]}/h`, "#fde68a", 0.4);
        gain.position.set(at.x, top + 0.55, at.z);
        w.things.add(gain);
      }
      if (scene.markers.has(b.id)) {
        const dot = mesh(new THREE.SphereGeometry(0.24, 14, 10), solid("#22d3ee", 1), at.x, top + 0.8, at.z, { kind: "building", id: b.id });
        w.pulses.push(dot);
        w.things.add(dot);
      }
    }
    scene.raids.slice(0, 5).forEach((raid, i) => {
      const id: Pick = { kind: "raid", id: raid.id };
      const x = 3 + i * 2.5, z = 17.6;
      const body = mesh(new THREE.ConeGeometry(0.45, 1.3, 6), solid("#7f1d1d", 0.4), x, 0.65, z, id);
      w.things.add(body, mesh(new THREE.SphereGeometry(0.1, 8, 6), solid("#ef4444", 1), x, 1.05, z + 0.25, id));
      if (scene.layer === "raids") w.pulses.push(body);
    });
  }, [signature]); // eslint-disable-line react-hooks/exhaustive-deps

  const who = JSON.stringify(npcs.map((n) => [n.id, n.name, n.color, !!art[artKey("npc", n.id)]]));
  useEffect(() => {
    const w = world.current;
    if (!w) return;
    const stood = new Map(w.walkers.map((n) => [n.id, n.g.position.clone()]));
    clear(w.people);
    w.walkers = npcs.map((npc, i) => {
      const { g, legs, body } = figure(npc.color, npc.name.split(" — ")[0], { kind: "npc", id: npc.id }, art[artKey("npc", npc.id)]);
      g.position.set(((i * 4) % 17) + 0.5, 0, ((Math.floor(i / 5) * 4) % 17) + 0.5);
      const was = stood.get(npc.id);
      if (was) g.position.copy(was);
      w.people.add(g);
      const walker = { id: npc.id, g, legs, body, tx: Math.round(g.position.x - 0.5) + 0.5, tz: Math.round(g.position.z - 0.5) + 0.5, speed: 0.55 + (i % 4) * 0.12 };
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
    w.camera.position.copy(target).add(on ? new THREE.Vector3(0, 5.5, 5) : new THREE.Vector3(13.5, 17, 13.5));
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
