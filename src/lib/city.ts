// The Oasis game rules: an essence economy with build timers that real quests speed up, ages, land to explore,
// happiness, residents and raids. Pure functions; the page owns loading and saving.
import { blockFor, type Building, type Npc } from "@/lib/world";

export interface Job { start: string; hours: number; level: number }
export interface Request { kind: "place" | "explore" | "quest"; what: string; since: string }
export interface CityState {
  essence: number;
  collectedAt: string;
  /** Blocks moved or placed by hand, by building id. */
  layout: Record<string, [number, number]>;
  /** Fog blocks already explored, as "x,y". */
  cleared: string[];
  exploredAt: string | null;
  jobs: Record<string, Job>;
  bonds: Record<string, number>;
  requests: Record<string, Request>;
  /** Real life counts from here on. */
  earnedFrom: string;
  /** The newest finished quest already paid for. */
  questsPaidTo: string;
  /** Health days already paid, as "s:date" for sleep and "w:date" for training. */
  paidDays: string[];
}

export const newCity = (now: Date): CityState => {
  const yesterday = new Date(now.getTime() - 24 * 3_600_000).toISOString();
  return {
    essence: 500, collectedAt: new Date(now.getTime() - 4 * 3_600_000).toISOString(),
    layout: {}, cleared: [], exploredAt: null, jobs: {}, bonds: {}, requests: {},
    earnedFrom: yesterday, questsPaidTo: yesterday, paidDays: [],
  };
};

/** Saved state from any earlier version, with anything missing filled in. */
export const readCity = (saved: Partial<CityState> | null | undefined, now: Date): CityState => ({ ...newCity(now), ...(saved ?? {}) });

// ── Construction ────────────────────────────────────────────────
export const BUILD_HOURS = [0, 1, 3, 6, 12, 24];
export const BUILD_COST = 200;
export const upgradeCost = (level: number) => 250 * (level + 1);
/** Every quest finished while a builder works takes half an hour off. */
export const QUEST_BOOST_HOURS = 0.5;

export function hoursLeft(job: Job, questTimes: string[], now: Date) {
  const start = Date.parse(job.start);
  const boosts = questTimes.filter((t) => Date.parse(t) >= start).length;
  return Math.max(0, job.hours - boosts * QUEST_BOOST_HOURS - (now.getTime() - start) / 3_600_000);
}
export const working = (state: CityState, questTimes: string[], now: Date) =>
  Object.entries(state.jobs).filter(([, j]) => hoursLeft(j, questTimes, now) > 0).map(([id]) => id);
export const rushCost = (left: number) => Math.ceil(left) * 20;
export const startJob = (level: number, now: Date): Job => ({ start: now.toISOString(), hours: BUILD_HOURS[level] ?? 24, level });

// ── Ages ────────────────────────────────────────────────────────
export const ERAS = [
  { name: "Dawn Age", at: 0, builders: 2, ground: ["#101f20", "#0e1a1c"], road: "#232a4d", kinds: ["home", "garden", "water"] },
  { name: "Ember Age", at: 25, builders: 2, ground: ["#1d1a14", "#191610"], road: "#3a2f28", kinds: ["shop"] },
  { name: "Iron Age", at: 50, builders: 3, ground: ["#171c24", "#14181f"], road: "#333d52", kinds: ["hall"] },
  { name: "Radiant Age", at: 80, builders: 3, ground: ["#12212b", "#0f1c25"], road: "#2b4a63", kinds: ["tower"] },
  { name: "Sovereign Age", at: 120, builders: 4, ground: ["#1f1630", "#1a1229"], road: "#4a3570", kinds: ["monument"] },
] as const;
export const eraFor = (totalLevels: number) => ERAS.reduce((found, e, i) => (totalLevels >= e.at ? i : found), 0);
export const unlockedKinds = (era: number) => ERAS.slice(0, era + 1).flatMap((e) => e.kinds as readonly string[]);

// ── Land ────────────────────────────────────────────────────────
export const key = (b: [number, number]) => `${b[0]},${b[1]}`;
export const MAP_BLOCKS = 8;
export const isStartLand = ([x, y]: [number, number]) => x < 4 && y < 4;

/** Where each building stands: the operator's choice first, then its original block, then the next free one. */
export function arrange(buildings: Building[], layout: CityState["layout"]): Building[] {
  const taken = new Set<string>();
  const out = buildings.map((b) => {
    const at = layout[b.id];
    if (at && !taken.has(key(at))) { taken.add(key(at)); return { ...b, at }; }
    return null;
  });
  return out.map((placed, i) => {
    if (placed) return placed;
    let at = buildings[i].at;
    for (let slot = 0; taken.has(key(at)); slot++) at = blockFor(slot);
    taken.add(key(at));
    return { ...buildings[i], at };
  });
}

export function openLand(state: CityState, buildings: Building[]) {
  const open = new Set(state.cleared);
  for (let x = 0; x < 4; x++) for (let y = 0; y < 4; y++) open.add(`${x},${y}`);
  for (const b of buildings) open.add(key(b.at));
  return open;
}
/** Fog blocks that touch open land, so they can be explored next. */
export function frontier(open: Set<string>) {
  const found = new Set<string>();
  for (const k of open) {
    const [x, y] = k.split(",").map(Number);
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const n: [number, number] = [x + dx, y + dy];
      if (n[0] >= 0 && n[1] >= 0 && n[0] < MAP_BLOCKS && n[1] < MAP_BLOCKS && !open.has(key(n))) found.add(key(n));
    }
  }
  return found;
}
export const exploreCost = (cleared: number) => 150 + cleared * 40;
const DISCOVERIES = ["an old waystone humming with stored light", "a hidden spring under the moss", "the foundations of an earlier city",
  "a cache of builder's tools", "a quiet grove nobody had named", "a signal tower still blinking"];
/** The same block always hides the same thing. */
export function discovery(block: string) {
  const [x, y] = block.split(",").map(Number);
  return { what: DISCOVERIES[(x * 3 + y * 5) % DISCOVERIES.length], essence: 100 + ((x + y * 7) % 5) * 60 };
}

// ── Happiness and income ────────────────────────────────────────
const touches = (a: Building, b: Building) => Math.abs(a.at[0] - b.at[0]) <= 1 && Math.abs(a.at[1] - b.at[1]) <= 1 && a !== b;

/** 0 to 100. Gardens and water cheer their neighbours, homes like a shop nearby, raids frighten everyone. */
export function happiness(added: Array<Building & { kind: string }>, all: Building[], raids: number) {
  let score = 60;
  for (const p of added) {
    const near = all.filter((b) => touches(p, b)).length;
    if (p.kind === "garden" || p.kind === "water") score += Math.min(6, 2 + near);
    if (p.kind === "home") score += added.some((s) => s.kind === "shop" && touches(p, s)) ? 4 : 1;
    if (p.kind === "hall" || p.kind === "monument" || p.kind === "tower") score += 2;
  }
  return Math.max(0, Math.min(100, score - raids * 4));
}
export const hourly = (levels: Record<string, number>, addedIds: string[], mood: number) => {
  const added = new Set(addedIds);
  const base = Object.entries(levels).reduce((sum, [id, level]) => sum + level * (added.has(id) ? 4 : 2), 0);
  // Waiting is only a trickle. Real life is what builds the city.
  return Math.round((base * (0.7 + mood / 200)) / 5);
};
export const STORE_HOURS = 12;
export const waiting = (state: CityState, rate: number, now: Date) =>
  Math.floor(Math.min(STORE_HOURS, Math.max(0, (now.getTime() - Date.parse(state.collectedAt)) / 3_600_000)) * rate);

// ── Essence from real life ──────────────────────────────────────
export interface QuestDone { created_at: string; xp_amount: number | null }
export interface HealthDay { date: string; sleep_duration_minutes: number | null; raw_data: { workout_minutes?: number } | null }
export const SLEEP_ESSENCE = 150;
export const TRAINING_ESSENCE = 200;
/** Half the quest's XP, between 20 and 300. */
export const questEssence = (xp: number | null) => Math.max(20, Math.min(300, Math.round((xp ?? 0) / 2)));

/** What finished quests, logged sleep and training have earned that the city has not yet been paid. */
export function earned(state: CityState, quests: QuestDone[], days: HealthDay[]) {
  const fresh = quests.filter((q) => Date.parse(q.created_at) > Date.parse(state.questsPaidTo));
  const paid = new Set(state.paidDays);
  const newDays: string[] = [];
  let health = 0;
  for (const d of days) {
    if (d.date < state.earnedFrom.slice(0, 10)) continue;
    for (const [tag, done, worth] of [["s", d.sleep_duration_minutes, SLEEP_ESSENCE], ["w", d.raw_data?.workout_minutes, TRAINING_ESSENCE]] as const) {
      const id = `${tag}:${d.date}`;
      if (!done || paid.has(id)) continue;
      paid.add(id);
      newDays.push(id);
      health += worth;
    }
  }
  return {
    amount: fresh.reduce((sum, q) => sum + questEssence(q.xp_amount), health),
    questsPaidTo: fresh.reduce((latest, q) => (Date.parse(q.created_at) > Date.parse(latest) ? q.created_at : latest), state.questsPaidTo),
    paidDays: [...state.paidDays, ...newDays],
  };
}

// ── Residents ───────────────────────────────────────────────────
const hash = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);

export function residentLife(npc: Npc, homes: Building[], works: Building[]) {
  const h = hash(npc.id);
  return {
    home: homes.length ? homes[h % homes.length].name : "Persona Quarter",
    job: npc.id === "mavis" ? "MAVIS Citadel" : npc.id === "nora" ? "Broadcast Tower" : works[h % works.length]?.name ?? "the streets",
  };
}
export const REQUEST_REWARD = 300;
/** Each resident wants one thing at a time; what it is turns over as their friendship grows. */
export function newRequest(npcId: string, bond: number, era: number, now: Date): Request {
  const turn = (hash(npcId) + bond) % 3;
  const kinds = unlockedKinds(era);
  if (turn === 0) return { kind: "place", what: kinds[(hash(npcId) + bond) % kinds.length], since: now.toISOString() };
  return { kind: turn === 1 ? "explore" : "quest", what: "", since: now.toISOString() };
}
export const requestText = (r: Request) =>
  r.kind === "place" ? `Could we have a new ${r.what}?` : r.kind === "explore" ? "What is out there in the fog? Explore some for me." : "Finish a real quest. I want to see you win one.";
export function requestDone(r: Request, facts: { places: Array<{ kind: string; built_at?: string | null }>; explored: string | null; questTimes: string[] }) {
  const since = Date.parse(r.since);
  if (r.kind === "place") return facts.places.some((p) => p.kind === r.what && !!p.built_at && Date.parse(p.built_at) >= since);
  if (r.kind === "explore") return !!facts.explored && Date.parse(facts.explored) >= since;
  return facts.questTimes.some((t) => Date.parse(t) >= since);
}
