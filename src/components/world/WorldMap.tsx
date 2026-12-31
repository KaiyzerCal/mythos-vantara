// The isometric city. Drawn on one canvas: drag to pan, pinch or scroll to zoom, tap a building or a resident.
import { useEffect, useRef } from "react";
import { type Building, type Npc } from "@/lib/world";
import { artKey, type Art } from "@/hooks/useOasisArt";
import { ERAS, MAP_BLOCKS, key } from "@/lib/city";

const TW = 64, TH = 32;
/** Tiles across: blocks of 3 tiles, each with a road around it. The city starts 4 blocks wide. */
const sizeFor = (list: Building[]) => Math.max(3, ...list.flatMap((b) => b.at)) * 4 + 5;
const FULL = MAP_BLOCKS * 4 + 1;
const isRoad = (i: number) => i % 4 === 0;
const iso = (x: number, y: number) => ({ x: (x - y) * (TW / 2), y: (x + y) * (TH / 2) });
const origin = (b: Building) => ({ x: b.at[0] * 4 + 1, y: b.at[1] * 4 + 1 });
const heightOf = (level: number) => (level === 0 ? 6 : 14 + level * 7);

export type Pick = { kind: "building"; id: string } | { kind: "npc"; id: string } | { kind: "block"; id: string } | { kind: "raid"; id: string };
export interface Scene {
  era: number;
  /** Explored blocks, as "x,y". */
  open: Set<string>;
  /** Fog blocks that can be explored next. */
  edge: Set<string>;
  /** Progress 0 to 1 of buildings under construction. */
  progress: Record<string, number>;
  /** Overdue quests, shown as shadows at the gates. */
  raids: Array<{ id: string; title: string }>;
  /** Set while moving or placing: every free open block lights up. */
  placing: boolean;
  /** Which overlay is switched on. */
  layer: Layer;
  /** Tint per building for the happiness layer, and essence an hour for the income layer. */
  moods: Record<string, number>;
  incomes: Record<string, number>;
  /** Ids of buildings and residents that want attention. */
  markers: Set<string>;
}
export type Layer = "none" | "happiness" | "income" | "raids" | "residents";
/** A building or resident for the camera to fly to; a new n flies again. */
export interface Focus { id: string; n: number }
interface Walker { npc: Npc; x: number; y: number; tx: number; ty: number; speed: number }

function shade(hex: string, f: number) {
  const n = parseInt(hex.slice(1), 16);
  return `rgb(${[16, 8, 0].map((s) => Math.round(((n >> s) & 255) * f)).join(",")})`;
}
function poly(c: CanvasRenderingContext2D, pts: Array<{ x: number; y: number }>, fill: string, stroke?: string) {
  c.beginPath();
  pts.forEach((p, i) => (i ? c.lineTo(p.x, p.y) : c.moveTo(p.x, p.y)));
  c.closePath();
  c.fillStyle = fill; c.fill();
  if (stroke) { c.strokeStyle = stroke; c.lineWidth = 1; c.stroke(); }
}

/** A soft light on the ground in a building's colour. */
function glow(c: CanvasRenderingContext2D, x: number, y: number, r: number, color: string) {
  c.save(); c.translate(x, y); c.scale(1, 0.5);
  const g = c.createRadialGradient(0, 0, 0, 0, 0, r);
  g.addColorStop(0, `${color}66`); g.addColorStop(1, `${color}00`);
  c.fillStyle = g; c.beginPath(); c.arc(0, 0, r, 0, Math.PI * 2); c.fill();
  c.restore();
}
/** The painted picture's size on the map: the longer side grows a little with each level. */
function pictureSize(img: HTMLImageElement, level: number) {
  const k = (132 + level * 9) / Math.max(img.width, img.height);
  return { w: img.width * k, h: img.height * k };
}

function drawBuilding(c: CanvasRenderingContext2D, b: Building, level: number, t: number, selected: boolean, img?: HTMLImageElement) {
  const o = origin(b);
  const inset = b.id === "core" ? 0.3 : 0.65;
  const corner = (dx: number, dy: number, up = 0) => { const p = iso(o.x + dx, o.y + dy); return { x: p.x, y: p.y - up }; };
  const lo = inset, hi = 3 - inset;
  // plot
  poly(c, [corner(0.05, 0.05), corner(2.95, 0.05), corner(2.95, 2.95), corner(0.05, 2.95)], level ? "#151a33" : "#1a1710", selected ? "#fff" : shade(b.color, 0.5));
  const h = heightOf(level);
  if (level > 0) { const mid = corner(1.5, 1.5); glow(c, mid.x, mid.y, 110, b.color); }
  if (level > 0 && img) {
    const { w, h: tall } = pictureSize(img, level);
    const foot = corner(2.4, 2.4);
    c.drawImage(img, foot.x - w / 2, foot.y - tall, w, tall);
  } else if (level === 0) {
    c.setLineDash([4, 4]);
    poly(c, [corner(lo, lo, h), corner(hi, lo, h), corner(hi, hi, h), corner(lo, hi, h)], "transparent", b.color);
    c.setLineDash([]);
  } else if (b.roof === "garden") {
    for (let i = 0; i < 2 + level; i++) {
      const p = corner(0.6 + (i % 3) * 0.9, 0.6 + Math.floor(i / 3) * 0.9);
      c.fillStyle = "#4a2f1b"; c.fillRect(p.x - 1.5, p.y - 8, 3, 8);
      c.fillStyle = shade(b.color, i % 2 ? 0.75 : 0.55);
      c.beginPath(); c.arc(p.x, p.y - 14, 8 + level, 0, Math.PI * 2); c.fill();
    }
  } else if (b.roof === "water") {
    poly(c, [corner(0.4, 0.4), corner(2.6, 0.4), corner(2.6, 2.6), corner(0.4, 2.6)], shade(b.color, 0.35), b.color);
    const mid = corner(1.5, 1.5);
    c.strokeStyle = b.color; c.lineWidth = 1;
    for (let i = 0; i < level + 1; i++) {
      const r = ((t / 40 + i * 14) % 40) + 4;
      c.globalAlpha = 1 - r / 45; c.beginPath(); c.ellipse(mid.x, mid.y, r, r / 2, 0, 0, Math.PI * 2); c.stroke();
    }
    c.globalAlpha = 1;
  } else if (b.roof === "portal") {
    const base = corner(1.5, 1.5);
    c.lineWidth = 7; c.strokeStyle = shade(b.color, 0.45);
    c.beginPath(); c.ellipse(base.x, base.y - h * 0.75, 26, h * 0.75, 0, 0, Math.PI * 2); c.stroke();
    const glow = 0.35 + 0.2 * Math.sin(t / 400);
    c.globalAlpha = glow; c.fillStyle = b.color; c.fill(); c.globalAlpha = 1;
    c.lineWidth = 2; c.strokeStyle = b.color; c.stroke();
  } else {
    const [a, r, f, l] = [corner(lo, lo, h), corner(hi, lo, h), corner(hi, hi, h), corner(lo, hi, h)];
    poly(c, [l, f, corner(hi, hi), corner(lo, hi)], shade(b.color, 0.34));
    poly(c, [f, r, corner(hi, lo), corner(hi, hi)], shade(b.color, 0.5));
    poly(c, [a, r, f, l], shade(b.color, 0.72), b.color);
    // a soft shadow on the ground
    c.globalAlpha = 0.18; poly(c, [corner(hi, lo), corner(hi + 0.5, lo + 0.3), corner(hi + 0.5, hi + 0.3), corner(hi, hi)], "#000"); c.globalAlpha = 1;
    // lit windows, one row per level
    c.fillStyle = "#fde68a";
    for (let row = 0; row < level; row++) {
      for (const k of [0.3, 0.55, 0.8]) {
        const p = corner(lo + (hi - lo) * k, hi, 9 + row * 7);
        const q = corner(hi, lo + (hi - lo) * k, 9 + row * 7);
        c.globalAlpha = 0.55; c.fillRect(p.x - 1.5, p.y - 4, 3, 5);
        c.globalAlpha = 0.85; c.fillRect(q.x - 1.5, q.y - 4, 3, 5);
      }
    }
    c.globalAlpha = 1;
    const top = corner(1.5, 1.5, h);
    if (b.roof === "peak") {
      const tip = { x: top.x, y: top.y - 26 };
      poly(c, [l, f, tip], shade(b.color, 0.65), b.color);
      poly(c, [f, r, tip], shade(b.color, 0.9), b.color);
    } else if (b.roof === "dome") {
      c.fillStyle = shade(b.color, 0.9);
      c.beginPath(); c.ellipse(top.x, top.y, 24, 20, 0, Math.PI, Math.PI * 2); c.fill();
      c.strokeStyle = b.color; c.stroke();
    } else if (b.roof === "spire" || b.roof === "crown") {
      const spires = b.roof === "crown" ? [a, r, l, top, f] : [top];
      for (const s of spires) {
        const tall = s === top ? 46 : 20;
        poly(c, [{ x: s.x - 6, y: s.y }, { x: s.x + 6, y: s.y }, { x: s.x, y: s.y - tall }], shade(b.color, 0.9), b.color);
        c.fillStyle = "#fff"; c.globalAlpha = 0.5 + 0.5 * Math.sin(t / 300 + s.x);
        c.beginPath(); c.arc(s.x, s.y - tall, 2.5, 0, Math.PI * 2); c.fill(); c.globalAlpha = 1;
      }
    } else {
      poly(c, [corner(1, 1, h + 10), corner(2, 1, h + 10), corner(2, 2, h + 10), corner(1, 2, h + 10)], shade(b.color, 0.95), b.color);
    }
  }
}

/** Drawn after everything else, so no name hides behind a tower. */
function drawLabel(c: CanvasRenderingContext2D, b: Building, level: number) {
  const o = origin(b);
  const label = iso(o.x + 2.7, o.y + 2.7);
  c.font = "600 11px ui-monospace, monospace"; c.textAlign = "center";
  const text = level ? `${b.name} · ${level}` : `${b.name} · unbuilt`;
  const w = c.measureText(text).width + 10;
  c.fillStyle = "rgba(5,7,18,0.85)"; c.fillRect(label.x - w / 2, label.y - 8, w, 15);
  c.fillStyle = b.color; c.fillText(text, label.x, label.y + 3);
}

function drawWalker(c: CanvasRenderingContext2D, w: Walker, t: number, selected: boolean, img?: HTMLImageElement) {
  const p = iso(w.x, w.y);
  const bob = Math.abs(Math.sin(t / 160 + w.x * 3)) * 2.5;
  c.fillStyle = "rgba(0,0,0,0.45)";
  c.beginPath(); c.ellipse(p.x, p.y, 7, 3.5, 0, 0, Math.PI * 2); c.fill();
  let top = 27;
  if (img) {
    const tall = 46, wide = (img.width / img.height) * tall;
    if (selected) glow(c, p.x, p.y, 30, "#ffffff");
    c.drawImage(img, p.x - wide / 2, p.y - tall - bob, wide, tall);
    top = tall + 6;
  } else {
    poly(c, [{ x: p.x - 6, y: p.y - bob }, { x: p.x + 6, y: p.y - bob }, { x: p.x, y: p.y - 17 - bob }], w.npc.color, selected ? "#fff" : undefined);
    c.fillStyle = "#f5d0b5"; c.beginPath(); c.arc(p.x, p.y - 18 - bob, 4.5, 0, Math.PI * 2); c.fill();
  }
  c.font = "10px ui-monospace, monospace"; c.textAlign = "center";
  c.lineWidth = 3; c.strokeStyle = "#050712"; c.strokeText(w.npc.name.split(" — ")[0], p.x, p.y - top - bob);
  c.fillStyle = w.npc.color; c.fillText(w.npc.name.split(" — ")[0], p.x, p.y - top - bob);
}

/** Head for the next crossing in a random direction, staying on the roads. */
function turn(w: Walker, size: number) {
  const options = [[4, 0], [-4, 0], [0, 4], [0, -4]]
    .map(([dx, dy]) => [w.tx + dx, w.ty + dy])
    .filter(([x, y]) => x >= 0 && y >= 0 && x < size && y < size);
  [w.tx, w.ty] = options[Math.floor(Math.random() * options.length)];
}

/** Scaffolding and a progress bar over a plot where a builder is at work. */
function drawWorks(c: CanvasRenderingContext2D, b: Building, progress: number, t: number) {
  const o = origin(b);
  const at = (dx: number, dy: number, up = 0) => { const p = iso(o.x + dx, o.y + dy); return { x: p.x, y: p.y - up }; };
  const h = 20 + progress * 30;
  c.strokeStyle = "#f59e0b"; c.lineWidth = 2;
  for (const [x, y] of [[0.5, 0.5], [2.5, 0.5], [2.5, 2.5], [0.5, 2.5]]) { c.beginPath(); c.moveTo(at(x, y).x, at(x, y).y); c.lineTo(at(x, y, h).x, at(x, y, h).y); c.stroke(); }
  for (const up of [h / 2, h]) poly(c, [at(0.5, 0.5, up), at(2.5, 0.5, up), at(2.5, 2.5, up), at(0.5, 2.5, up)], "transparent", "#f59e0b");
  const top = at(1.5, 1.5, h + 26);
  c.fillStyle = "#050712"; c.fillRect(top.x - 26, top.y, 52, 7);
  c.fillStyle = "#f59e0b"; c.fillRect(top.x - 25, top.y + 1, 50 * progress, 5);
  const hammer = at(1.5, 2.5, h / 2);
  c.fillStyle = "#fde68a"; c.beginPath(); c.arc(hammer.x + Math.sin(t / 120) * 8, hammer.y - Math.abs(Math.cos(t / 120)) * 8, 3, 0, Math.PI * 2); c.fill();
}

/** A shadow creature for an overdue quest, pacing at the city's south edge. */
const raidSpot = (i: number, t: number) => iso(3 + i * 2.5 + Math.sin(t / 900 + i) * 0.8, 17.6);
function drawRaid(c: CanvasRenderingContext2D, i: number, t: number) {
  const p = raidSpot(i, t);
  c.fillStyle = "rgba(127,29,29,0.5)"; c.beginPath(); c.ellipse(p.x, p.y, 12, 6, 0, 0, Math.PI * 2); c.fill();
  poly(c, [{ x: p.x - 10, y: p.y }, { x: p.x + 10, y: p.y }, { x: p.x + 4, y: p.y - 26 }, { x: p.x, y: p.y - 18 }, { x: p.x - 4, y: p.y - 26 }], "#1f0a14", "#ef4444");
  c.fillStyle = "#ef4444"; c.fillRect(p.x - 5, p.y - 13, 3, 3); c.fillRect(p.x + 2, p.y - 13, 3, 3);
}

/** A pulsing beacon over something that wants you. */
function drawMarker(c: CanvasRenderingContext2D, x: number, y: number, t: number, color: string) {
  const r = (t / 25) % 22;
  c.strokeStyle = color; c.lineWidth = 2; c.globalAlpha = 1 - r / 24;
  c.beginPath(); c.arc(x, y, 7 + r, 0, Math.PI * 2); c.stroke(); c.globalAlpha = 1;
  c.fillStyle = color; c.beginPath(); c.arc(x, y, 8, 0, Math.PI * 2); c.fill();
  c.fillStyle = "#050712"; c.font = "700 12px ui-monospace, monospace"; c.textAlign = "center"; c.fillText("!", x, y + 4);
}

export default function WorldMap({ scene, buildings, levels, npcs, selected, focus, onPick, art }: {
  art: Art;
  scene: Scene; buildings: Building[]; levels: Record<string, number>; npcs: Npc[]; selected: Pick | null; focus: Focus | null; onPick: (p: Pick | null) => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const live = useRef({ scene, buildings, levels, selected, onPick, art });
  live.current = { scene, buildings, levels, selected, onPick, art };
  const walkers = useRef<Walker[]>([]);
  const cam = useRef<{ x: number; y: number; zoom: number } | null>(null);
  const flight = useRef<string | null>(null);
  useEffect(() => { flight.current = focus?.id ?? null; }, [focus]);

  useEffect(() => {
    walkers.current = npcs.map((npc, i) => {
      const size = sizeFor(live.current.buildings);
      const x = (i * 4) % 17, y = (Math.floor(i / 5) * 4) % 17;
      const w = { npc, x, y, tx: x, ty: y, speed: 0.5 + (i % 4) * 0.12 };
      turn(w, size);
      return w;
    });
  }, [npcs]);

  useEffect(() => {
    const canvas = ref.current!;
    const c = canvas.getContext("2d")!;
    let width = 0, height = 0, frame = 0, last = performance.now();
    const resize = () => {
      const dpr = window.devicePixelRatio || 1;
      width = canvas.clientWidth; height = canvas.clientHeight;
      canvas.width = width * dpr; canvas.height = height * dpr;
      c.setTransform(dpr, 0, 0, dpr, 0, 0);
      cam.current ??= { x: 0, y: iso(8.5, 8.5).y, zoom: Math.max(0.45, Math.min(1.1, width / 900)) };
    };
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    resize();

    const draw = (t: number) => {
      const dt = Math.min(0.05, (t - last) / 1000); last = t;
      // glide towards whatever was asked for, following a resident as they walk
      if (flight.current) {
        const walker = walkers.current.find((w) => w.npc.id === flight.current);
        const b = live.current.buildings.find((v) => v.id === flight.current);
        const to = walker ? iso(walker.x + 0.5, walker.y + 0.5) : b ? iso(origin(b).x + 1.5, origin(b).y + 1.5) : null;
        const k = Math.min(1, dt * 5);
        if (to) {
          cam.current!.x += (to.x - cam.current!.x) * k;
          cam.current!.y += (to.y - cam.current!.y) * k;
          cam.current!.zoom += (1.2 - cam.current!.zoom) * k;
        }
      }
      const { x, y, zoom } = cam.current!;
      c.fillStyle = "#050712"; c.fillRect(0, 0, width, height);
      c.save();
      c.translate(width / 2, height / 2); c.scale(zoom, zoom); c.translate(-x, -y);
      const city = live.current.buildings, size = sizeFor(city);
      const { scene } = live.current;
      const era = ERAS[scene.era];
      const used = new Set(city.map((x) => key(x.at)));
      const extent = Math.min(FULL, Math.max(size, ...[...scene.open, ...scene.edge].map((k) => Math.max(...k.split(",").map(Number)) * 4 + 5)));
      for (let i = 0; i < extent; i++) {
        for (let j = 0; j < extent; j++) {
          const block = `${Math.floor(i / 4)},${Math.floor(j / 4)}`;
          const road = isRoad(i) || isRoad(j);
          const open = scene.open.has(block) || (road && (scene.open.has(`${Math.floor((i - 1) / 4)},${Math.floor(j / 4)}`) || scene.open.has(`${Math.floor(i / 4)},${Math.floor((j - 1) / 4)}`)));
          const tile = [iso(i, j), iso(i + 1, j), iso(i + 1, j + 1), iso(i, j + 1)];
          if (!open) { if (!road) poly(c, tile, scene.edge.has(block) ? "#1b2036" : "#0a0d1a"); continue; }
          poly(c, tile, road ? era.road : era.ground[(i + j) % 2], "#0a0f1f");
          // empty land grows a few trees until something is built on it
          if (!road && !used.has(block) && (i * 7 + j * 13) % 5 === 0) {
            const p = iso(i + 0.5, j + 0.5);
            poly(c, [{ x: p.x - 6, y: p.y - 3 }, { x: p.x + 6, y: p.y - 3 }, { x: p.x, y: p.y - 18 }], "#14532d", "#166534");
          }
        }
      }
      for (const k of scene.edge) {
        const [bx, by] = k.split(",").map(Number);
        const p = iso(bx * 4 + 2.5, by * 4 + 2.5);
        c.fillStyle = "#94a3b8"; c.font = "600 18px ui-monospace, monospace"; c.textAlign = "center"; c.fillText("?", p.x, p.y + 5);
      }
      if (scene.placing) {
        for (const k of scene.open) {
          if (used.has(k)) continue;
          const [bx, by] = k.split(",").map(Number);
          const x = bx * 4 + 1, y = by * 4 + 1;
          c.globalAlpha = 0.25 + 0.15 * Math.sin(t / 250);
          poly(c, [iso(x, y), iso(x + 3, y), iso(x + 3, y + 3), iso(x, y + 3)], "#22d3ee", "#22d3ee");
          c.globalAlpha = 1;
        }
      }
      // data pulses running along the streets into the citadel
      c.fillStyle = "#7dd3fc";
      for (let k = 0; k < size; k += 4) {
        const s = (t / 700 + k) % size;
        for (const p of [iso(s, k + 0.5), iso(k + 0.5, size - s)]) { c.beginPath(); c.arc(p.x, p.y, 2, 0, Math.PI * 2); c.fill(); }
      }
      const items: Array<{ depth: number; paint: () => void }> = [];
      const sel = live.current.selected;
      for (const b of city) {
        const o = origin(b);
        const progress = scene.progress[b.id];
        items.push({ depth: o.x + o.y + 3, paint: () => {
          drawBuilding(c, b, live.current.levels[b.id] ?? 1, t, sel?.id === b.id, live.current.art[artKey("building", b.id, "kind" in b)]);
          if (progress !== undefined) drawWorks(c, b, progress, t);
        } });
      }
      for (const w of walkers.current) {
        const dx = w.tx - w.x, dy = w.ty - w.y, d = Math.hypot(dx, dy), step = w.speed * dt;
        if (d <= step) { w.x = w.tx; w.y = w.ty; turn(w, size); } else { w.x += (dx / d) * step; w.y += (dy / d) * step; }
        // feet sit in the middle of the road tile
        const at = { ...w, x: w.x + 0.5, y: w.y + 0.5 };
        items.push({ depth: at.x + at.y, paint: () => drawWalker(c, at, t, sel?.id === w.npc.id, live.current.art[artKey("npc", w.npc.id)]) });
      }
      items.sort((a, b) => a.depth - b.depth).forEach((i) => i.paint());
      // night falls with the real clock; labels and raiders stay bright above it
      const hour = new Date().getHours();
      if (hour >= 19 || hour < 6) { c.fillStyle = "rgba(10,8,45,0.32)"; c.fillRect(x - width / zoom, y - height / zoom, (2 * width) / zoom, (2 * height) / zoom); }
      else if (hour >= 17 || hour < 8) { c.fillStyle = "rgba(251,146,60,0.08)"; c.fillRect(x - width / zoom, y - height / zoom, (2 * width) / zoom, (2 * height) / zoom); }
      scene.raids.slice(0, 5).forEach((_, i) => drawRaid(c, i, t));
      for (const b of city) drawLabel(c, b, live.current.levels[b.id] ?? 1);
      for (const b of city) {
        const o = origin(b), mid = iso(o.x + 1.5, o.y + 1.5);
        const ground = [iso(o.x, o.y), iso(o.x + 3, o.y), iso(o.x + 3, o.y + 3), iso(o.x, o.y + 3)];
        if (scene.layer === "happiness") {
          const mood = scene.moods[b.id] ?? 60;
          c.globalAlpha = 0.38; poly(c, ground, mood >= 75 ? "#22c55e" : mood >= 45 ? "#f59e0b" : "#ef4444"); c.globalAlpha = 1;
        }
        if (scene.layer === "income" && scene.incomes[b.id]) {
          const text = `+${scene.incomes[b.id]}/h`;
          c.font = "700 13px ui-monospace, monospace"; c.textAlign = "center";
          c.lineWidth = 4; c.strokeStyle = "#050712"; c.strokeText(text, mid.x, mid.y - 40);
          c.fillStyle = "#fde68a"; c.fillText(text, mid.x, mid.y - 40);
        }
        if (scene.markers.has(b.id)) drawMarker(c, mid.x, mid.y - heightOf(live.current.levels[b.id] ?? 1) - 45, t, "#22d3ee");
      }
      if (scene.layer === "raids") scene.raids.slice(0, 5).forEach((_, i) => { const p = raidSpot(i, t); drawMarker(c, p.x, p.y - 42, t, "#ef4444"); });
      for (const w of walkers.current) {
        const p = iso(w.x + 0.5, w.y + 0.5);
        if (scene.layer === "residents") { c.strokeStyle = w.npc.color; c.lineWidth = 3; c.beginPath(); c.ellipse(p.x, p.y, 18, 9, 0, 0, Math.PI * 2); c.stroke(); }
        if (scene.markers.has(w.npc.id)) drawMarker(c, p.x, p.y - 46, t, w.npc.color);
      }
      c.restore();
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);

    const pointers = new Map<number, { x: number; y: number }>();
    let moved = 0;
    const zoomBy = (f: number) => { cam.current!.zoom = Math.max(0.35, Math.min(2.5, cam.current!.zoom * f)); };
    const down = (e: PointerEvent) => {
      if (!pointers.size) moved = 0;
      flight.current = null;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      canvas.setPointerCapture(e.pointerId);
    };
    const move = (e: PointerEvent) => {
      const prev = pointers.get(e.pointerId);
      if (!prev) return;
      const next = { x: e.clientX, y: e.clientY };
      moved += Math.hypot(next.x - prev.x, next.y - prev.y);
      const other = [...pointers].find(([id]) => id !== e.pointerId)?.[1];
      if (other) {
        moved += 10; // two fingers is never a tap
        const before = Math.hypot(prev.x - other.x, prev.y - other.y);
        if (before > 0) zoomBy(Math.hypot(next.x - other.x, next.y - other.y) / before);
      } else {
        cam.current!.x -= (next.x - prev.x) / cam.current!.zoom;
        cam.current!.y -= (next.y - prev.y) / cam.current!.zoom;
      }
      pointers.set(e.pointerId, next);
    };
    const hit = (cx: number, cy: number): Pick | null => {
      const rect = canvas.getBoundingClientRect();
      const { x, y, zoom } = cam.current!;
      const wx = (cx - rect.left - width / 2) / zoom + x, wy = (cy - rect.top - height / 2) / zoom + y;
      const { scene } = live.current;
      const raid = scene.raids.slice(0, 5).find((_, i) => { const p = raidSpot(i, performance.now()); return Math.abs(wx - p.x) < 18 && wy > p.y - 32 && wy < p.y + 8; });
      if (raid) return { kind: "raid", id: raid.id };
      // the tile under the tap, as a block
      const tx = (wx / (TW / 2) + wy / (TH / 2)) / 2, ty = (wy / (TH / 2) - wx / (TW / 2)) / 2;
      const block = tx >= 0 && ty >= 0 ? `${Math.floor(tx / 4)},${Math.floor(ty / 4)}` : "";
      if (scene.placing || scene.edge.has(block)) return block && (scene.open.has(block) || scene.edge.has(block)) ? { kind: "block", id: block } : null;
      const walker = walkers.current.find((w) => { const p = iso(w.x + 0.5, w.y + 0.5); return Math.abs(wx - p.x) < 16 && wy > p.y - 36 && wy < p.y + 6; });
      if (walker) return { kind: "npc", id: walker.npc.id };
      const front = [...live.current.buildings].sort((a, b) => b.at[0] + b.at[1] - a.at[0] - a.at[1]);
      const found = front.find((b) => {
        const o = origin(b), mid = iso(o.x + 1.5, o.y + 1.5);
        const h = heightOf(live.current.levels[b.id] ?? 1) + 24;
        return Math.abs(wx - mid.x) < TW * 1.1 && wy > mid.y - h && wy < mid.y + TH * 1.6;
      });
      return found ? { kind: "building", id: found.id } : null;
    };
    const up = (e: PointerEvent) => {
      if (pointers.delete(e.pointerId) && !pointers.size && moved < 8 && e.type === "pointerup") live.current.onPick(hit(e.clientX, e.clientY));
    };
    const wheel = (e: WheelEvent) => { e.preventDefault(); flight.current = null; zoomBy(e.deltaY < 0 ? 1.1 : 0.9); };
    canvas.addEventListener("pointerdown", down);
    canvas.addEventListener("pointermove", move);
    canvas.addEventListener("pointerup", up);
    canvas.addEventListener("pointercancel", up);
    canvas.addEventListener("wheel", wheel, { passive: false });
    return () => {
      cancelAnimationFrame(frame); observer.disconnect();
      canvas.removeEventListener("pointerdown", down);
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("pointerup", up);
      canvas.removeEventListener("pointercancel", up);
      canvas.removeEventListener("wheel", wheel);
    };
  }, []);

  return <canvas ref={ref} className="w-full h-full touch-none cursor-grab active:cursor-grabbing" aria-label="Map of the city" />;
}
