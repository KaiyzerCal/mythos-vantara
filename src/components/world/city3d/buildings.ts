// The city's architecture. Each kind of roof in the data stands for a style of building, and a level adds storeys.
import * as THREE from "three";
import { type Building } from "@/lib/world";
import { Batch, CELL, clock, hash, seeded, tint } from "./kit";
import { type Mote } from "./sky";

type Flat = [number, number];
const STONE = "#b9b3ae", DARK = "#39405a", TRIM = "#e9e2d2", TRUNK = "#6b4a33";
const ring = (r: number, sides: number, turn = 0): Flat[] => Array.from({ length: sides }, (_, i) => { const a = -(i * Math.PI * 2) / sides + Math.PI / 2 + Math.PI / sides + turn; return [Math.cos(a) * r, Math.sin(a) * r]; });
const square = (w: number, d = w, x = 0, z = 0): Flat[] => [[x - w / 2, z + d / 2], [x + w / 2, z + d / 2], [x + w / 2, z - d / 2], [x - w / 2, z - d / 2]];
const along = (p: Flat, q: Flat, t: number): Flat => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];

/** A ring of walls, cut into bays, each with its own window. `door` puts an entrance in the middle of the front. */
function storey(b: Batch, walls: Flat[], y: number, h: number, bays: number, cells: readonly number[], color: THREE.ColorRepresentation, rand: () => number, door?: number) {
  walls.forEach((p, i) => {
    const q = walls[(i + 1) % walls.length];
    for (let k = 0; k < bays; k++) b.wall(along(p, q, k / bays), along(p, q, (k + 1) / bays), y, y + h, color, { cell: door !== undefined && i < 2 && k === Math.floor(bays / 2) ? door : cells[Math.floor(rand() * cells.length)] });
  });
}
function lid(b: Batch, r: Flat[], y: number, color: THREE.ColorRepresentation, cell = 0) {
  for (let i = 1; i < r.length - 1; i++) b.quad([r[0][0], y, r[0][1]], [r[i][0], y, r[i][1]], [r[i + 1][0], y, r[i + 1][1]], [r[i + 1][0], y, r[i + 1][1]], color, { cell });
}
/** A steep roof over two slopes, with painted gable ends. Runs along x. */
function gable(b: Batch, w: number, d: number, h: number, y: number, roof: THREE.ColorRepresentation, wall: THREE.ColorRepresentation, over = 0.14) {
  const a = w / 2 + over, c = d / 2 + over, low = y - over * 0.7, n = Math.max(2, Math.round(w / 0.7));
  for (let i = 0; i < n; i++) {
    const x0 = -a + (i * 2 * a) / n, x1 = -a + ((i + 1) * 2 * a) / n, mid = (low + y + h) / 2;
    b.quad([x0, low, c], [x1, low, c], [x1, mid, c / 2], [x0, mid, c / 2], roof, { cell: CELL.shingle }).quad([x0, mid, c / 2], [x1, mid, c / 2], [x1, y + h, 0], [x0, y + h, 0], roof, { cell: CELL.shingle });
    b.quad([x1, low, -c], [x0, low, -c], [x0, mid, -c / 2], [x1, mid, -c / 2], roof, { cell: CELL.shingle }).quad([x1, mid, -c / 2], [x0, mid, -c / 2], [x0, y + h, 0], [x1, y + h, 0], roof, { cell: CELL.shingle });
  }
  const g = h - 0.02;
  for (const s of [1, -1]) b.quad([(-s) * a, low - 0.03, s * c], [(-s) * a, y + h - 0.05, 0], [s * a, y + h - 0.05, 0], [s * a, low - 0.03, s * c], "#6b4a38", { cell: CELL.wood });
  for (const s of [1, -1]) {
    b.quad([(s * w) / 2, y, (s * d) / 2], [(s * w) / 2, y, (-s * d) / 2], [(s * w) / 2, y + g, 0], [(s * w) / 2, y + g, 0], wall);
    const long = Math.hypot(d / 2, g), lean = Math.atan2(d / 2, g), at = (s * w) / 2;
    for (const e of [1, -1]) b.add(new THREE.BoxGeometry(0.045, long, 0.055), "#6b4630", { x: at, y: y + g / 2, z: (e * d) / 4 - e * 0.02, rx: -e * lean, ao: false });
    b.box(0.045, 0.055, d * 0.5, at, y + g * 0.46 - 0.16, 0, "#6b4630").box(0.045, g * 0.34, 0.05, at, y, 0, "#6b4630");
    b.add(new THREE.CircleGeometry(Math.min(0.1, d * 0.09), 12), "#ffd58a", { x: (s * w) / 2 + s * 0.03, y: y + g * 0.42, rz: 0, ry: (s * Math.PI) / 2, glow: 1.1 });
  }
  b.box(2 * a, 0.07, 0.09, 0, y + h - 0.03, 0, tint(roof, "#ffffff", 0.3));
  for (const s of [1, -1]) b.box(2 * a, 0.05, 0.05, 0, low - 0.03, s * c, TRIM);
}
const lantern = (b: Batch, x: number, y: number, z: number, color: string, r = 0.055) => b.ball(r, x, y, z, color, { glow: 2, ao: false }, 6).box(r * 1.5, 0.03, r * 1.5, x, y + r, z, DARK);
/** A thin line of neon round a wall ring, the city's signature. */
function neon(b: Batch, walls: Flat[], y: number, color: THREE.ColorRepresentation, h = 0.035, power = 1.5) {
  walls.forEach((p, i) => { const q = walls[(i + 1) % walls.length]; b.wall([p[0] * 1.012, p[1] * 1.012], [q[0] * 1.012, q[1] * 1.012], y, y + h, color, { glow: power, ao: false }); });
}
function chimney(b: Batch, motes: Mote[], x: number, y: number, z: number, h: number, r = 0.11, sparks = false) {
  b.box(r * 2, h, r * 2, x, y, z, "#a06a58", { cell: CELL.brick }).box(r * 2.6, 0.06, r * 2.6, x, y + h, z, STONE);
  motes.push({ at: [x, y + h + 0.1, z], go: [0.1, 0.42, 0.06], life: 4, size: 0.22, color: "#b9b6d6", n: 5, spread: 0.08 });
  if (sparks) motes.push({ at: [x, y + h + 0.1, z], go: [0.05, 0.9, 0], life: 1.6, size: 0.07, color: "#ffa040", n: 7, spread: 0.12, fall: 0.3 });
}
function dish(b: Batch, x: number, y: number, z: number, r: number, turn: number, color: string) {
  const bowl = new THREE.SphereGeometry(r, 14, 5, 0, Math.PI * 2, 0, 1.05);
  b.tube(0.05, 0.03, r * 0.9, x, y, z, DARK);
  const away = { x, y: y + r * 1.25, z, rx: Math.PI * 0.72, ry: turn };
  b.add(bowl.clone().scale(1, 0.6, 1), "#dfe5f2", { ...away, cell: CELL.seam });
  b.add(bowl.scale(-0.98, 0.58, 0.98), "#aeb9d2", { ...away, cell: CELL.seam });
  const tip = new THREE.Vector3(0, -r * 0.35, 0).applyEuler(new THREE.Euler(Math.PI * 0.72, turn, 0));
  b.ball(0.05, x + tip.x, y + r * 1.25 + tip.y, z + tip.z, color, { glow: 2.4, ao: false }, 6);
}
function banner(b: Batch, x: number, y: number, z: number, w: number, h: number, turn: number, color: THREE.ColorRepresentation) {
  const keep = b.at; b.at = keep.clone().multiply(new THREE.Matrix4().makeTranslation(x, y, z)).multiply(new THREE.Matrix4().makeRotationY(turn));
  b.quad([-w / 2, -h, 0.02], [w / 2, -h, 0.02], [w / 2, 0, 0], [-w / 2, 0, 0], color, { glow: 0.25, ao: false }).quad([-w / 2, -h - 0.12, 0.02], [0, -h, 0.02], [0, -h, 0.02], [-w / 2, -h, 0.02], color, { glow: 0.25, ao: false }).quad([0, -h, 0.02], [w / 2, -h - 0.12, 0.02], [w / 2, -h, 0.02], [0, -h, 0.02], color, { glow: 0.25, ao: false });
  b.box(w + 0.08, 0.03, 0.03, 0, 0, 0, "#e6c572").add(new THREE.CircleGeometry(w * 0.26, 4), "#fff2cf", { y: -h * 0.45, z: 0.03, glow: 0.8, ao: false });
  b.at = keep;
}
function hologram(b: Batch, x: number, y: number, z: number, w: number, h: number, turn: number, kind: number) {
  const keep = b.at; b.at = keep.clone().multiply(new THREE.Matrix4().makeTranslation(x, y, z)).multiply(new THREE.Matrix4().makeRotationY(turn));
  b.quad([-w / 2, 0, 0], [w / 2, 0, 0], [w / 2, h, 0], [-w / 2, h, 0], "#ffffff", { cell: CELL.screen[kind % 4], ao: false }).quad([w / 2, 0, -0.03], [-w / 2, 0, -0.03], [-w / 2, h, -0.03], [w / 2, h, -0.03], DARK, { cell: CELL.metal });
  b.at = keep;
}

/** A palm with a leaning trunk and folded fronds. */
export function palm(b: Batch, x: number, y: number, z: number, h: number, rand: () => number) {
  const turn = rand() * 6.3, lean = 0.12 + rand() * 0.2, steps = 5;
  for (let i = 0; i < steps; i++) { const k = (i + 0.5) / steps, out = lean * k * k * h; b.add(new THREE.CylinderGeometry(0.045 - i * 0.004, 0.055 - i * 0.004, h / steps + 0.03, 6), i % 2 ? "#8a6747" : "#765639", { x: x + Math.cos(turn) * out, y: y + k * h, z: z + Math.sin(turn) * out, rz: -Math.cos(turn) * lean * k * 1.7, rx: Math.sin(turn) * lean * k * 1.7 }); }
  const cx = x + Math.cos(turn) * lean * h, cz = z + Math.sin(turn) * lean * h, top = y + h;
  for (let f = 0; f < 8; f++) {
    const a = (f / 8) * Math.PI * 2 + rand() * 0.4, long = h * (0.42 + rand() * 0.14), side = [-Math.sin(a) * 0.1, Math.cos(a) * 0.1], green = tint("#3f9a55", "#a6d86a", rand() * 0.5);
    let px = cx, py = top, pz = cz;
    for (let k = 1; k <= 3; k++) {
      const r = (k / 3) * long, nx = cx + Math.cos(a) * r, nz = cz + Math.sin(a) * r, ny = top + Math.sin(k * 0.95) * long * 0.3 - k * k * long * 0.045, w0 = k === 1 ? 0.35 : 1, w1 = k === 3 ? 0.1 : 1;
      for (const s of [1, -1]) { const A = [px, py, pz], B = [nx, ny, nz], C = [nx + side[0] * s * w1, ny - 0.05 * w1, nz + side[1] * s * w1], D = [px + side[0] * s * w0, py - 0.05 * w0, pz + side[1] * s * w0]; if (s > 0) b.quad(D, C, B, A, green, { cell: CELL.leaf }); else b.quad(A, B, C, D, tint(green, "#ffffff", 0.12), { cell: CELL.leaf }); }
      px = nx; py = ny; pz = nz;
    }
  }
  for (let i = 0; i < 3; i++) b.ball(0.04, cx + Math.cos(i * 2.1) * 0.06, top - 0.05, cz + Math.sin(i * 2.1) * 0.06, "#c98a3d", {}, 5);
}
/** A leafy clump with lit tops and shaded undersides. */
export function crown(r: number, seed: number, detail = 1) {
  const g = new THREE.IcosahedronGeometry(r, detail), p = g.attributes.position, tone = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i), k = 1 + 0.2 * Math.sin(x * 9 / r * 0.4 + seed) * Math.sin(y * 7 / r * 0.5 + seed * 2) + 0.1 * Math.sin(z * 13 / r * 0.5 + seed);
    p.setXYZ(i, x * k, y * k * 0.88, z * k);
    const light = 0.5 + 0.5 * (y / r); tone.set([0.5 + light * 0.62, 0.55 + light * 0.55, 0.62 + light * 0.18], i * 3);
  }
  g.computeVertexNormals();
  const n = g.attributes.normal, v = new THREE.Vector3(), out = new THREE.Vector3(); // mostly round, a little faceted: reads as foliage
  for (let i = 0; i < p.count; i++) { out.fromBufferAttribute(p, i).normalize(); v.fromBufferAttribute(n, i).lerp(out, 0.72).normalize(); n.setXYZ(i, v.x, v.y, v.z); }
  g.setAttribute("color", new THREE.BufferAttribute(tone, 3));
  return g;
}
export function tree(b: Batch, x: number, y: number, z: number, s: number, color: THREE.ColorRepresentation, seed = 1) {
  b.tube(0.07 * s, 0.04 * s, 0.6 * s, x, y, z, TRUNK, {}, 6);
  for (const [dx, dy, dz, r] of [[0, 0.92, 0, 0.36], [0.22, 0.72, 0.1, 0.26], [-0.2, 0.74, 0.12, 0.25], [0.02, 0.7, -0.24, 0.26]]) b.add(crown(r * s, seed + dx * 9, 1), color, { x: x + dx * s, y: y + dy * s, z: z + dz * s, cell: CELL.leaf });
}

const PORTAL = { vertexShader: "varying vec2 vAt; void main(){ vAt = uv * 2. - 1.; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }" };
/** The swirling film inside the Gate. */
function portalFilm(color: string, r: number) {
  return new THREE.Mesh(new THREE.CircleGeometry(r, 40), new THREE.ShaderMaterial({
    uniforms: { uTime: clock, uColor: { value: new THREE.Color(color) } }, transparent: true, side: THREE.DoubleSide, depthWrite: false, ...PORTAL,
    fragmentShader: `varying vec2 vAt; uniform float uTime; uniform vec3 uColor;
      void main(){ float d = length(vAt), a = atan(vAt.y, vAt.x);
        float s = sin(a * 3. + d * 9. - uTime * 2.2) * .5 + .5, t = sin(a * 5. - d * 14. + uTime * 1.4) * .5 + .5;
        vec3 c = mix(vec3(.02, .03, .16), uColor, .25 + .75 * s * (1. - d * .4)) + vec3(.9, .8, 1.) * pow(t * s, 5.) + uColor * smoothstep(.72, 1., d) * 1.4;
        c += vec3(1.) * smoothstep(.28, 0., d) * .55;
        gl_FragColor = vec4(c, .94 * smoothstep(1., .97, d));
        #include <colorspace_fragment>
      }`,
  }));
}
/** Clear water with moving light, for fountains and ponds. */
export function pool(color: THREE.ColorRepresentation, r: number, square = false) {
  return new THREE.Mesh(square ? new THREE.PlaneGeometry(r * 2, r * 2) : new THREE.CircleGeometry(r, 36), new THREE.ShaderMaterial({
    uniforms: { uTime: clock, uColor: { value: new THREE.Color(color) }, uR: { value: r } }, transparent: true,
    vertexShader: "varying vec2 vAt; varying vec3 vW; void main(){ vAt = position.xy; vec4 w = modelMatrix * vec4(position, 1.); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }",
    fragmentShader: `varying vec2 vAt; varying vec3 vW; uniform float uTime, uR; uniform vec3 uColor;
      void main(){ vec2 p = vAt * 5.; float t = uTime * .9, c = 0.;
        for (int i = 0; i < 3; i++) { p += vec2(sin(p.y * 1.3 + t + float(i)), cos(p.x * 1.2 - t * .8 + float(i) * 2.)) * .6; c += abs(sin(p.x + p.y)); }
        float net = pow(1. - c / 3., 3.), d = length(vAt) / uR, look = pow(1. - abs(normalize(cameraPosition - vW).y), 2.);
        vec3 col = mix(uColor * .28, uColor * .8, .35 + .3 * sin(length(vAt) * 16. - uTime * 3.) * (1. - min(d, 1.))) + vec3(.75, .95, 1.) * net * 1.3 + vec3(.5, .55, .8) * look * .5 + vec3(.8, .95, 1.) * smoothstep(.9, 1., d) * .25;
        gl_FragColor = vec4(col, .93);
        #include <colorspace_fragment>
      }`,
  }));
}

export interface Raised {
  solid: Batch; motes: Mote[]; extras: THREE.Object3D[];
  /** Parts that circle slowly above the roof, and how high they hang. */
  spin: { part: Batch; y: number }[];
}

/** Builds one building of a given level around its own middle. Doors face the front and right streets. */
export function raise(b: Building & { kind?: string }, level: number): Raised {
  const s = new Batch(), motes: Mote[] = [], extras: THREE.Object3D[] = [], spin: Raised["spin"] = [], rand = seeded(hash(b.id)), C = CELL;
  const wall = tint(b.color, "#ffffff", 0.22), deep = new THREE.Color(b.color).multiplyScalar(0.5), pale = tint(b.color, "#fff4e2", 0.62), glow = tint(b.color, "#ffffff", 0.15);
  const core = b.id === "core", w = core ? 2.3 : 1.95;
  const lay = (m: THREE.Mesh, x: number, y: number, z: number) => { m.rotation.x = -Math.PI / 2; m.position.set(x, y, z); extras.push(m); return m; };
  const steps = (size: number, h = 0.12) => { s.box(size, h, size, 0, 0, 0, STONE, { cell: C.stone, top: C.cobble }); for (let i = 0; i < 2; i++) { s.box(0.56, h * (0.66 - i * 0.33), 0.1, 0, 0, size / 2 + 0.05 + i * 0.1, TRIM).box(0.1, h * (0.66 - i * 0.33), 0.56, size / 2 + 0.05 + i * 0.1, 0, 0, TRIM); } return h; };

  if (b.roof === "garden") {
    s.box(2.7, 0.07, 2.7, 0, 0, 0, "#7fbf6a", { cell: C.leaf, top: C.leaf });
    for (const [x, z, a, c] of [[0, 0, 2.7, 0.42], [0, 0, 0.42, 2.7]]) s.box(a, 0.085, c, x, 0, z, "#e3d3b4", { top: C.cobble });
    s.tube(0.62, 0.62, 0.16, 0, 0, 0, STONE, { cell: C.cobble }, 20); lay(pool("#38d6e8", 0.52), 0, 0.17, 0);
    motes.push({ at: [0, 0.3, 0], go: [0, 1.5, 0], life: 0.95, size: 0.07, color: "#c9f6ff", n: 40, spread: 0.06, fall: 3.1 });
    s.tube(0.1, 0.06, 0.28, 0, 0.1, 0, TRIM);
    const at: Flat[] = [[-0.9, -0.9], [0.95, -0.95], [-0.95, 0.9], [0.98, 0.92], [-0.35, -1.1], [1.1, -0.3], [-1.12, 0.32], [0.38, 1.14]];
    at.slice(0, 2 + level).forEach(([x, z], i) => tree(s, x, 0.07, z, i < 4 ? 0.95 + rand() * 0.3 : 0.55, tint(i % 3 ? "#57b35f" : "#ff9fc2", b.color, 0.25), i * 3));
    for (let i = 0; i < 46; i++) { const x = (rand() - 0.5) * 2.5, z = (rand() - 0.5) * 2.5; if (Math.abs(x) < 0.28 || Math.abs(z) < 0.28) continue; s.ball(0.035 + rand() * 0.025, x, 0.12, z, ["#ff7fb0", "#ffe27a", "#b99cff", "#ffffff"][i % 4], { glow: 0.45 }, 5); }
    for (const [x, z, t] of [[0.5, 0.72, 0], [-0.72, 0.5, Math.PI / 2]]) s.box(0.4, 0.05, 0.13, x, 0.2, z, "#a8764b", { ry: t, cell: C.wood }).box(0.34, 0.14, 0.05, x, 0.07, z, DARK, { ry: t });
    for (const x of [-1.28, 1.28]) for (const z of [-1.28, 1.28]) { s.tube(0.03, 0.03, 0.55, x, 0, z, DARK); lantern(s, x, 0.58, z, "#ffe0a0"); }
    motes.push({ at: [0, 0.5, 0], go: [0, 0.12, 0], life: 6, size: 0.09, color: "#e8ff8a", n: 16, spread: 2.5 });
    return { solid: s, motes, extras, spin };
  }
  if (b.roof === "water") {
    s.box(2.75, 0.14, 2.75, 0, 0, 0, STONE, { cell: C.stone, top: C.cobble }); s.add(new THREE.RingGeometry(1.16, 1.3, 40), TRIM, { y: 0.15, rx: -Math.PI / 2 }); s.add(new THREE.CylinderGeometry(1.3, 1.3, 0.1, 40, 1, true), TRIM, { y: 0.1 });
    lay(pool(b.color, 1.17), 0, 0.16, 0);
    // a boardwalk with lanterns out over the water
    for (let i = 0; i < 9; i++) s.box(0.34, 0.03, 0.12, 0, 0.27, 1.3 - i * 0.14, i % 2 ? "#b98a5c" : "#a87a4e", { cell: C.wood, top: C.wood });
    for (let i = 0; i < 3; i++) for (const x of [-0.19, 0.19]) { const z = 1.2 - i * 0.48; s.tube(0.022, 0.022, 0.62, x, 0, z, "#6a4a30", {}, 5); lantern(s, x, 0.66, z, "#ffc873", 0.05); }
    s.tube(0.34, 0.3, 0.16, 0, 0.12, -0.3, STONE, { cell: C.cobble }, 14).tube(0.1, 0.07, 0.3 + level * 0.12, 0, 0.2, -0.3, TRIM, { cell: C.column }).tube(0.1, 0.26, 0.08, 0, 0.42 + level * 0.12, -0.3, TRIM, {}, 14);
    motes.push({ at: [0, 0.55 + level * 0.12, -0.3], go: [0, 1.3 + level * 0.1, 0], life: 1.15, size: 0.075, color: "#d6f8ff", n: 60, spread: 0.05, fall: 3.2 });
    for (let i = 0; i < 7; i++) { const a = i * 0.9 + 0.5; s.add(new THREE.CircleGeometry(0.09, 9, 0.3, 5.7), "#58b765", { x: Math.cos(a) * 0.93, y: 0.175, z: Math.sin(a) * 0.93 - 0.05, rx: -Math.PI / 2 }); if (i % 2) s.ball(0.04, Math.cos(a) * 0.93, 0.2, Math.sin(a) * 0.93 - 0.05, "#ffb3d6", { glow: 0.7 }, 6); }
    for (const [x, z] of [[-1.2, -1.2], [1.2, -1.2], [-1.2, 1.2]]) palm(s, x, 0.14, z, 1.1 + level * 0.1, rand);
    return { solid: s, motes, extras, spin };
  }
  if (b.roof === "portal") {
    const R = 0.74 + level * 0.09;
    s.at.makeRotationY(Math.PI / 4); // it faces the middle of the city, so it can be seen through from either street
    for (let i = 0; i < 3; i++) s.tube(1.42 - i * 0.22, 1.36 - i * 0.22, 0.1, 0, i * 0.1, 0, i === 1 ? "#8f95b5" : STONE, { cell: C.cobble }, 24);
    neon(s, ring(1.36, 24), 0.05, glow); neon(s, ring(0.98, 24), 0.25, glow);
    const cy = 0.34 + R, n = 18;
    for (let i = 0; i < n; i++) { const a = (i / n) * Math.PI * 2; s.add(new THREE.BoxGeometry(0.28, (Math.PI * 2 * R) / n + 0.03, 0.36), i % 2 ? "#9aa0c0" : "#b7bbd2", { x: Math.cos(a) * (R + 0.1), y: cy + Math.sin(a) * (R + 0.1), rz: a, cell: i % 2 ? C.rune : C.stone }); if (i % 3 === 0) s.add(new THREE.OctahedronGeometry(0.1), glow, { x: Math.cos(a) * (R + 0.34), y: cy + Math.sin(a) * (R + 0.34), rz: a, glow: 1.3 }); }
    for (const x of [-1, 1]) { s.box(0.3, 1.1, 0.3, x * 1.08, 0.1, 0.55, "#8d93b3", { cell: C.rune }).add(new THREE.OctahedronGeometry(0.16), glow, { x: x * 1.08, y: 1.48, z: 0.55, sy: 1.5, glow: 1.3 }); }
    const film = portalFilm(b.color, R); film.position.y = cy; extras.push(film);
    motes.push({ at: [0, 0.4, 0.1], go: [0, 0.55, 0.15], life: 3.2, size: 0.1, color: b.color, n: 26, spread: 1.5 });
    film.position.applyAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 4); film.rotation.y = Math.PI / 4;
    return { solid: s, motes, extras, spin };
  }

  if (b.roof === "peak") {
    const base = steps(w + 0.42), cluster = b.id === "personas" || b.kind === "home";
    const house = (x: number, z: number, hw: number, hd: number, floors: number, turn: number, roof: THREE.ColorRepresentation) => {
      const keep = s.at; s.at = keep.clone().multiply(new THREE.Matrix4().makeTranslation(x, 0, z)).multiply(new THREE.Matrix4().makeRotationY(turn));
      const bays = Math.max(1, Math.round(hw / 0.62));
      storey(s, square(hw, hd), base, 0.5, bays, [C.arch[0], C.arch[1], C.stone], "#cfc4bb", rand, C.doorWood);
      let y = base + 0.5;
      for (let f = 1; f < floors; f++) { const o = 0.08 + f * 0.03; s.box(hw + o, 0.06, hd + o, 0, y - 0.03, 0, "#6b4630", { cell: C.wood }); storey(s, square(hw + o, hd + o), y, 0.43, bays, C.timber, pale, rand); y += 0.43; }
      const o = floors > 1 ? 0.08 + (floors - 1) * 0.03 : 0, tall = 0.5 + hd * 0.34;
      gable(s, hw + o, hd + o, tall, y, roof, pale);
      // dormer windows look out of the front slope
      for (const dx of hw > 1.2 ? [-hw * 0.26, hw * 0.26] : [0]) { s.box(0.34, 0.34, 0.5, dx, y + 0.08, hd * 0.26, pale, { cell: C.timber[0] }); const k2 = s.at; s.at = k2.clone().multiply(new THREE.Matrix4().makeTranslation(dx, 0, hd * 0.26)).multiply(new THREE.Matrix4().makeRotationY(Math.PI / 2)); gable(s, 0.5, 0.34, 0.22, y + 0.42, roof, pale, 0.05); s.at = k2; }
      s.at = keep;
      return { y, tall };
    };
    const roof = tint(b.color, "#5a2030", 0.18);
    if (cluster) {
      const a = house(-0.42, -0.42, 1.05, 1, Math.max(1, level - 1), 0, roof); house(0.52, -0.4, 0.82, 0.95, Math.max(1, level - 2), Math.PI / 2, tint(b.color, "#3f6fd8", 0.4)); house(0.1, 0.55, 1, 0.78, Math.max(1, Math.ceil(level / 2)), 0, tint(b.color, "#ff7a6a", 0.35));
      chimney(s, motes, -0.72, a.y + a.tall * 0.4, -0.55, a.tall * 0.75, 0.08);
      for (let i = 0; i < 7; i++) lantern(s, -0.85 + i * 0.28, 1.02 - Math.sin((i / 6) * Math.PI) * 0.16, 1.02, ["#ffd27a", "#ff9ad0", "#9fe3ff"][i % 3], 0.04);
    } else {
      const main = house(0, -0.1, w * 0.96, w * 0.78, Math.max(1, level), 0, roof);
      chimney(s, motes, -w * 0.3, main.y + main.tall * 0.35, -0.35, main.tall * 0.85, 0.1);
      // a side wing with its own roof, and an awning over the door
      if (level > 2) { const k = s.at; s.at = k.clone().multiply(new THREE.Matrix4().makeTranslation(w * 0.22, 0, 0.35)).multiply(new THREE.Matrix4().makeRotationY(Math.PI / 2)); storey(s, square(0.95, 0.8, -0.12), base + 0.5, 0.43 * Math.min(2, level - 2), 1, C.timber, pale, rand); s.at = s.at.clone().multiply(new THREE.Matrix4().makeTranslation(-0.12, 0, 0)); gable(s, 0.95, 0.8, 0.62, base + 0.5 + 0.43 * Math.min(2, level - 2), tint(roof, "#ffffff", 0.12), pale, 0.1); s.at = k; }
      s.quad([-0.36, base + 0.44, w * 0.39 + 0.16], [0.36, base + 0.44, w * 0.39 + 0.16], [0.36, base + 0.58, w * 0.29], [-0.36, base + 0.58, w * 0.29], wall, { cell: C.awning });
      for (const x of [-0.42, 0.42]) lantern(s, x, base + 0.44, w * 0.34, "#ffc873");
      banner(s, -w * 0.48 - 0.06, base + 0.5 + 0.42 * level, 0.25, 0.26, 0.55, -Math.PI / 2, wall); banner(s, w * 0.5 + 0.1, base + 0.5 + 0.42 * level, -0.3, 0.26, 0.55, Math.PI / 2, wall);
      for (const [x, z] of [[-0.85, 1.05], [0.85, 1.05]]) s.tube(0.11, 0.13, 0.18, x, 0.1, z, "#9a6a48", { cell: C.wood }, 10).add(crown(0.15, x * 5, 1), "#63b05c", { x, y: 0.36, z, cell: C.leaf });
    }
    neon(s, square(w + 0.42), 0.02, glow, 0.03);
  } else if (b.roof === "dome") {
    const base = steps(w + 0.5), h = 0.5 + level * 0.34, body = square(w * 0.84);
    const health = b.id === "health", vault = b.id === "vault", memory = b.id === "memory";
    for (let y = base, left = h; left > 0.05; y += Math.min(left, 0.62), left -= 0.62) storey(s, body, y, Math.min(left, 0.62), 3, memory ? [C.shelf, C.arch[0], C.arch[1]] : [...C.arch], y === base ? pale : wall, rand, y === base ? (vault ? C.doorVault : C.doorWood) : undefined);
    const a = w / 2 - 0.02, rows = [-1, -0.36, 0.36, 1];
    for (const k of rows) for (const [x, z] of [[k * a, a], [a, -k * a], [k * a, -a], [-a, k * a]] as Flat[]) s.tube(0.075, 0.06, h - 0.1, x, base + 0.05, z, TRIM, { cell: C.column }, 9).box(0.19, 0.06, 0.19, x, base, z, TRIM).box(0.19, 0.06, 0.19, x, base + h - 0.07, z, TRIM);
    const top = base + h; s.box(w + 0.22, 0.14, w + 0.22, 0, top, 0, TRIM, { topColor: STONE, top: C.cobble }); neon(s, square(w + 0.22), top + 0.045, glow);
    for (const [x, z] of square(w + 0.05)) s.box(0.16, 0.16, 0.16, x, top + 0.14, z, TRIM).ball(0.07, x, top + 0.36, z, glow, { glow: 0.9 }, 7);
    const r = w * 0.38, drum = ring(r, 12); storey(s, drum, top + 0.14, 0.3, 1, [C.arch[0], C.arch[1]], pale, rand); s.add(new THREE.TorusGeometry(r + 0.01, 0.045, 6, 24), TRIM, { y: top + 0.45, rx: Math.PI / 2 });
    s.add(new THREE.SphereGeometry(r, 24, 9, 0, Math.PI * 2, 0, Math.PI / 2), tint(b.color, "#ffffff", 0.1), { y: top + 0.45, sy: 1.12, cell: C.dome });
    const peak = top + 0.45 + r * 1.12; s.tube(0.13, 0.11, 0.16, 0, peak - 0.03, 0, TRIM, {}, 8).add(new THREE.ConeGeometry(0.15, 0.24, 8), glow, { y: peak + 0.24, cell: C.dome }).ball(0.06, 0, peak + 0.4, 0, "#fff3cf", { glow: 2 }, 6);
    if (b.id === "council") for (let i = 0; i < 3; i++) banner(s, -0.5 + i * 0.5, top - 0.04, a + 0.1, 0.22, 0.55, 0, b.color);
    if (memory) { const halo = new Batch(); for (let i = 0; i < 9; i++) { const t = (i / 9) * Math.PI * 2; halo.box(0.16, 0.22, 0.045, Math.cos(t) * (r + 0.34), 0, Math.sin(t) * (r + 0.34), i % 2 ? "#9fb0ff" : "#d4dbff", { ry: -t, glow: 0.8, ao: false }); } spin.push({ part: halo, y: top + 0.75 }); }
    if (health) { motes.push({ at: [0, 0.3, a + 0.25], go: [0, 0.5, 0], life: 3, size: 0.12, color: b.color, n: 12, spread: 1.6 }); }
  } else if (b.roof === "spire") {
    const base = steps(w + 0.4), studio = b.id === "studio", uplink = b.id === "uplink", sides = 8;
    storey(s, square(w * 0.94), base, 0.56, 3, [C.shop, C.glass[0], C.metal], "#d6dced", rand, C.doorGlass); s.box(w + 0.08, 0.1, w + 0.08, 0, base + 0.56, 0, DARK, { cell: C.metal, top: C.cobble, topColor: "#8a90a8" }); neon(s, square(w + 0.08), base + 0.585, glow);
    let y = base + 0.66, r = w * 0.44;
    for (let f = 0; f < level + 1; f++) {
      const r2 = r * 0.93, h = 0.5, low = ring(r, sides), high = r2 / r;
      low.forEach((p, i) => s.wall(p, low[(i + 1) % sides], y, y + h, f % 2 ? wall : pale, { cell: i % 4 === 1 ? C.metal : C.glass[Math.floor(rand() * 3)] }, high));
      for (const p of low) s.add(new THREE.BoxGeometry(0.05, h, 0.05), DARK, { x: p[0] * 0.985, y: y + h / 2, z: p[1] * 0.985 });
      if (f % 2) { s.add(new THREE.CylinderGeometry(r + 0.13, r + 0.05, 0.07, 16), TRIM, { y }); neon(s, ring(r + 0.13, 16), y - 0.01, glow, 0.04, 1.8); }
      y += h; r = r2;
    }
    lid(s, ring(r, sides), y, DARK, C.metal); s.add(new THREE.CylinderGeometry(r + 0.1, r, 0.1, 16), DARK, { y: y + 0.05 }); neon(s, ring(r + 0.1, 16), y + 0.03, glow, 0.04, 1.8);
    if (studio) {
      // a broadcast mast with crossed struts, dishes and a warning light
      const m = 1.7; for (const [x, z] of square(0.34)) s.add(new THREE.BoxGeometry(0.035, m, 0.035), "#ff8fb8", { x: x * 0.6, y: y + m / 2, z: z * 0.6 });
      for (let i = 0; i < 5; i++) for (const t of [0, 1]) s.add(new THREE.BoxGeometry(0.3, 0.02, 0.02), "#ffd9e6", { y: y + 0.25 + i * 0.3, z: t ? 0 : 0.1, x: t ? 0.1 : 0, ry: (t * Math.PI) / 2, rz: i % 2 ? 0.7 : -0.7 });
      dish(s, -0.38, y + 0.05, 0.2, 0.22, 0.5, "#ff5aa0"); dish(s, 0.36, y + 0.05, 0.26, 0.18, -0.7, "#ff5aa0"); s.ball(0.07, 0, y + m + 0.05, 0, "#ff3b5c", { glow: 2.5, ao: false }); hologram(s, 0, base + 0.86, w * 0.47 + 0.08, 0.8, 0.55, 0, 0);
      for (const k of [0.5, 0.95]) s.add(new THREE.TorusGeometry(k * 0.5, 0.014, 4, 28), b.color, { y: y + m - 0.1 - k * 0.25, rx: Math.PI / 2, glow: 1.6, ao: false });
    } else if (uplink) { dish(s, 0, y + 0.1, 0, 0.62, 0.6, "#ffe27a"); dish(s, -w * 0.38, base + 0.66, w * 0.34, 0.2, 0.9, "#ffe27a"); hologram(s, w * 0.47 + 0.08, base + 0.9, 0, 0.7, 0.5, Math.PI / 2, 1); }
    else {
      s.add(new THREE.ConeGeometry(r + 0.06, 0.95, 8), b.color, { y: y + 0.57, cell: C.dome }).tube(0.03, 0.015, 0.5, 0, y + 1, 0, TRIM).ball(0.07, 0, y + 1.52, 0, "#ffffff", { glow: 2, ao: false });
      for (const [rx, k] of [[1.25, 0.85], [1.9, 0.7]]) s.add(new THREE.TorusGeometry(k * 0.72, 0.022, 5, 36), glow, { y: y + 0.75, rx, ry: 0.35, glow: 1.5, ao: false }); hologram(s, 0, base + 0.86, w * 0.47 + 0.08, 0.75, 0.5, 0, 2);
    }
    for (const [x, z] of [[-0.82, 0.82], [0.82, 0.82], [0.82, -0.82]]) s.add(crown(0.17, x + z * 3, 1), "#5fb47a", { x, y: base + 0.76, z, cell: C.leaf });
  } else if (b.roof === "crown") {
    const base = steps(w + 0.5, 0.18), h = 0.9 + level * 0.42, r = w * 0.34;
    storey(s, square(w * 0.94), base, 0.72, 3, [...C.arch], pale, rand, C.doorWood); s.box(w + 0.06, 0.12, w + 0.06, 0, base + 0.72, 0, TRIM, { top: C.cobble, topColor: STONE }); neon(s, square(w + 0.06), base + 0.76, glow);
    for (let y = base + 0.84, f = 0; f < level + 1; f++, y += h / (level + 1)) storey(s, ring(r, 10), y, h / (level + 1), 1, f % 2 ? C.glass : C.arch, wall, rand);
    const y = base + 0.84 + h; s.add(new THREE.CylinderGeometry(r + 0.12, r, 0.14, 20), TRIM, { y: y + 0.07 }); neon(s, ring(r + 0.12, 20), y + 0.05, glow, 0.05, 1.8); s.add(new THREE.ConeGeometry(r, 1.5, 10), b.color, { y: y + 0.88, cell: C.dome }).ball(0.1, 0, y + 1.7, 0, "#ffffff", { glow: 2, ao: false });
    s.add(new THREE.TorusGeometry(r + 0.42, 0.035, 6, 44), glow, { y: y + 0.45, rx: Math.PI / 2 + 0.16, glow: 1.6, ao: false });
    for (const [x, z] of square(w * 0.88)) { const t = base + 0.3 + h * 0.66; storey(s, ring(0.24, 7).map(([a, c]) => [a + x, c + z] as Flat), base, t, 1, [C.arch[0], C.arch[3]], pale, rand); s.add(new THREE.CylinderGeometry(0.31, 0.25, 0.1, 10), TRIM, { x, y: base + t, z }).add(new THREE.ConeGeometry(0.29, 0.75, 8), b.color, { x, y: base + t + 0.42, z, cell: C.dome }).ball(0.055, x, base + t + 0.84, z, "#ffffff", { glow: 2, ao: false }, 6); banner(s, x * 1.0 + 0, base + t * 0.9, z + 0.27, 0.2, 0.5, 0, b.color); }
    motes.push({ at: [0, y + 0.3, 0], go: [0, 0.35, 0], life: 4, size: 0.09, color: b.color, n: 18, spread: 1.8 });
  } else {
    const base = steps(w + 0.4), forge = b.id === "forge", armory = b.id === "armory", goals = b.id === "goals", shopkeeper = b.kind === "shop";
    storey(s, square(w), base, 0.58, 3, forge ? [C.brick, C.arch[0], C.shutter] : [C.shop, C.shop, C.metal], forge ? "#c98a70" : "#dfe3ee", rand, armory ? C.doorVault : C.doorGlass); s.box(w + 0.12, 0.09, w + 0.12, 0, base + 0.58, 0, DARK, { cell: C.metal, top: C.metal, topColor: "#7d859c" }); neon(s, square(w + 0.12), base + 0.605, glow);
    for (const turn of [0, Math.PI / 2]) { const k = s.at; s.at = k.clone().multiply(new THREE.Matrix4().makeRotationY(turn)); for (const x of [-1, 1]) s.quad([x * 0.64 - 0.3, base + 0.4, w / 2 + 0.24], [x * 0.64 + 0.3, base + 0.4, w / 2 + 0.24], [x * 0.64 + 0.3, base + 0.55, w / 2], [x * 0.64 - 0.3, base + 0.55, w / 2], wall, { cell: C.awning }); s.at = k; }
    let y = base + 0.67, size = w * 0.9;
    for (let f = 1; f <= level; f++) { if (f === 4) { s.box(size + 0.06, 0.07, size + 0.06, 0, y, 0, DARK, { cell: C.metal, top: C.cobble, topColor: "#8f95a8" }); neon(s, square(size + 0.06), y + 0.02, glow); y += 0.07; for (const [x, z] of square(size * 0.9)) s.add(crown(0.12, x * z, 1), "#62b06c", { x, y: y + 0.08, z, cell: C.leaf }); size *= 0.76; } storey(s, square(size), y, 0.46, 3, forge && f % 2 ? [C.brick, C.arch[0], C.arch[1]] : C.glass, f % 2 ? wall : pale, rand); for (const [x, z] of square(size)) s.box(0.09, 0.46, 0.09, x, y, z, DARK, { cell: C.metal }); y += 0.46; }
    s.box(size + 0.1, 0.1, size + 0.1, 0, y, 0, DARK, { cell: C.metal, top: C.metal, topColor: "#6d7590" }); neon(s, square(size + 0.1), y + 0.03, glow, 0.04, 1.8); y += 0.1;
    const q = size * 0.28;
    s.box(0.34, 0.2, 0.28, -q, y, -q, "#cfd6e4", { cell: C.metal, top: C.vent, topColor: "#ffffff" }).box(0.24, 0.16, 0.24, -q, y, q * 0.6, "#cfd6e4", { cell: C.metal, top: C.vent, topColor: "#ffffff" });
    if (forge) { chimney(s, motes, q, y, -q, 0.95, 0.13, true); chimney(s, motes, q * 0.1, y, -q, 0.7, 0.1, true); s.box(0.5, 0.05, 0.34, q * 0.5, y, q * 0.7, "#ff8a2a", { glow: 1.6, ao: false }); hologram(s, 0, base + 0.95, w * 0.45 + 0.06, 0.62, 0.5, 0, 3); }
    else {
      for (let i = 0; i < 2; i++) s.quad([0, y + 0.06, q * (0.2 + i) + 0.12], [0.44, y + 0.06, q * (0.2 + i) + 0.12], [0.44, y + 0.22, q * (0.2 + i) - 0.12], [0, y + 0.22, q * (0.2 + i) - 0.12], "#ffffff", { cell: C.solar });
      s.tube(0.15, 0.15, 0.3, q, y + 0.12, -q, "#b98a5c", { cell: C.wood }, 10).add(new THREE.ConeGeometry(0.18, 0.14, 10), DARK, { x: q, y: y + 0.49, z: -q }); s.tube(0.018, 0.01, 0.8, 0, y, -q, TRIM, {}, 5).ball(0.045, 0, y + 0.82, -q, "#ff4d5e", { glow: 2.5, ao: false }, 6);
      if (goals) { s.tube(0.03, 0.02, 1.2, -q, y, q, TRIM).quad([-q, y + 0.75, q], [-q + 0.62, y + 0.72, q + 0.06], [-q + 0.62, y + 1.1, q + 0.06], [-q, y + 1.16, q], b.color, { glow: 0.5, ao: false }).quad([-q + 0.62, y + 0.72, q + 0.05], [-q, y + 0.75, q - 0.01], [-q, y + 1.16, q - 0.01], [-q + 0.62, y + 1.1, q + 0.05], b.color, { glow: 0.5, ao: false }); }
      hologram(s, 0, base + 0.95, w * 0.45 + 0.06, 0.7, 0.55, 0, goals ? 2 : armory ? 3 : shopkeeper ? 1 : 0);
    }
  }
  // doorstep lights and greenery so every plot meets its street
  for (const [x, z] of [[-1.25, 1.25], [1.25, 1.25], [1.25, -1.25]] as Flat[]) { s.tube(0.1, 0.12, 0.13, x, 0, z, STONE, { cell: C.cobble }, 8).add(crown(0.15, x * 3 + z, 1), rand() < 0.3 ? "#ff8fbf" : "#58a862", { x, y: 0.24, z, cell: C.leaf }); }
  return { solid: s, motes, extras, spin };
}

/** An empty plot: pegs, a blueprint on the ground and a stack of materials. */
export function plotOnly(b: Building): Batch {
  const s = new Batch(), C = CELL;
  s.box(2.5, 0.05, 2.5, 0, 0, 0, "#c9b08c", { top: C.cobble, topColor: "#dcc8a0" });
  for (const [x, z] of square(2.1)) s.tube(0.03, 0.03, 0.5, x, 0, z, "#caa36a", {}, 5).ball(0.05, x, 0.53, z, b.color, { glow: 1.4, ao: false }, 6);
  for (let i = 0; i < 4; i++) s.box(0.5, 0.06, 0.09, -0.55, 0.05 + Math.floor(i / 2) * 0.06, -0.5 + (i % 2) * 0.12, "#b98a5c", { cell: C.wood, top: C.wood });
  s.box(0.26, 0.26, 0.26, 0.6, 0.05, -0.55, "#c79a66", { cell: C.wood, top: C.wood, ry: 0.4 }).box(0.3, 0.18, 0.22, 0.5, 0.05, 0.6, "#c07a62", { cell: C.brick, ry: -0.3 });
  s.box(0.04, 0.5, 0.04, 0, 0.05, 1.05, "#8a6a48").box(0.56, 0.32, 0.03, 0, 0.42, 1.05, "#e9dcc0", { cell: C.wood }).box(0.56, 0.05, 0.035, 0, 0.72, 1.05, b.color, { glow: 0.8 });
  return s;
}

/** Scaffolding and a crane around a building that is going up. */
export function scaffold(height: number, crane: boolean): Batch {
  const s = new Batch(), C = CELL, r = square(2.5), tall = Math.max(0.9, height);
  for (let i = 0; i < 4; i++) for (const t of [0, 0.5]) { const p = along(r[i], r[(i + 1) % 4], t); s.tube(0.022, 0.022, tall, p[0], 0, p[1], "#f0b45a", {}, 5); }
  for (let y = 0.45; y < tall; y += 0.5) for (let i = 0; i < 4; i++) { const [p, q] = [r[i], r[(i + 1) % 4]], long = Math.hypot(q[0] - p[0], q[1] - p[1]), x = (p[0] + q[0]) / 2, z = (p[1] + q[1]) / 2; s.box(i % 2 ? 0.16 : long, 0.025, i % 2 ? long : 0.16, x, y, z, "#b98a5c", { cell: C.wood, top: C.wood }); }
  s.box(0.5, 0.2, 0.06, -0.5, 0.05, 1.4, "#ffffff", { cell: C.hazard }).box(0.5, 0.2, 0.06, 0.6, 0.05, 1.4, "#ffffff", { cell: C.hazard });
  if (crane) { const h = tall + 1.4, x = -1.25, z = -1.25; for (let y = 0; y < h; y += 0.24) s.box(0.14, 0.2, 0.14, x, y, z, "#ffc23d", { cell: C.hazard }); s.box(0.24, 0.24, 0.24, x, h, z, "#e6ecf7", { cell: C.glass[0] }); s.add(new THREE.BoxGeometry(2.5, 0.08, 0.08), "#ffc23d", { x: x + 0.72, y: h + 0.28, z: z + 0.55, ry: -0.65, ao: false }).add(new THREE.BoxGeometry(0.01, 1, 0.01), "#d9deea", { x: x + 1.5, y: h - 0.24, z: z + 1.14 }).box(0.26, 0.12, 0.26, x + 1.5, h - 0.86, z + 1.14, "#c07a62", { cell: C.brick }).ball(0.05, x + 1.7, h + 0.36, z + 1.3, "#ff4d5e", { glow: 2.4, ao: false }, 6); }
  return s;
}

/** The round stage a painted building stands on. */
export function stage(b: Building): Batch {
  const s = new Batch(), C = CELL, glow = tint(b.color, "#ffffff", 0.15), big = b.id === "core" ? 1.42 : 1.34;
  s.tube(big, big - 0.03, 0.12, 0, 0, 0, STONE, { cell: C.stone }, 28).add(new THREE.CircleGeometry(big - 0.03, 28), "#c9c2bb", { y: 0.121, rx: -Math.PI / 2, cell: C.cobble });
  s.tube(big - 0.22, big - 0.25, 0.12, 0, 0.1, 0, TRIM, {}, 28).add(new THREE.CircleGeometry(big - 0.25, 28), tint(b.color, "#8f8aa0", 0.5), { y: 0.221, rx: -Math.PI / 2, cell: C.cobble });
  neon(s, ring(big - 0.01, 28), 0.05, glow, 0.035, 1.8); neon(s, ring(big - 0.22, 28), 0.16, glow, 0.035, 1.8);
  for (let i = 0; i < 8; i++) { const a = (i * Math.PI) / 4 + Math.PI / 8, x = Math.cos(a) * (big + 0.06), z = Math.sin(a) * (big + 0.06); if (i % 2) s.tube(0.05, 0.035, 0.42, x, 0, z, DARK, {}, 6).add(new THREE.OctahedronGeometry(0.055), glow, { x, y: 0.5, z, sy: 1.5, glow: 1.6, ao: false }); else s.add(crown(0.17, i + 1, 1), i % 4 ? "#ff8fbf" : "#58a862", { x, y: 0.14, z, cell: C.leaf }); }
  return s;
}
