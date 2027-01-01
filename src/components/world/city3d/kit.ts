// The toolbox of the 3D city: one batch turns many small shapes into a single draw call, and every
// surface is painted here in code onto two shared texture sheets.
import * as THREE from "three";

/** The same seed always gives the same city. */
export function seeded(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export const hash = (text: string) => [...text].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0, 2166136261);
export const tint = (color: THREE.ColorRepresentation, toward: THREE.ColorRepresentation, amount: number) => new THREE.Color(color).lerp(new THREE.Color(toward), amount);

/** Clock shared by everything that sways, flickers or flows. */
export const clock = { value: 0 };

interface Put {
  cell?: number; glow?: number; bone?: number; ao?: boolean;
  x?: number; y?: number; z?: number; rx?: number; ry?: number; rz?: number; sx?: number; sy?: number; sz?: number;
}
type Flat = [number, number];
const M = new THREE.Matrix4(), E = new THREE.Euler(), Q = new THREE.Quaternion(), P = new THREE.Vector3(), S = new THREE.Vector3();

/** Collects shapes with a colour, a texture cell and a glow, then hands back one geometry. */
export class Batch {
  private pos: number[] = []; private nor: number[] = []; private uv: number[] = []; private col: number[] = [];
  private glow: number[] = []; private bones: number[] = []; private idx: number[] = [];
  /** Moves everything added after it. */
  at = new THREE.Matrix4();
  constructor(private grid = 8) {}
  get empty() { return !this.idx.length; }

  private cellUv(cell: number, u: number, v: number): Flat {
    const pad = 0.02, n = this.grid;
    return [(cell % n + pad + u * (1 - 2 * pad)) / n, 1 - (Math.floor(cell / n) + 1 - (pad + v * (1 - 2 * pad))) / n];
  }
  private vertex(p: THREE.Vector3, n: THREE.Vector3, uv: Flat, c: THREE.Color, o: Put, y: number) {
    // Corners near the ground are darker, as if the street shaded them.
    const k = o.ao === false ? 1 : 0.68 + 0.32 * THREE.MathUtils.smoothstep(y, -0.05, 0.75);
    this.pos.push(p.x, p.y, p.z); this.nor.push(n.x, n.y, n.z); this.uv.push(...uv);
    this.col.push(c.r * k, c.g * k, c.b * k); this.glow.push(o.glow ?? 0); this.bones.push(o.bone ?? 0);
  }

  /** Any three.js shape. */
  add(geo: THREE.BufferGeometry, color: THREE.ColorRepresentation, o: Put = {}) {
    const c = new THREE.Color(color), base = this.pos.length / 3;
    M.compose(P.set(o.x ?? 0, o.y ?? 0, o.z ?? 0), Q.setFromEuler(E.set(o.rx ?? 0, o.ry ?? 0, o.rz ?? 0)), S.set(o.sx ?? 1, o.sy ?? 1, o.sz ?? 1));
    const m = this.at.clone().multiply(M), nm = new THREE.Matrix3().getNormalMatrix(m);
    const pos = geo.attributes.position, nor = geo.attributes.normal, uv = geo.attributes.uv, tone = geo.attributes.color;
    const p = new THREE.Vector3(), n = new THREE.Vector3(), mix = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      p.fromBufferAttribute(pos, i).applyMatrix4(m);
      n.fromBufferAttribute(nor, i).applyMatrix3(nm).normalize();
      if (tone) mix.fromBufferAttribute(tone as THREE.BufferAttribute, i).multiply(c);
      this.vertex(p, n, this.cellUv(o.cell ?? 0, uv ? uv.getX(i) : 0.5, uv ? uv.getY(i) : 0.5), tone ? mix : c, o, p.y);
    }
    if (geo.index) for (let i = 0; i < geo.index.count; i++) this.idx.push(base + geo.index.getX(i));
    else for (let i = 0; i < pos.count; i++) this.idx.push(base + i);
    geo.dispose();
    return this;
  }

  /** Four corners, counter-clockwise as seen from the front; `turn` rotates the picture by quarter turns. */
  quad(a: number[], b: number[], c: number[], d: number[], color: THREE.ColorRepresentation, o: Put & { turn?: number } = {}) {
    const pts = [a, b, c, d].map((v) => new THREE.Vector3(v[0], v[1], v[2]).applyMatrix4(this.at));
    const n = new THREE.Vector3().subVectors(pts[1], pts[0]).cross(new THREE.Vector3().subVectors(pts[3], pts[0])).normalize();
    const uvs: Flat[] = [[0, 0], [1, 0], [1, 1], [0, 1]], tone = new THREE.Color(color), base = this.pos.length / 3;
    pts.forEach((p, i) => this.vertex(p, n, this.cellUv(o.cell ?? 0, ...uvs[(i + (o.turn ?? 0)) % 4]), tone, o, p.y));
    this.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    return this;
  }

  /** A box standing at y, with its own picture on the sides and on top. */
  box(w: number, h: number, d: number, x: number, y: number, z: number, color: THREE.ColorRepresentation, o: Put & { top?: number; topColor?: THREE.ColorRepresentation } = {}) {
    const keep = this.at;
    if (o.ry) this.at = keep.clone().multiply(new THREE.Matrix4().makeTranslation(x, 0, z)).multiply(new THREE.Matrix4().makeRotationY(o.ry));
    const cx = o.ry ? 0 : x, cz = o.ry ? 0 : z, a = w / 2, b = d / 2;
    const r: Flat[] = [[cx - a, cz + b], [cx + a, cz + b], [cx + a, cz - b], [cx - a, cz - b]];
    for (let i = 0; i < 4; i++) this.wall(r[i], r[(i + 1) % 4], y, y + h, color, { cell: o.cell, glow: o.glow, ao: o.ao, bone: o.bone });
    this.quad([r[0][0], y + h, r[0][1]], [r[1][0], y + h, r[1][1]], [r[2][0], y + h, r[2][1]], [r[3][0], y + h, r[3][1]], o.topColor ?? color, { cell: o.top ?? 0, glow: o.glow, ao: o.ao, bone: o.bone });
    this.at = keep;
    return this;
  }
  wall(p: Flat, q: Flat, y0: number, y1: number, color: THREE.ColorRepresentation, o: Put = {}, lean = 1) {
    return this.quad([p[0], y0, p[1]], [q[0], y0, q[1]], [q[0] * lean, y1, q[1] * lean], [p[0] * lean, y1, p[1] * lean], color, o);
  }
  tube(r0: number, r1: number, h: number, x: number, y: number, z: number, color: THREE.ColorRepresentation, o: Put = {}, sides = 8) {
    return this.add(new THREE.CylinderGeometry(r1, r0, h, sides), color, { ...o, x, y: y + h / 2, z });
  }
  ball(r: number, x: number, y: number, z: number, color: THREE.ColorRepresentation, o: Put = {}, detail = 8) {
    return this.add(new THREE.SphereGeometry(r, detail, Math.ceil(detail * 0.7)), color, { ...o, x, y, z });
  }

  geometry(skinned = false) {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute("color", new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute("glow", new THREE.Float32BufferAttribute(this.glow, 1));
    if (skinned) {
      g.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(this.bones.flatMap((b) => [b, 0, 0, 0]), 4));
      g.setAttribute("skinWeight", new THREE.Float32BufferAttribute(this.bones.flatMap(() => [1, 0, 0, 0]), 4));
    }
    g.setIndex(this.idx);
    return g;
  }
}

/** Lambert light plus three cheap extras: parts that glow in their own colour, a rim of light, and a sway in the wind. */
export function surface(o: THREE.MeshLambertMaterialParameters = {}, extra: { sway?: number; rim?: THREE.ColorRepresentation } = {}) {
  const m = new THREE.MeshLambertMaterial({ vertexColors: true, ...o });
  const rim = { value: new THREE.Color(extra.rim ?? 0) };
  m.onBeforeCompile = (s) => {
    s.uniforms.uTime = clock;
    s.uniforms.uRim = rim;
    s.vertexShader = s.vertexShader
      .replace("#include <common>", "#include <common>\nattribute float glow; varying float vGlow; uniform float uTime;")
      .replace("#include <begin_vertex>", `#include <begin_vertex>
        vGlow = glow;
        #if defined(USE_INSTANCING) && defined(SWAY)
          float lift = max(0., position.y); float gust = uTime * 1.3 + instanceMatrix[3].x * .9 + instanceMatrix[3].z * .7;
          transformed.x += (sin(gust) + .4 * sin(gust * 2.7)) * lift * lift * SWAY;
          transformed.z += cos(gust * .8) * lift * lift * SWAY;
        #endif`);
    s.fragmentShader = s.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying float vGlow; uniform vec3 uRim;")
      .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
        totalEmissiveRadiance += vColor.rgb * vGlow;
        totalEmissiveRadiance += uRim * pow(1. - abs(dot(normal, normalize(vViewPosition))), 2.5);`);
  };
  if (extra.sway) m.defines = { ...m.defines, SWAY: extra.sway.toFixed(3) };
  return m;
}

// ── Painted sheets ──────────────────────────────────────────────
type G = CanvasRenderingContext2D;
const canvas = (w: number, h = w) => { const c = document.createElement("canvas"); c.width = w; c.height = h; return c.getContext("2d")!; };

/** Cells of the building sheet. Walls are painted in pale greys so each building's own colour shows through. */
export const CELL = {
  plain: 0, brick: 1, stone: 2, metal: 3, wood: 4, shingle: 5, seam: 6, dome: 7,
  plaster: [8, 9, 10, 11], glass: [12, 13, 14, 15], arch: [16, 17, 18, 19],
  doorWood: 20, doorGlass: 21, doorVault: 22, shop: 23,
  solar: 24, vent: 25, rune: 26, shelf: 27, column: 28, awning: 29, cobble: 30, hazard: 31,
  timber: [32, 33, 34, 35], screen: [36, 37, 38, 39], leaf: 40, shutter: 41,
} as const;

function grain(g: G, s: number, n: number, rand: () => number, dark = 0.1) {
  for (let i = 0; i < n; i++) {
    g.fillStyle = rand() < 0.5 ? `rgba(0,0,0,${rand() * dark})` : `rgba(255,255,255,${rand() * dark})`;
    const r = 1 + rand() * s * 0.06;
    g.fillRect(rand() * s, rand() * s, r, r * (0.4 + rand()));
  }
}

export interface Sheet { map: THREE.Texture; emissiveMap: THREE.Texture; specularMap: THREE.Texture }
function sheet(size: number, grid: number, paint: (cell: number, g: G, e: G, s: G, unit: number, rand: () => number) => void): Sheet {
  const [g, e, s] = [canvas(size), canvas(size), canvas(size)], unit = size / grid;
  e.fillStyle = s.fillStyle = "#000"; e.fillRect(0, 0, size, size); s.fillRect(0, 0, size, size);
  for (let cell = 0; cell < grid * grid; cell++) {
    for (const c of [g, e, s]) {
      c.save(); c.translate((cell % grid) * unit, Math.floor(cell / grid) * unit);
      c.beginPath(); c.rect(0, 0, unit, unit); c.clip();
    }
    paint(cell, g, e, s, unit, seeded(cell * 977 + 5));
    for (const c of [g, e, s]) c.restore();
  }
  const texture = (c: G, color: boolean) => {
    const t = new THREE.CanvasTexture(c.canvas);
    if (color) t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
    t.userData.shared = true;
    return t;
  };
  return { map: texture(g, true), emissiveMap: texture(e, true), specularMap: texture(s, false) };
}

const WARM = ["#ffcf7a", "#ffbe5c", "#ffe0a3"], COOL = ["#8fe3ff", "#b9a4ff", "#ffd28a"];
/** One pane with its frame, sill and, when someone is home, its light. */
function pane(g: G, e: G, s: G, x: number, y: number, w: number, h: number, lit: string | null, arch: boolean, bars: number, rand: () => number) {
  const shape = (c: G, grow: number) => {
    c.beginPath();
    if (arch) { c.moveTo(x - grow, y + h + grow); c.lineTo(x - grow, y + w / 2); c.arc(x + w / 2, y + w / 2, w / 2 + grow, Math.PI, 0); c.lineTo(x + w + grow, y + h + grow); c.closePath(); } else c.rect(x - grow, y - grow, w + grow * 2, h + grow * 2);
  };
  g.fillStyle = "rgba(0,0,0,.35)"; shape(g, 6); g.fill();
  g.fillStyle = "#f4f1ea"; shape(g, 4); g.fill();
  const glass = g.createLinearGradient(0, y, 0, y + h);
  glass.addColorStop(0, lit ? "#7a5a2c" : "#1d2b45"); glass.addColorStop(1, lit ? "#4c361a" : "#0c1424");
  g.fillStyle = glass; shape(g, 0); g.fill();
  s.fillStyle = lit ? "#3a3a3a" : "#c8c8c8"; shape(s, 0); s.fill();
  if (lit) {
    e.save(); shape(e, 0); e.clip();
    const warm = e.createLinearGradient(0, y, 0, y + h);
    warm.addColorStop(0, lit); warm.addColorStop(1, new THREE.Color(lit).multiplyScalar(0.55).getStyle());
    e.fillStyle = warm; e.fillRect(x, y, w, h);
    // curtains, a shelf or a plant behind the glass
    e.fillStyle = "rgba(60,20,10,.55)";
    const kind = rand();
    if (kind < 0.4) { e.fillRect(x, y, w * 0.2, h); e.fillRect(x + w * 0.8, y, w * 0.2, h); }
    else if (kind < 0.7) { e.fillRect(x, y + h * 0.62, w, 3); for (let i = 0; i < 4; i++) e.fillRect(x + w * (0.1 + i * 0.22), y + h * (0.4 + rand() * 0.1), w * 0.12, h * 0.2); }
    else { e.beginPath(); e.arc(x + w * 0.5, y + h * 0.8, w * 0.28, 0, 7); e.fill(); }
    e.restore();
  } else {
    g.fillStyle = "rgba(190,220,255,.16)"; g.beginPath(); g.moveTo(x + w * 0.15, y + h); g.lineTo(x + w * 0.6, y); g.lineTo(x + w * 0.85, y); g.lineTo(x + w * 0.4, y + h); g.fill();
  }
  for (const c of [g, e]) {
    c.fillStyle = c === g ? "#efeae0" : "#000";
    for (let i = 1; i <= bars; i++) c.fillRect(x + (w * i) / (bars + 1) - 1.5, y, 3, h);
    c.fillRect(x, y + h * 0.45, w, 3);
  }
  g.fillStyle = "#ffffff"; g.fillRect(x - 7, y + h + 3, w + 14, 5);
  g.fillStyle = "rgba(0,0,0,.3)"; g.fillRect(x - 7, y + h + 8, w + 14, 5);
}
function bricks(g: G, u: number, rows: number, cols: number, rand: () => number, gap: string, lo = 200, span = 50) {
  g.fillStyle = gap; g.fillRect(0, 0, u, u);
  const h = u / rows, w = u / cols;
  for (let r = 0; r < rows; r++) for (let c = -1; c <= cols; c++) {
    const v = lo + Math.floor(rand() * span);
    g.fillStyle = `rgb(${v},${v - 4},${v - 10})`;
    g.fillRect(c * w + (r % 2 ? w / 2 : 0) + 1.5, r * h + 1.5, w - 3, h - 3);
    g.fillStyle = "rgba(255,255,255,.25)"; g.fillRect(c * w + (r % 2 ? w / 2 : 0) + 1.5, r * h + 1.5, w - 3, 2);
  }
}
const plaster = (g: G, u: number, rand: () => number) => { g.fillStyle = "#e4e0d8"; g.fillRect(0, 0, u, u); grain(g, u, 260, rand, 0.07); };

let wallSheet: Sheet | null = null;
/** The sheet for everything built: walls, windows, doors and roofs. */
export function buildingSheet(): Sheet {
  return (wallSheet ??= sheet(1024, 8, (cell, g, e, s, u, rand) => {
    const C = CELL, has = (list: readonly number[]) => list.indexOf(cell);
    plaster(g, u, rand);
    if (cell === C.brick) bricks(g, u, 10, 5, rand, "#8d8880");
    else if (cell === C.stone) { bricks(g, u, 5, 3, rand, "#77736c", 170, 70); grain(g, u, 200, rand, 0.12); }
    else if (cell === C.metal) {
      g.fillStyle = "#c9ced8"; g.fillRect(0, 0, u, u);
      for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) {
        const v = 196 + rand() * 40; g.fillStyle = `rgb(${v},${v + 3},${v + 8})`; g.fillRect(i * u / 2 + 2, j * u / 2 + 2, u / 2 - 4, u / 2 - 4);
        g.fillStyle = "#8a909c"; for (const [a, b] of [[7, 7], [u / 2 - 9, 7], [7, u / 2 - 9], [u / 2 - 9, u / 2 - 9]]) g.fillRect(i * u / 2 + a, j * u / 2 + b, 3, 3);
      }
      s.fillStyle = "#2c2c2c"; s.fillRect(0, 0, u, u);
    } else if (cell === C.wood) {
      for (let i = 0; i < 6; i++) { const v = 150 + rand() * 60; g.fillStyle = `rgb(${v},${v * 0.82},${v * 0.64})`; g.fillRect(0, i * u / 6 + 1, u, u / 6 - 2); g.fillStyle = "rgba(60,30,10,.25)"; for (let k = 0; k < 5; k++) g.fillRect(rand() * u, i * u / 6 + 4 + rand() * 12, 20 + rand() * 50, 1.5); }
    } else if (cell === C.shingle) {
      g.fillStyle = "#6f6a66"; g.fillRect(0, 0, u, u);
      for (let r = 0; r < 7; r++) for (let c = -1; c < 8; c++) {
        const v = 165 + rand() * 85, x = c * u / 7 + (r % 2 ? u / 14 : 0), y = (r * u) / 7;
        g.fillStyle = `rgb(${v},${v},${v})`; g.beginPath(); g.moveTo(x + 1, y); g.lineTo(x + u / 7 - 1, y); g.lineTo(x + u / 7 - 1, y + u / 10); g.quadraticCurveTo(x + u / 14, y + u / 5.4, x + 1, y + u / 10); g.fill();
        g.fillStyle = "rgba(0,0,0,.28)"; g.fillRect(x, y, u / 7, 3);
      }
    } else if (cell === C.seam) { g.fillStyle = "#cfd4dc"; g.fillRect(0, 0, u, u); for (let i = 0; i < 6; i++) { g.fillStyle = "#98a0ae"; g.fillRect(i * u / 6, 0, 3, u); g.fillStyle = "#f5f7fb"; g.fillRect(i * u / 6 + 3, 0, 3, u); } s.fillStyle = "#3c3c3c"; s.fillRect(0, 0, u, u); }
    else if (cell === C.dome) {
      for (let i = 0; i < 8; i++) { const lg = g.createLinearGradient(i * u / 8, 0, (i + 1) * u / 8, 0); lg.addColorStop(0, "#a9a9a9"); lg.addColorStop(0.15, "#ffffff"); lg.addColorStop(1, "#cfcfcf"); g.fillStyle = lg; g.fillRect(i * u / 8, 0, u / 8, u); }
      g.fillStyle = "rgba(0,0,0,.16)"; for (let i = 1; i < 6; i++) g.fillRect(0, (i * u) / 6, u, 2); s.fillStyle = "#4a4a4a"; s.fillRect(0, 0, u, u);
    } else if (has(C.plaster) >= 0) {
      const v = has(C.plaster); g.fillStyle = "rgba(0,0,0,.12)"; g.fillRect(0, u - 7, u, 7); g.fillStyle = "#fff"; g.fillRect(0, u - 12, u, 5);
      pane(g, e, s, u * 0.16, u * 0.2, u * 0.26, u * 0.48, v === 0 || v === 1 ? WARM[v] : null, false, 1, rand);
      pane(g, e, s, u * 0.58, u * 0.2, u * 0.26, u * 0.48, v === 0 || v === 2 ? WARM[2] : null, false, 1, rand);
      if (v === 3) { g.fillStyle = "#7d8fa3"; for (const x of [0.06, 0.43, 0.48, 0.85]) g.fillRect(u * x, u * 0.19, u * 0.08, u * 0.5); }
    } else if (has(C.glass) >= 0) {
      const v = has(C.glass); g.fillStyle = "#9aa4b5"; g.fillRect(0, 0, u, u);
      for (let i = 0; i < 4; i++) {
        const on = rand() < [0.75, 0.5, 0.3, 0.1][v], x = i * u / 4 + 3, w = u / 4 - 6, y = 12, h = u - 30;
        const lg = g.createLinearGradient(0, y, 0, y + h); lg.addColorStop(0, "#31507d"); lg.addColorStop(1, "#101b33"); g.fillStyle = lg; g.fillRect(x, y, w, h);
        s.fillStyle = "#dcdcdc"; s.fillRect(x, y, w, h);
        if (on) { const c = COOL[Math.floor(rand() * 3)], eg = e.createLinearGradient(0, y, 0, y + h); eg.addColorStop(0, c); eg.addColorStop(1, new THREE.Color(c).multiplyScalar(0.35).getStyle()); e.fillStyle = eg; e.fillRect(x, y, w, h); e.fillStyle = "rgba(0,0,0,.5)"; e.fillRect(x + w * 0.2, y + h * 0.55, w * (0.3 + rand() * 0.3), h * 0.45); }
      }
      g.fillStyle = "#dfe5ee"; g.fillRect(0, u - 15, u, 9); g.fillStyle = "rgba(0,0,0,.35)"; g.fillRect(0, u - 6, u, 6);
    } else if (has(C.arch) >= 0) {
      const v = has(C.arch); bricks(g, u, 6, 3, rand, "#8b877f", 190, 50);
      pane(g, e, s, u * 0.3, u * 0.14, u * 0.4, u * 0.66, v === 3 ? null : WARM[v], true, 1, rand);
      g.fillStyle = "#fbf8f0"; g.beginPath(); g.moveTo(u * 0.44, u * 0.03); g.lineTo(u * 0.56, u * 0.03); g.lineTo(u * 0.53, u * 0.13); g.lineTo(u * 0.47, u * 0.13); g.fill();
    } else if (cell === C.doorWood || cell === C.doorGlass) {
      bricks(g, u, 6, 3, rand, "#8b877f", 190, 50);
      g.fillStyle = "#f4efe4"; g.beginPath(); g.moveTo(u * 0.2, u); g.lineTo(u * 0.2, u * 0.4); g.arc(u / 2, u * 0.4, u * 0.3, Math.PI, 0); g.lineTo(u * 0.8, u); g.fill();
      for (const c of [g, e]) { c.beginPath(); c.moveTo(u * 0.27, u); c.lineTo(u * 0.27, u * 0.4); c.arc(u / 2, u * 0.4, u * 0.23, Math.PI, 0); c.lineTo(u * 0.73, u); c.closePath(); }
      if (cell === C.doorWood) {
        g.fillStyle = "#5b3a22"; g.fill(); g.fillStyle = "#452a17"; for (let i = 0; i < 4; i++) g.fillRect(u * (0.33 + i * 0.1), u * 0.2, 2, u * 0.8);
        g.fillStyle = "#e8c46a"; g.fillRect(u * 0.62, u * 0.66, 6, 6);
        e.fillStyle = "#ffc766"; e.beginPath(); e.arc(u / 2, u * 0.4, u * 0.17, Math.PI, 0); e.fill();
      } else { e.fillStyle = "#9fe7ff"; e.fill(); e.fillStyle = "#031018"; e.fillRect(u * 0.49, 0, 3, u); e.fillRect(0, u * 0.42, u, 4); }
    } else if (cell === C.doorVault) {
      bricks(g, u, 5, 3, rand, "#77736c", 170, 60);
      g.fillStyle = "#3b4354"; g.beginPath(); g.arc(u / 2, u * 0.54, u * 0.4, 0, 7); g.fill(); g.fillStyle = "#aab4c6"; g.beginPath(); g.arc(u / 2, u * 0.54, u * 0.32, 0, 7); g.fill();
      g.strokeStyle = "#4b5568"; g.lineWidth = 5; for (let i = 0; i < 4; i++) { const a = (i * Math.PI) / 4; g.beginPath(); g.moveTo(u / 2 - Math.cos(a) * u * 0.2, u * 0.54 - Math.sin(a) * u * 0.2); g.lineTo(u / 2 + Math.cos(a) * u * 0.2, u * 0.54 + Math.sin(a) * u * 0.2); g.stroke(); }
      e.strokeStyle = "#ffd98a"; e.lineWidth = 4; e.beginPath(); e.arc(u / 2, u * 0.54, u * 0.36, 0, 7); e.stroke(); s.fillStyle = "#777"; s.beginPath(); s.arc(u / 2, u * 0.54, u * 0.32, 0, 7); s.fill();
    } else if (cell === C.shop) {
      g.fillStyle = "#3a4150"; g.fillRect(0, 0, u, u); g.fillStyle = "#e6e9ef"; g.fillRect(0, u * 0.86, u, u * 0.14);
      const lg = e.createLinearGradient(0, u * 0.15, 0, u * 0.86); lg.addColorStop(0, "#ffe2ab"); lg.addColorStop(1, "#a8702e"); e.fillStyle = lg; e.fillRect(6, u * 0.16, u - 12, u * 0.68);
      e.fillStyle = "#1a0f06"; e.fillRect(u * 0.36, u * 0.16, 4, u * 0.7); e.fillRect(u * 0.66, u * 0.16, 4, u * 0.7); for (let i = 0; i < 9; i++) e.fillRect(12 + rand() * (u - 36), u * (0.5 + rand() * 0.25), 8 + rand() * 8, 16);
    } else if (cell === C.solar) { g.fillStyle = "#0e2350"; g.fillRect(0, 0, u, u); g.fillStyle = "#3a62b5"; for (let i = 0; i <= 6; i++) { g.fillRect((i * u) / 6 - 1, 0, 2, u); g.fillRect(0, (i * u) / 6 - 1, u, 2); } s.fillStyle = "#fff"; s.fillRect(0, 0, u, u); }
    else if (cell === C.vent) { g.fillStyle = "#b7bfcc"; g.fillRect(0, 0, u, u); g.fillStyle = "#1b2130"; g.beginPath(); g.arc(u / 2, u / 2, u * 0.4, 0, 7); g.fill(); g.strokeStyle = "#8c96a8"; g.lineWidth = 7; for (let i = 0; i < 5; i++) { const a = (i * Math.PI * 2) / 5; g.beginPath(); g.moveTo(u / 2, u / 2); g.quadraticCurveTo(u / 2 + Math.cos(a) * u * 0.2, u / 2 + Math.sin(a) * u * 0.34, u / 2 + Math.cos(a + 0.7) * u * 0.38, u / 2 + Math.sin(a + 0.7) * u * 0.38); g.stroke(); } }
    else if (cell === C.rune) {
      g.fillStyle = "#8f93a3"; g.fillRect(0, 0, u, u); grain(g, u, 300, rand, 0.18); e.strokeStyle = "#a9f3ff"; e.lineWidth = 4; e.lineCap = "round";
      for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) { e.beginPath(); for (let k = 0; k < 4; k++) e.lineTo((i + 0.25 + rand() * 0.5) * u / 3, (j + 0.2 + rand() * 0.6) * u / 3); e.stroke(); }
    } else if (cell === C.shelf) { g.fillStyle = "#2b2436"; g.fillRect(0, 0, u, u); for (let r = 0; r < 4; r++) for (let x = 4; x < u - 8;) { const w = 5 + rand() * 8, h = u / 4 - 9 - rand() * 8; g.fillStyle = `hsl(${rand() * 360},35%,${55 + rand() * 25}%)`; g.fillRect(x, (r + 1) * u / 4 - 4 - h, w, h); if (rand() < 0.25) { e.fillStyle = "#8fd8ff"; e.fillRect(x + 1, (r + 1) * u / 4 - h, w - 2, 3); } x += w + 1; } }
    else if (cell === C.column) { for (let i = 0; i < 10; i++) { const lg = g.createLinearGradient(i * u / 10, 0, (i + 1) * u / 10, 0); lg.addColorStop(0, "#b9b5ad"); lg.addColorStop(0.5, "#ffffff"); lg.addColorStop(1, "#b9b5ad"); g.fillStyle = lg; g.fillRect(i * u / 10, 0, u / 10 + 1, u); } }
    else if (cell === C.awning) for (let i = 0; i < 6; i++) { g.fillStyle = i % 2 ? "#ffffff" : "#8f8f8f"; g.fillRect((i * u) / 6, 0, u / 6, u); }
    else if (cell === C.cobble) { g.fillStyle = "#77726b"; g.fillRect(0, 0, u, u); for (let i = -1; i < 13; i++) for (let j = 0; j < 13; j++) { const v = 165 + rand() * 80, k = u / 13; g.fillStyle = `rgb(${v},${v},${v})`; g.beginPath(); if (g.roundRect) g.roundRect((i + (j % 2) * 0.5) * k + 0.8, j * k + 0.8, k - 1.6, k - 1.6, 2.5); else g.rect((i + (j % 2) * 0.5) * k + 0.8, j * k + 0.8, k - 1.6, k - 1.6); g.fill(); } }
    else if (cell === C.hazard) { g.fillStyle = "#ffd23e"; g.fillRect(0, 0, u, u); g.fillStyle = "#1c1c22"; for (let i = -2; i < 6; i++) { g.beginPath(); g.moveTo(i * u / 3, u); g.lineTo((i + 0.5) * u / 3, u); g.lineTo((i + 1.5) * u / 3 + u / 3, 0); g.lineTo((i + 1) * u / 3 + u / 3, 0); g.fill(); } }
    else if (has(C.timber) >= 0) {
      const v = has(C.timber); pane(g, e, s, u * 0.33, u * 0.22, u * 0.34, u * 0.46, v === 3 ? null : WARM[v], false, 1, rand);
      g.strokeStyle = "#4a2f1e"; g.lineWidth = 9; g.strokeRect(3, 3, u - 6, u - 6); g.lineWidth = 7;
      g.beginPath(); if (v % 2) { g.moveTo(4, u - 4); g.lineTo(u * 0.27, 4); g.moveTo(u - 4, u - 4); g.lineTo(u * 0.73, 4); } else { g.moveTo(u * 0.22, 0); g.lineTo(u * 0.22, u); g.moveTo(u * 0.78, 0); g.lineTo(u * 0.78, u); } g.stroke();
      if (v !== 1) { g.fillStyle = "#6b4226"; g.fillRect(u * 0.28, u * 0.74, u * 0.44, 10); for (let i = 0; i < 9; i++) { g.fillStyle = ["#ff7aa8", "#ffe066", "#7ee08a", "#5fbf6b"][i % 4]; g.beginPath(); g.arc(u * (0.3 + i * 0.05), u * 0.73 - rand() * 6, 5, 0, 7); g.fill(); } }
    } else if (has(C.screen) >= 0) {
      // holographic signs: bars, a wave, an eye, a star
      g.fillStyle = "#05070f"; g.fillRect(0, 0, u, u); const v = has(C.screen), hue = ["#ff5fa8", "#46e6ff", "#c58bff", "#ffc84a"][v];
      e.strokeStyle = e.fillStyle = hue; e.lineWidth = 5; e.strokeRect(6, 6, u - 12, u - 12);
      if (v === 0) for (let i = 0; i < 7; i++) { const h = u * (0.2 + rand() * 0.5); e.fillRect(18 + i * 13.5, u - 18 - h, 9, h); }
      if (v === 1) { e.beginPath(); for (let x = 14; x < u - 14; x++) e.lineTo(x, u / 2 + Math.sin(x / 7) * 26 * Math.sin((x / u) * Math.PI)); e.stroke(); }
      if (v === 2) { e.beginPath(); e.ellipse(u / 2, u / 2, u * 0.34, u * 0.2, 0, 0, 7); e.stroke(); e.beginPath(); e.arc(u / 2, u / 2, u * 0.11, 0, 7); e.fill(); }
      if (v === 3) { e.beginPath(); for (let i = 0; i < 10; i++) { const a = (i * Math.PI) / 5 - Math.PI / 2, r = u * (i % 2 ? 0.14 : 0.34); e.lineTo(u / 2 + Math.cos(a) * r, u / 2 + Math.sin(a) * r); } e.fill(); }
      e.fillStyle = "rgba(0,0,0,.25)"; for (let y = 0; y < u; y += 4) e.fillRect(0, y, u, 1.5);
    } else if (cell === C.leaf) { g.fillStyle = "#b4b4b4"; g.fillRect(0, 0, u, u); for (let i = 0; i < 260; i++) { const v = 165 + rand() * 90; g.fillStyle = `rgb(${v},${v},${v})`; g.beginPath(); g.ellipse(rand() * u, rand() * u, 7, 3.5, rand() * 7, 0, 7); g.fill(); } }
    else if (cell === C.shutter) { g.fillStyle = "#aeb6c4"; g.fillRect(0, 0, u, u); for (let i = 0; i < 12; i++) { g.fillStyle = "#6e7789"; g.fillRect(0, (i * u) / 12, u, 3); } }
  }));
}

/** Cells of the ground sheet. */
export const GROUND = { road: 0, zebra: 1, cross: 2, pave: 3, plaza: 4, grass: 5, wild: 6, rock: 7, dirt: 8, path: 9 } as const;
let groundSheetMade: Sheet | null = null;
export function groundSheet(): Sheet {
  return (groundSheetMade ??= sheet(1024, 4, (cell, g, e, s, u, rand) => {
    const asphalt = () => {
      g.fillStyle = "#a4a8b4"; g.fillRect(0, 0, u, u); grain(g, u, 1600, rand, 0.14);
      g.strokeStyle = "rgba(20,22,34,.45)"; g.lineWidth = 1.5; for (let i = 0; i < 2; i++) { g.beginPath(); let x = rand() * u, y = rand() * u; g.moveTo(x, y); for (let k = 0; k < 6; k++) g.lineTo((x += (rand() - 0.5) * 50), (y += (rand() - 0.5) * 50)); g.stroke(); }
      // puddles hold the sky
      for (let i = 0; i < 2; i++) { const x = u * (0.2 + rand() * 0.6), y = u * (0.2 + rand() * 0.6), r = 14 + rand() * 24; const pg = s.createRadialGradient(x, y, 0, x, y, r); pg.addColorStop(0, "#8a8a8a"); pg.addColorStop(0.7, "#5a5a5a"); pg.addColorStop(1, "#000"); s.fillStyle = pg; s.fillRect(x - r, y - r, r * 2, r * 2); g.fillStyle = "rgba(10,14,30,.3)"; g.beginPath(); g.ellipse(x, y, r * 0.9, r * 0.8, 0, 0, 7); g.fill(); }
    };
    const strip = (y: number) => { g.fillStyle = "#d5dae6"; g.fillRect(0, y - 3, u, 6); e.fillStyle = "#1b8fb0"; e.fillRect(0, y - 2, u, 4); };
    if (cell === GROUND.road) { asphalt(); strip(14); strip(u - 14); g.fillStyle = "#f6e7b0"; e.fillStyle = "#6b5620"; for (const x of [0.12, 0.62]) { g.fillRect(u * x, u / 2 - 4, u * 0.26, 8); e.fillRect(u * x, u / 2 - 4, u * 0.26, 8); } }
    else if (cell === GROUND.zebra) { asphalt(); strip(14); strip(u - 14); g.fillStyle = "#eef1f7"; for (let i = 0; i < 6; i++) g.fillRect(u * 0.08, u * (0.13 + i * 0.13), u * 0.34, u * 0.07); g.fillStyle = "#f6e7b0"; g.fillRect(u * 0.62, u / 2 - 4, u * 0.3, 8); }
    else if (cell === GROUND.cross) {
      asphalt(); g.strokeStyle = "#cfd6e4"; g.lineWidth = 5; g.beginPath(); g.arc(u / 2, u / 2, u * 0.33, 0, 7); g.stroke(); e.strokeStyle = "#1d86a8"; e.lineWidth = 4; e.beginPath(); e.arc(u / 2, u / 2, u * 0.33, 0, 7); e.stroke();
      e.lineWidth = 3; for (let i = 0; i < 8; i++) { const a = (i * Math.PI) / 4; e.beginPath(); e.moveTo(u / 2 + Math.cos(a) * u * 0.14, u / 2 + Math.sin(a) * u * 0.14); e.lineTo(u / 2 + Math.cos(a) * u * (i % 2 ? 0.22 : 0.28), u / 2 + Math.sin(a) * u * (i % 2 ? 0.22 : 0.28)); e.stroke(); }
    } else if (cell === GROUND.pave || cell === GROUND.plaza) {
      const n = cell === GROUND.pave ? 4 : 3; g.fillStyle = "#6f737f"; g.fillRect(0, 0, u, u);
      for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { const v = 176 + rand() * 50, w = u / n; g.fillStyle = `rgb(${v},${v + 2},${v + 8})`; g.fillRect(i * w + 2, j * w + 2, w - 4, w - 4); g.fillStyle = "rgba(255,255,255,.22)"; g.fillRect(i * w + 2, j * w + 2, w - 4, 3); if (cell === GROUND.plaza && (i + j) % 2) { g.fillStyle = "rgba(40,50,90,.22)"; g.beginPath(); g.moveTo((i + 0.5) * w, j * w + 8); g.lineTo((i + 1) * w - 8, (j + 0.5) * w); g.lineTo((i + 0.5) * w, (j + 1) * w - 8); g.lineTo(i * w + 8, (j + 0.5) * w); g.fill(); } }
      grain(g, u, 700, rand, 0.1);
    } else if (cell === GROUND.grass || cell === GROUND.wild || cell === GROUND.dirt) {
      const wild = cell === GROUND.wild; g.fillStyle = wild ? "#82879a" : cell === GROUND.dirt ? "#a79c8c" : "#9db88a"; g.fillRect(0, 0, u, u);
      for (let i = 0; i < 60; i++) { const x = rand() * u, y = rand() * u, r = 10 + rand() * 34; const pg = g.createRadialGradient(x, y, 0, x, y, r); const d = rand() < 0.5; pg.addColorStop(0, d ? "rgba(20,40,30,.28)" : "rgba(235,255,190,.24)"); pg.addColorStop(1, "rgba(0,0,0,0)"); g.fillStyle = pg; g.fillRect(x - r, y - r, r * 2, r * 2); }
      if (!wild) for (let i = 0; i < 1500; i++) { const v = rand(); g.strokeStyle = v < 0.5 ? "rgba(30,60,30,.35)" : "rgba(225,255,170,.35)"; g.lineWidth = 1.4; const x = rand() * u, y = rand() * u; g.beginPath(); g.moveTo(x, y); g.lineTo(x + (rand() - 0.5) * 5, y - 4 - rand() * 6); g.stroke(); }
      else { grain(g, u, 900, rand, 0.2); e.strokeStyle = "#123a52"; e.lineWidth = 2; e.strokeRect(0, 0, u, u); e.beginPath(); e.moveTo(u / 2, 0); e.lineTo(u / 2, u); e.moveTo(0, u / 2); e.lineTo(u, u / 2); e.stroke(); }
    } else if (cell === GROUND.rock) { g.fillStyle = "#7d7788"; g.fillRect(0, 0, u, u); for (let i = 0; i < 70; i++) { const v = 80 + rand() * 110; g.fillStyle = `rgba(${v},${v * 0.95},${v * 1.08},.7)`; const x = rand() * u, y = rand() * u; g.beginPath(); for (let k = 0; k < 5; k++) g.lineTo(x + (rand() - 0.5) * 70, y + (rand() - 0.5) * 34); g.fill(); } }
    else if (cell === GROUND.path) { g.fillStyle = "#8d8574"; g.fillRect(0, 0, u, u); for (let i = 0; i < 90; i++) { const v = 165 + rand() * 70; g.fillStyle = `rgb(${v},${v * 0.97},${v * 0.9})`; g.beginPath(); g.ellipse(rand() * u, rand() * u, 10 + rand() * 12, 8 + rand() * 8, rand() * 3, 0, 7); g.fill(); } }
  }));
}

/** A soft round light or shadow lying on the ground; all of them share one draw call. */
let spotMade: THREE.CanvasTexture | null = null;
export function spotMap() {
  if (!spotMade) {
    const g = canvas(128), fade = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    for (const [at, a] of [[0, 1], [0.25, 0.62], [0.5, 0.27], [0.75, 0.07], [1, 0]]) fade.addColorStop(at, `rgba(255,255,255,${a})`);
    g.fillStyle = fade; g.fillRect(0, 0, 128, 128);
    spotMade = new THREE.CanvasTexture(g.canvas);
    spotMade.userData.shared = true;
  }
  return spotMade;
}
export class Spots {
  private b = new Batch(1);
  constructor(private power = 1) {}
  add(color: THREE.ColorRepresentation, strength: number, x: number, y: number, z: number, w: number, d = w, turn = 0) {
    this.b.add(new THREE.PlaneGeometry(w, d), new THREE.Color(color).multiplyScalar(strength * this.power), { x, y, z, rx: -Math.PI / 2, rz: turn, ao: false });
  }
  mesh(dark = false) {
    const m = new THREE.Mesh(this.b.geometry(), new THREE.MeshBasicMaterial({
      map: spotMap(), vertexColors: true, transparent: true, depthWrite: false, fog: false, toneMapped: false,
      ...(dark ? { blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.ZeroFactor, blendDst: THREE.OneMinusSrcColorFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor } : { blending: THREE.AdditiveBlending }),
    }));
    // The map's brightness has to carry the fade, since neither blend reads alpha alone.
    (m.material as THREE.MeshBasicMaterial).onBeforeCompile = (s) => { s.fragmentShader = s.fragmentShader.replace("#include <opaque_fragment>", "outgoingLight *= diffuseColor.a;\n#include <opaque_fragment>\n gl_FragColor.a = 1.;"); };
    m.renderOrder = dark ? -2 : -1;
    return m;
  }
}

/** A glow that always faces the camera. */
export function halo(color: THREE.ColorRepresentation, size: number, opacity = 0.6) {
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: spotMap(), color, transparent: true, opacity, depthWrite: false, blending: THREE.AdditiveBlending, fog: false }));
  s.scale.setScalar(size);
  return s;
}

/** Frees a group's own shapes and materials; the shared painted sheets stay for the next rebuild. */
export function clear(group: THREE.Object3D) {
  group.traverse((o: any) => {
    o.geometry?.dispose?.();
    o.skeleton?.dispose?.();
    if (o.isInstancedMesh) o.dispose();
    for (const m of [o.material].flat()) { if (m?.map && !m.map.userData?.shared) m.map.dispose(); m?.dispose?.(); }
  });
  group.clear();
}
