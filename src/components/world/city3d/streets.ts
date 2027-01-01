// The ground of the city: roads, pavements, parks and the wild land still under fog, with everything that grows or stands on it.
import * as THREE from "three";
import { Batch, CELL, GROUND, Spots, buildingSheet, groundSheet, seeded, surface, tint, type Sheet } from "./kit";
import { crown, palm } from "./buildings";

export interface Land { extent: number; era: number; open: Set<string>; edge: Set<string>; used: Set<string>; low: boolean; env: THREE.Texture | null }
/** Stone and grass of each age, from the first dawn to the sovereign violet. */
const AGES = [
  { road: "#7d84b8", pave: "#a9b3c9", grass: "#5fae72", neon: "#22d3ee" },
  { road: "#a08a7c", pave: "#c4ae98", grass: "#94a558", neon: "#ff9d4d" },
  { road: "#7f8bb0", pave: "#b3bdd4", grass: "#58a878", neon: "#22d3ee" },
  { road: "#7fa3c4", pave: "#bcd6e6", grass: "#4fb892", neon: "#5ff0ff" },
  { road: "#9a82c8", pave: "#c9b8ea", grass: "#6fa9a0", neon: "#c58bff" },
];
export const PLOT = 0.07; // how far a pavement stands above its road

export const solidMaterial = (s: Sheet, env: THREE.Texture | null, more: THREE.MeshLambertMaterialParameters = {}) =>
  surface({ map: s.map, emissiveMap: s.emissiveMap, emissive: "#ffffff", emissiveIntensity: 1.25, ...(env ? { envMap: env, specularMap: s.specularMap, reflectivity: 0.42, combine: THREE.AddOperation } : {}), ...more });

function scatter(group: THREE.Group, geo: THREE.BufferGeometry, material: THREE.Material, list: { x: number; y: number; z: number; s: number; turn: number; color?: THREE.Color }[], shadow: boolean) {
  if (!list.length) { geo.dispose(); material.dispose(); return; }
  const mesh = new THREE.InstancedMesh(geo, material, list.length), d = new THREE.Object3D();
  list.forEach((p, i) => { d.position.set(p.x, p.y, p.z); d.rotation.set(0, p.turn, 0); d.scale.setScalar(p.s); d.updateMatrix(); mesh.setMatrixAt(i, d.matrix); if (p.color) mesh.setColorAt(i, p.color); });
  mesh.castShadow = shadow; mesh.receiveShadow = true; mesh.computeBoundingSphere(); mesh.raycast = () => {};
  group.add(mesh);
}

/** Lays the land and returns it with the spots of light under its lamps. */
export function layLand(land: Land): { group: THREE.Group; lights: Spots; shade: Spots } {
  const { extent, open, edge, used, low } = land, age = AGES[land.era] ?? AGES[0], rand = seeded(41);
  const group = new THREE.Group(), lights = new Spots(0.34), shade = new Spots(), b = new Batch(4);
  const road = (i: number) => i % 4 === 0, blockOf = (i: number, j: number) => `${Math.floor(i / 4)},${Math.floor(j / 4)}`;
  const openAt = (i: number, j: number) => open.has(blockOf(i, j));
  const kind = (i: number, j: number): "road" | "plot" | "wild" | "deep" | null => {
    if (i < 0 || j < 0 || i >= extent || j >= extent) return null;
    if ((road(i) || road(j)) && (openAt(i, j) || openAt(i - 1, j) || openAt(i, j - 1) || openAt(i - 1, j - 1))) return "road";
    return openAt(i, j) ? "plot" : edge.has(blockOf(i, j)) ? "wild" : "deep";
  };
  const level = { road: 0, plot: PLOT, wild: -0.05, deep: -0.22 };
  const flat = (i: number, j: number, y: number, color: THREE.ColorRepresentation, cell: number, turn = 0) => b.quad([i, y, j + 1], [i + 1, y, j + 1], [i + 1, y, j], [i, y, j], color, { cell, turn, ao: false });
  const trees: Parameters<typeof scatter>[3] = [], pines: typeof trees = [], palms: typeof trees = [], tufts: typeof trees = [], bushes: typeof trees = [], lamps: typeof trees = [], rocks: typeof trees = [];

  for (let i = 0; i < extent; i++) for (let j = 0; j < extent; j++) {
    const k = kind(i, j)!, y = level[k], park = k === "plot" && !used.has(blockOf(i, j)), middle = i % 4 === 2 && j % 4 === 2;
    if (k === "road") {
      const a = road(i), c = road(j);
      if (a && c) flat(i, j, 0, age.road, GROUND.cross);
      else { const near = (a ? j : i) % 4; flat(i, j, 0, age.road, near === 2 ? GROUND.road : GROUND.zebra, a ? (near === 1 ? 3 : 1) : near === 1 ? 0 : 2); }
    } else if (k === "plot") flat(i, j, y, park ? (middle ? age.pave : age.grass) : age.pave, park ? (middle ? GROUND.path : GROUND.grass) : middle ? GROUND.plaza : GROUND.pave, (i + j) % 4);
    else flat(i, j, y, k === "wild" ? "#6f7ba8" : "#3a4270", GROUND.wild, (i * 3 + j) % 4);
    // kerbs, cliffs and the steps between levels
    for (const [dx, dz, p, q] of [[0, 1, [i, j + 1], [i + 1, j + 1]], [1, 0, [i + 1, j + 1], [i + 1, j]], [0, -1, [i + 1, j], [i, j]], [-1, 0, [i, j], [i, j + 1]]] as [number, number, [number, number], [number, number]][]) {
      const n = kind(i + dx, j + dz), low = n ? level[n] : -1.15;
      if (low >= y - 0.001) continue;
      b.wall(p, q, low, y, n ? tint(age.pave, "#1b2040", k === "plot" ? 0.2 : 0.6) : "#8c86a6", { cell: n ? GROUND.pave : GROUND.rock, ao: false });
      if (!n) { b.wall(p, q, y - 0.06, y - 0.025, k === "wild" || k === "deep" ? "#3b6fa8" : age.neon, { glow: 1.1, ao: false }); }
    }
    if (k === "plot" && road(i - 1) && road(j - 1)) {
      // the thin line of light round every plot is the city's signature
      const x = i, z = j, t = 0.035;
      for (const [ax, az, aw, ad] of [[x, z, 3, t], [x, z + 3 - t, 3, t], [x, z, t, 3], [x + 3 - t, z, t, 3]]) b.quad([ax, PLOT + 0.004, az + ad], [ax + aw, PLOT + 0.004, az + ad], [ax + aw, PLOT + 0.004, az], [ax, PLOT + 0.004, az], age.neon, { glow: 0.95, ao: false });
      for (const [lx, lz, turn] of [[x + 0.14, z + 0.14, (Math.PI * 5) / 4], [x + 2.86, z + 2.86, Math.PI / 4]]) {
        lamps.push({ x: lx, y: PLOT, z: lz, s: 1, turn });
        const ox = lx + Math.sin(turn) * 0.24, oz = lz + Math.cos(turn) * 0.24; lights.add("#ffc98a", 0.5, ox, 0.03, oz, 2.1); lights.add("#8fd9ff", 0.12, ox, 0.032, oz, 3.4);
      }
      if (park) {
        // a free plot is a little park until something is built there
        const n = 3 + Math.floor(rand() * 2);
        for (let t2 = 0; t2 < n; t2++) { const a = (t2 / n) * 6.28 + rand(), r = 0.85 + rand() * 0.35, at = { x: x + 1.5 + Math.cos(a) * r, y: PLOT, z: z + 1.5 + Math.sin(a) * r, s: 0.95 + rand() * 0.55, turn: rand() * 6 }; (t2 % 3 === 2 ? palms : rand() < 0.3 ? pines : trees).push({ ...at, color: t2 % 3 === 2 ? new THREE.Color("#ffffff") : tint(rand() < 0.22 ? "#ff9cc4" : "#5cb661", "#b7d96a", rand() * 0.45) }); shade.add("#ffffff", 0.5, at.x, PLOT + 0.012, at.z, 1.1 * at.s); }
        for (let t2 = 0; t2 < (low ? 26 : 60); t2++) { const tx = x + 0.15 + rand() * 2.7, tz = z + 0.15 + rand() * 2.7; if (Math.hypot(tx - x - 1.5, tz - z - 1.5) > 0.55) tufts.push({ x: tx, y: PLOT, z: tz, s: 0.6 + rand() * 0.7, turn: rand() * 6, color: tint("#62b562", ["#d5e86e", "#ffb3d9", "#9fd8ff"][Math.floor(rand() * 3)], rand() * 0.5) }); }
      } else {
        for (const [bx, bz] of [[0.14, 1.0], [0.14, 2.0], [1.0, 0.14], [2.0, 0.14], [2.86, 0.9], [0.9, 2.86]]) if (rand() < 0.62) bushes.push({ x: x + bx, y: PLOT, z: z + bz, s: 0.62 + rand() * 0.3, turn: rand() * 6, color: tint("#4f9f5f", "#a7cf5c", rand() * 0.6) });
        if (rand() < 0.75) { const tx = x + 2.84, tz = z + 0.16; trees.push({ x: tx, y: PLOT, z: tz, s: 0.8, turn: rand() * 6, color: tint(rand() < 0.3 ? "#ff9cc4" : "#5cb661", "#b7d96a", rand() * 0.4) }); }
      }
    }
    if (k === "wild" || k === "deep") for (let t = 0; t < 1; t++) {
      const at = { x: i + rand(), y, z: j + rand(), turn: rand() * 6 };
      if (rand() < 0.3) rocks.push({ ...at, s: 0.5 + rand() * 1.5, color: tint("#565f8c", "#7077a4", rand()) }); else if (rand() < 0.45) pines.push({ ...at, s: 0.6 + rand() * 0.5, color: tint("#34548a", "#4f7fa0", rand()) }); else if (!low) tufts.push({ ...at, s: 0.8, color: tint("#4a6aa0", "#6f8fd0", rand()) });
    }
  }
  const ground = new THREE.Mesh(b.geometry(), solidMaterial(groundSheet(), land.env));
  ground.userData.ground = true; ground.receiveShadow = true; group.add(ground);

  const sheet = buildingSheet(), leafy = (sway: number) => surface({ map: sheet.map }, { sway });
  const t = new Batch(); t.tube(0.06, 0.035, 0.62, 0, 0, 0, "#8a6248", {}, 6);
  for (const [dx, dy, dz, r, sd] of [[0, 0.95, 0, 0.33, 1], [0.2, 0.74, 0.1, 0.24, 2], [-0.2, 0.78, 0.08, 0.24, 3], [0.02, 0.72, -0.22, 0.24, 4]]) t.add(crown(r, sd, low ? 1 : 2), "#ffffff", { x: dx, y: dy, z: dz, cell: CELL.leaf });
  scatter(group, t.geometry(), leafy(0.022), trees, true);
  const pine = new Batch(); pine.tube(0.05, 0.04, 0.25, 0, 0, 0, "#8a6248", {}, 6);
  for (let i = 0; i < 4; i++) pine.add(new THREE.ConeGeometry(0.33 - i * 0.065, 0.36, 8), tint("#8f9f95", "#ffffff", i * 0.2), { y: 0.34 + i * 0.2, ry: i * 0.5, cell: CELL.leaf });
  scatter(group, pine.geometry(), leafy(0.012), pines, true);
  const p = new Batch(); palm(p, 0, 0, 0, 1.25, seeded(8)); scatter(group, p.geometry(), surface({ map: sheet.map, side: THREE.DoubleSide }, { sway: 0.02 }), palms, true);
  const bush = new Batch(); bush.add(crown(0.15, 2, 1), "#ffffff", { y: 0.1, cell: CELL.leaf }).add(crown(0.11, 5, 1), "#ffffff", { x: 0.12, y: 0.08, z: 0.05, cell: CELL.leaf });
  scatter(group, bush.geometry(), leafy(0.01), bushes, false);
  const rock = new Batch(), lump = new THREE.DodecahedronGeometry(0.18, 0); rock.add(lump, "#ffffff", { y: 0.05, sy: 0.7, sx: 1.2, cell: CELL.stone }); scatter(group, rock.geometry(), surface({ map: sheet.map }), rocks, false);
  const tuft = new Batch(); for (let i = 0; i < 5; i++) { const a = i * 1.3, x = Math.cos(a) * 0.05, z = Math.sin(a) * 0.05, h = 0.13 + (i % 3) * 0.04; tuft.quad([x - 0.014, 0, z], [x + 0.014, 0, z], [x * 1.9 + 0.002, h, z * 1.9], [x * 1.9 - 0.002, h, z * 1.9], i % 2 ? "#ffffff" : "#d0d8c0"); }
  scatter(group, tuft.geometry(), surface({ side: THREE.DoubleSide }, { sway: 0.9 }), tufts, false);

  const lamp = new Batch(); lamp.tube(0.06, 0.045, 0.09, 0, 0, 0, "#47527c", {}, 8).tube(0.022, 0.018, 0.92, 0, 0.05, 0, "#55628f", {}, 6);
  lamp.add(new THREE.TorusGeometry(0.12, 0.014, 5, 10, Math.PI), "#55628f", { y: 0.97, z: 0.12, ry: Math.PI / 2, ao: false }).add(new THREE.ConeGeometry(0.075, 0.06, 8), "#55628f", { y: 0.96, z: 0.24, ao: false }).ball(0.05, 0, 0.915, 0.24, "#ffe2ae", { glow: 2.4, ao: false }, 7);
  lamp.box(0.03, 0.2, 0.03, 0, 0.3, 0, age.neon, { glow: 1.1, ao: false });
  scatter(group, lamp.geometry(), surface(), lamps, true);
  return { group, lights, shade };
}
