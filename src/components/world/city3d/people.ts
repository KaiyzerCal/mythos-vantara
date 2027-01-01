// The residents: jointed bodies dressed in each one's own colours, that walk, stand about, chat and gesture.
import * as THREE from "three";
import { Batch, hash, seeded, surface, tint } from "./kit";

const BONES = [
  ["root", -1, 0, 0, 0], ["hips", 0, 0, 0.5, 0], ["chest", 1, 0, 0.1, 0], ["head", 2, 0, 0.27, 0],
  ["armL", 2, 0.155, 0.2, 0], ["foreL", 4, 0, -0.17, 0], ["armR", 2, -0.155, 0.2, 0], ["foreR", 6, 0, -0.17, 0],
  ["legL", 1, 0.068, -0.02, 0], ["shinL", 8, 0, -0.22, 0], ["legR", 1, -0.068, -0.02, 0], ["shinR", 10, 0, -0.22, 0],
  ["eyes", 3, 0, 0.13, 0.13], ["tail", 2, 0, 0.18, -0.1],
] as const;
type Joint = (typeof BONES)[number][0];
const B = Object.fromEntries(BONES.map(([name], i) => [name, i])) as Record<Joint, number>;

export interface Outfit { main: THREE.Color; second: THREE.Color; legs: THREE.Color; skin: THREE.Color; hair: THREE.Color; seed: number }
const SKINS = ["#f6d3b8", "#e5b18c", "#b97c55", "#8a5638", "#fbe0cc"], HAIRS = ["#2a1d2e", "#5b3423", "#d9a441", "#e8e4f2", "#8b2f3c", "#3a4a8c"];

/** Clothes from the resident's colour; when they have been painted, from the painting itself. */
export function outfitFor(id: string, color: string, img?: HTMLImageElement): Outfit {
  const seed = hash(id), rand = seeded(seed), main = new THREE.Color(color);
  const o: Outfit = { main, second: tint(color, "#ffffff", 0.55), legs: tint("#262b44", color, 0.12), skin: new THREE.Color(SKINS[Math.floor(rand() * 5)]), hair: new THREE.Color(HAIRS[Math.floor(rand() * 6)]), seed };
  if (!img) return o;
  try {
    const c = document.createElement("canvas"); c.width = 24; c.height = 60;
    const g = c.getContext("2d", { willReadFrequently: true })!; g.drawImage(img, 0, 0, 24, 60);
    const px = g.getImageData(0, 0, 24, 60).data;
    const pick = (y0: number, y1: number, x0 = 0, x1 = 24) => {
      let r = 0, gr = 0, b = 0, n = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const i = (y * 24 + x) * 4; if (px[i + 3] < 180) continue; const k = 1 + (Math.max(px[i], px[i + 1], px[i + 2]) - Math.min(px[i], px[i + 1], px[i + 2])) / 40; r += px[i] * k; gr += px[i + 1] * k; b += px[i + 2] * k; n += k; }
      return n > 2 ? new THREE.Color().setRGB(r / n / 255, gr / n / 255, b / n / 255, THREE.SRGBColorSpace) : null;
    };
    const top = Math.max(0, Array.from({ length: 60 }, (_, y) => y).findIndex((y) => Array.from({ length: 24 }, (_, x) => px[(y * 24 + x) * 4 + 3]).some((a) => a > 180)));
    const coat = pick(22, 34), legs = pick(40, 54), face = pick(top + 5, top + 10, 9, 15), hsl = { h: 0, s: 0, l: 0 };
    if (coat) o.main = coat;
    if (legs) o.legs = legs;
    if (face && face.getHSL(hsl) && hsl.h < 0.13 && hsl.l > 0.12) o.skin = face;
    const hair = pick(top, top + 3); if (hair && Math.abs(hair.r - o.skin.r) + Math.abs(hair.g - o.skin.g) > 0.12) o.hair = hair;
  } catch { /* a picture that cannot be read just keeps the resident's own colour */ }
  return o;
}

/** One body as a single mesh: every part belongs to one joint. */
function dress(o: Outfit): THREE.BufferGeometry {
  const b = new Batch(), rand = seeded(o.seed + 9), dark = o.legs.clone().multiplyScalar(0.55), accent = tint(o.main, "#ffffff", 0.22);
  const put = (geo: THREE.BufferGeometry, color: THREE.ColorRepresentation, bone: Joint, x: number, y: number, z: number, more: object = {}) => b.add(geo, color, { bone: B[bone], x, y, z, ao: false, ...more });
  const limb = (r: number, long: number) => new THREE.CapsuleGeometry(r, long, 2, 7);
  const style = [0, 1, 2, 0, 1, 2, 3][Math.floor(rand() * 7)], cut = Math.floor(rand() * 4); // 0 jacket, 1 coat, 2 tunic, 3 hooded; cut: short, bob, ponytail, bun
  const cloth = tint(o.main, "#1c2140", 0.14), sleeve = style === 2 ? o.skin : cloth;
  for (const s of [1, -1]) {
    const L = s > 0 ? "L" : "R";
    put(limb(0.058, 0.15), o.legs, `leg${L}`, s * 0.068, 0.37, 0);
    put(limb(0.047, 0.14), o.legs, `shin${L}`, s * 0.068, 0.165, 0);
    put(new THREE.CylinderGeometry(0.06, 0.055, 0.1, 9), dark, `shin${L}`, s * 0.068, 0.11, 0);
    put(new THREE.SphereGeometry(0.062, 7, 5), dark, `shin${L}`, s * 0.068, 0.045, 0.03, { sy: 0.72, sz: 1.55 });
    put(new THREE.BoxGeometry(0.088, 0.018, 0.15), accent, `shin${L}`, s * 0.068, 0.012, 0.03, { glow: 0.2 });
    put(new THREE.SphereGeometry(0.062, 7, 5), style === 1 ? accent : cloth, `arm${L}`, s * 0.15, 0.8, 0);
    put(limb(0.044, 0.11), cloth, `arm${L}`, s * 0.157, 0.72, 0);
    put(limb(0.038, 0.1), sleeve, `fore${L}`, s * 0.157, 0.56, 0);
    put(new THREE.CylinderGeometry(0.047, 0.047, 0.035, 9), accent, `fore${L}`, s * 0.157, 0.51, 0, { glow: 0.35 });
    put(new THREE.SphereGeometry(0.042, 6, 5), o.skin, `fore${L}`, s * 0.157, 0.465, 0, { sy: 1.15 });
  }
  const profile = (pts: number[][]) => new THREE.LatheGeometry(pts.map(([r, y]) => new THREE.Vector2(r, y)), 11);
  put(profile([[0.105, 0.0], [0.125, 0.05], [0.112, 0.13]]), o.legs, "hips", 0, 0.43, 0, { sz: 0.78 });
  put(profile([[0.118, 0.54], [0.112, 0.6], [0.135, 0.71], [0.145, 0.78], [0.12, 0.84], [0.06, 0.87], [0, 0.875]]), cloth, "chest", 0, 0, 0, { sz: 0.74 });
  put(new THREE.TorusGeometry(0.117, 0.014, 4, 12), dark, "chest", 0, 0.55, 0, { rx: Math.PI / 2, sy: 0.76 });
  put(new THREE.BoxGeometry(0.035, 0.03, 0.014), "#ffd98a", "chest", 0, 0.55, 0.095, { glow: 0.9 });
  if (style === 1 || style === 2) put(profile(style === 1 ? [[0.17, 0.27], [0.15, 0.4], [0.126, 0.55]] : [[0.15, 0.38], [0.122, 0.55]]), o.main.clone().multiplyScalar(0.86), "hips", 0, 0, 0, { sz: 0.84 });
  if (style !== 2) put(new THREE.BoxGeometry(0.052, 0.24, 0.02), o.second, "chest", 0, 0.7, 0.098, { rx: -0.06 });
  for (const s of [1, -1]) put(new THREE.BoxGeometry(0.016, 0.26, 0.016), accent, "chest", s * 0.045, 0.7, 0.101, { rx: -0.06, glow: 0.7 });
  put(new THREE.TorusGeometry(0.06, 0.024, 5, 10), style === 3 ? o.main : accent, "chest", 0, 0.865, 0, { rx: Math.PI / 2 });
  put(new THREE.CylinderGeometry(0.04, 0.045, 0.08, 8), o.skin, "head", 0, 0.885, 0);
  // head, face and hair
  put(new THREE.SphereGeometry(0.135, 14, 10), o.skin, "head", 0, 1.01, 0, { sy: 1.02, sz: 0.96 });
  for (const s of [1, -1]) {
    put(new THREE.SphereGeometry(0.03, 7, 5), "#ffffff", "eyes", s * 0.05, 1.0, 0.113, { sy: 1.25, sz: 0.5, glow: 0.18 });
    put(new THREE.SphereGeometry(0.021, 6, 5), tint(o.main, "#0a1022", 0.55), "eyes", s * 0.05, 0.998, 0.124, { sy: 1.35, sz: 0.5 });
    put(new THREE.SphereGeometry(0.007, 4, 3), "#ffffff", "eyes", s * 0.05 + 0.007, 1.012, 0.134, { glow: 1 });
    put(new THREE.BoxGeometry(0.046, 0.009, 0.012), o.hair, "head", s * 0.05, 1.052, 0.122, { rz: -s * 0.12 });
    put(new THREE.SphereGeometry(0.026, 5, 4), o.skin, "head", s * 0.132, 1.0, 0, { sx: 0.5 });
    put(new THREE.SphereGeometry(0.018, 5, 4), tint(o.skin, "#ff6f7f", 0.45), "head", s * 0.078, 0.965, 0.104, { sz: 0.3, sy: 0.6 });
  }
  put(new THREE.SphereGeometry(0.013, 5, 4), tint(o.skin, "#c96a50", 0.2), "head", 0, 0.98, 0.132);
  put(new THREE.TorusGeometry(0.022, 0.005, 4, 8, Math.PI), "#8a3340", "head", 0, 0.955, 0.122, { rz: Math.PI, rx: 0.1 });
  const shell = new THREE.SphereGeometry(0.15, 14, 7, 0, Math.PI * 2, 0, Math.PI * 0.52), h = o.hair;
  put(shell, style === 3 ? o.main : h, "head", 0, 1.022, -0.016, { rx: -0.34 });
  if (style === 3) { put(new THREE.TorusGeometry(0.128, 0.028, 7, 20), accent, "head", 0, 1.015, 0.018, { rx: -0.14 }); put(new THREE.SphereGeometry(0.13, 12, 9), o.main, "head", 0, 0.96, -0.055, { sy: 1.05, sz: 0.85 }); }
  else {
    const light = tint(h, "#ffffff", 0.05), lock = (bone: Joint, x: number, y: number, z: number, w: number, tall: number, deep: number, rz = 0, color = h) => put(new THREE.SphereGeometry(1, 7, 5), color, bone, x, y, z, { sx: w, sy: tall, sz: deep, rz });
    lock("head", 0, 1.0, -0.038, 0.138, 0.12, 0.112);
    // a fringe swept to one side, then the cut itself
    const way = rand() < 0.5 ? 1 : -1;
    for (const [x, y, z, w, tall, rz] of [[-0.085, 1.092, 0.088, 0.046, 0.062, 0.5], [-0.03, 1.106, 0.112, 0.05, 0.056, 0.75], [0.035, 1.108, 0.11, 0.05, 0.05, 0.95], [0.092, 1.085, 0.082, 0.04, 0.066, -0.25]]) lock("head", x * way, y, z, w, tall, 0.03, rz * way, x < 0 ? light : h);
    for (const side of [1, -1]) lock("head", side * 0.13, 1.03, 0.02, 0.022, cut === 1 ? 0.12 : 0.055, 0.036);
    if (cut === 0) for (const [x, z, rz, rx] of [[0, -0.02, 0, -0.5], [0.07, -0.04, -0.7, -0.4], [-0.07, -0.04, 0.7, -0.4], [0.03, 0.05, -0.3, 0.4], [-0.05, 0.05, 0.5, 0.3]]) put(new THREE.ConeGeometry(0.05, 0.1, 6), x > 0 ? h : light, "head", x, 1.165, z, { rz, rx });
    if (cut === 1) { lock("head", 0, 0.96, -0.05, 0.15, 0.135, 0.11); lock("head", 0.06, 0.9, -0.07, 0.07, 0.07, 0.06, 0.2, light); lock("head", -0.06, 0.9, -0.07, 0.07, 0.07, 0.06, -0.2); }
    if (cut === 2) { lock("head", 0, 1.06, -0.16, 0.05, 0.05, 0.05, 0, accent); lock("tail", 0, 0.93, -0.19, 0.055, 0.13, 0.05); lock("tail", 0, 0.78, -0.19, 0.04, 0.12, 0.036, 0, light); }
    if (cut === 3) { lock("head", 0, 1.17, -0.07, 0.07, 0.062, 0.07, 0, light); put(new THREE.TorusGeometry(0.045, 0.012, 5, 12), accent, "head", 0, 1.13, -0.06, { rx: Math.PI / 2 }); lock("head", 0, 0.97, -0.07, 0.12, 0.09, 0.08); }
  }
  // something of their own: a cape, a headset or a satchel
  const own = Math.floor(rand() * 3);
  if (own === 0 || style === 1) {
    // a cape that widens and curves round the shoulders
    const cape = new THREE.CylinderGeometry(0.125, 0.2, 0.52, 12, 3, true, Math.PI * 0.62, Math.PI * 0.76);
    b.add(cape, o.main.clone().multiplyScalar(0.62), { bone: B.tail, y: 0.58, z: 0.012, sz: 0.86, ao: false });
  }
  if (own === 1) { put(new THREE.TorusGeometry(0.152, 0.012, 5, 18, Math.PI), "#2b3350", "head", 0, 1.02, 0); for (const s of [1, -1]) put(new THREE.CylinderGeometry(0.038, 0.038, 0.03, 10), accent, "head", s * 0.15, 1.01, 0, { rz: Math.PI / 2, glow: 0.8 }); }
  if (own === 2) { put(new THREE.BoxGeometry(0.06, 0.13, 0.14), "#8a5a38", "hips", 0.155, 0.45, 0); put(new THREE.BoxGeometry(0.03, 0.42, 0.014), "#6b4428", "chest", 0.02, 0.69, 0.108, { rz: 0.72 }); }
  return b.geometry(true);
}

export type Gesture = "idle" | "wave" | "think" | "talk" | "cheer" | "stretch" | "look" | "bow" | "listen";
export const GESTURES: Gesture[] = ["look", "think", "stretch", "look", "cheer", "bow", "wave"];

export interface Body { g: THREE.Group; mesh: THREE.SkinnedMesh; bones: Record<Joint, THREE.Bone>; go: number; beat: number; seed: number }

export function makeBody(o: Outfit): Body {
  const made = BONES.map(([name, , x, y, z]) => { const b = new THREE.Bone(); b.name = name; b.position.set(x, y, z); return b; });
  BONES.forEach(([, parent], i) => { if (parent >= 0) made[parent].add(made[i]); });
  const mesh = new THREE.SkinnedMesh(dress(o), surface({ side: THREE.DoubleSide }, { rim: tint(o.main, "#8fd8ff", 0.5).multiplyScalar(0.55) }));
  mesh.add(made[0]); mesh.updateMatrixWorld(true); mesh.bind(new THREE.Skeleton(made));
  mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.6, 0), 1.1);
  const g = new THREE.Group(); g.add(mesh);
  return { g, mesh, bones: Object.fromEntries(BONES.map(([name], i) => [name, made[i]])) as Record<Joint, THREE.Bone>, go: 0, beat: (o.seed % 100) / 10, seed: (o.seed % 628) / 100 };
}

/** Sets every joint for this moment, easing from walking to standing and from one gesture to the next. */
export function pose(b: Body, t: number, dt: number, speed: number, act: Gesture, still: boolean) {
  const { sin, cos, max, abs } = Math, J = b.bones;
  b.go += ((speed > 0 ? 1 : 0) - b.go) * Math.min(1, dt * 7);
  b.beat += dt * (4.2 + speed * 3.4) * (speed > 0 ? 1 : 0.3);
  const w = b.go, p = b.beat, k = still ? 1 : Math.min(1, dt * 9), s = t + b.seed * 3, run = Math.min(1.25, 0.72 + speed * 0.2);
  const to: Partial<Record<Joint, [number, number, number]>> = {};
  // standing: breathing, and weight shifting from leg to leg
  const lean = sin(s * 0.6) * 0.045;
  to.hips = [0, lean * 0.6, lean]; to.chest = [0.02 + sin(s * 1.7) * 0.018, 0, -lean * 1.5]; to.head = [sin(s * 0.5) * 0.05, sin(s * 0.37) * 0.22, lean];
  to.armL = [0.04 + sin(s * 1.7) * 0.03, 0, 0.13]; to.armR = [0.04 - sin(s * 1.7) * 0.03, 0, -0.13]; to.foreL = [-0.28, 0, 0]; to.foreR = [-0.28, 0, 0];
  to.legL = [0, 0, -lean + 0.03]; to.legR = [0, 0, -lean - 0.03]; to.shinL = [max(0, lean) * 2, 0, 0]; to.shinR = [max(0, -lean) * 2, 0, 0];
  if (act === "wave") { to.armR = [0, 0, -2.5]; to.foreR = [0, 0, -0.25 + sin(t * 9) * 0.45]; to.head = [-0.05, 0, -0.14]; }
  if (act === "think") { to.armR = [-0.75, -0.35, 0.1]; to.foreR = [-2.05, 0, 0]; to.armL = [-0.5, 0.5, 0]; to.foreL = [-1.35, 0.5, 0]; to.head = [0.12, 0.2 + sin(s * 0.8) * 0.15, -0.12]; }
  if (act === "talk") { to.armR = [-0.55 + sin(t * 3.1) * 0.25, 0, -0.25]; to.foreR = [-1.15 + sin(t * 4.3) * 0.45, 0.3, 0]; to.armL = [-0.45 + sin(t * 2.7 + 1) * 0.22, 0, 0.25]; to.foreL = [-1.05 + sin(t * 3.7 + 2) * 0.45, -0.3, 0]; to.head = [sin(t * 3.4) * 0.08, sin(t * 1.3) * 0.12, 0]; }
  if (act === "listen") { to.armR = [-0.35, 0, 0.25]; to.foreR = [-1.5, 0.9, 0]; to.armL = [-0.35, 0, -0.25]; to.foreL = [-1.5, -0.9, 0]; to.head = [0.05 + max(0, sin(t * 2.6)) * 0.14, 0, 0.1]; }
  if (act === "cheer") { to.armR = [0, 0, -2.75 + sin(t * 9) * 0.18]; to.armL = [0, 0, 2.75 - sin(t * 9) * 0.18]; to.foreR = [0, 0, -0.1]; to.foreL = [0, 0, 0.1]; to.head = [-0.22, 0, 0]; }
  if (act === "stretch") { to.armR = [0, 0, -2.95]; to.armL = [0, 0, 2.95]; to.foreR = [0, 0, 0.5]; to.foreL = [0, 0, -0.5]; to.chest = [-0.16, sin(t) * 0.2, 0]; to.head = [-0.25, 0, 0]; }
  if (act === "look") { to.armR = [-1.25, -0.5, 0]; to.foreR = [-1.75, -0.1, 0]; to.head = [-0.06, sin(t * 0.9) * 0.75, 0]; to.chest = [0, sin(t * 0.9) * 0.2, 0]; }
  if (act === "bow") { to.chest = [0.62, 0, 0]; to.head = [0.25, 0, 0]; to.armR = [-0.5, 0, 0.4]; to.foreR = [-1.3, 0.4, 0]; }
  // walking: legs swing and bend at the knee, arms counter-swing, hips turn
  const a = sin(p), c = cos(p), walk: Partial<Record<Joint, [number, number, number]>> = {
    hips: [0, a * 0.1, c * 0.03], chest: [0.07 * run, -a * 0.18, 0], head: [-0.04, a * 0.06, 0],
    legL: [-a * 0.62 * run, 0, 0], legR: [a * 0.62 * run, 0, 0], shinL: [max(0, c) * 0.95 * run + 0.06, 0, 0], shinR: [max(0, -c) * 0.95 * run + 0.06, 0, 0],
    armL: [a * 0.55 * run, 0, 0.1], armR: [-a * 0.55 * run, 0, -0.1], foreL: [-0.45 - max(0, -a) * 0.35, 0, 0], foreR: [-0.45 - max(0, a) * 0.35, 0, 0],
  };
  for (const name in to) {
    const r = J[name as Joint].rotation, q = to[name as Joint]!, v = walk[name as Joint] ?? [0, 0, 0], fast = w > 0.5 ? Math.min(1, k * 2.4) : k;
    r.x += (q[0] * (1 - w) + v[0] * w - r.x) * fast; r.y += (q[1] * (1 - w) + v[1] * w - r.y) * fast; r.z += (q[2] * (1 - w) + v[2] * w - r.z) * fast;
  }
  const hop = act === "cheer" ? abs(sin(t * 6)) * 0.1 * (1 - w) : 0;
  J.root.position.y = abs(c) * 0.028 * w - 0.012 * w + hop;
  J.tail.rotation.x = 0.06 + w * (0.34 + sin(p * 2) * 0.1) + sin(s * 1.1) * 0.03;
  J.eyes.scale.y = !still && (t + b.seed) % 3.7 < 0.13 ? 0.1 : 1;
}

/** The name over a resident, with their painted portrait when they have one. */
export function nameTag(name: string, color: string, size: number, img?: HTMLImageElement) {
  const c = document.createElement("canvas"), g = c.getContext("2d")!, font = "600 40px ui-monospace, monospace", face = img ? 112 : 0;
  g.font = font; const text = Math.ceil(g.measureText(name).width);
  c.width = Math.max(text + 40, face + 12); c.height = 60 + (img ? face + 10 : 0); g.font = font;
  const y = c.height - 58, pill = (x: number, top: number, w: number, h: number, r: number) => { g.beginPath(); if (g.roundRect) g.roundRect(x, top, w, h, r); else g.rect(x, top, w, h); };
  const x0 = (c.width - text - 36) / 2; pill(x0, y, text + 36, 54, 27); g.fillStyle = "rgba(6,8,22,.78)"; g.fill(); g.strokeStyle = color; g.lineWidth = 2.5; g.stroke();
  g.fillStyle = `#${tint(color, "#ffffff", 0.35).getHexString()}`; g.textBaseline = "middle"; g.fillText(name, x0 + 18, y + 29);
  if (img) {
    const r = face / 2, cx = c.width / 2, cy = r + 4, side = Math.min(img.width, img.height * 0.34);
    g.save(); g.beginPath(); g.arc(cx, cy, r - 4, 0, 7); g.fillStyle = `#${tint(color, "#10142c", 0.7).getHexString()}`; g.fill(); g.clip();
    g.drawImage(img, (img.width - side) / 2, 0, side, side, cx - r + 6, cy - r + 10, face - 12, face - 12); g.restore();
    g.beginPath(); g.arc(cx, cy, r - 4, 0, 7); g.strokeStyle = color; g.lineWidth = 6; g.stroke();
  }
  const map = new THREE.CanvasTexture(c); map.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map, depthTest: false, fog: false, toneMapped: false }));
  const high = (size * c.height) / 56; s.scale.set((high * c.width) / c.height, high, 1); s.center.set(0.5, 0); s.renderOrder = 3; s.userData.size = [s.scale.x, s.scale.y];
  return s;
}
