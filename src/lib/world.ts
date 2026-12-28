// The Oasis world: what each building stands for, how it grows from real records, and who walks the streets.
export type Roof = "crown" | "dome" | "peak" | "flat" | "portal" | "spire" | "garden" | "water";
export interface Building {
  id: string; name: string; what: string; to: string; color: string; roof: Roof;
  /** Block on the 4x4 city grid. */
  at: [number, number];
  /** Record count that reaches each level 1 to 5. */
  steps: [number, number, number, number, number];
  unit: string;
}

export const BUILDINGS: Building[] = [
  { id: "core", name: "MAVIS Citadel", what: "The mind of the city. MAVIS thinks, plans and acts from here.", to: "/mavis", color: "#b06cff", roof: "crown", at: [1, 1], steps: [1, 10, 25, 50, 80], unit: "your level" },
  { id: "quests", name: "Quest Hall", what: "Quests are taken and turned in here. Every one you clear raises it.", to: "/quests", color: "#ffb020", roof: "peak", at: [2, 1], steps: [1, 50, 150, 400, 1000], unit: "quests cleared" },
  { id: "skills", name: "Academy", what: "Where your skills are trained.", to: "/skills", color: "#38bdf8", roof: "spire", at: [1, 2], steps: [1, 100, 400, 1000, 2500], unit: "skills" },
  { id: "memory", name: "Memory Archive", what: "What MAVIS remembers about you, shelf by shelf.", to: "/memory", color: "#6366f1", roof: "dome", at: [0, 1], steps: [1, 200, 1000, 3000, 10000], unit: "memories" },
  { id: "journal", name: "Scriptorium", what: "Your journal. The city's history is written here.", to: "/journal", color: "#e879a8", roof: "peak", at: [0, 2], steps: [1, 25, 75, 200, 500], unit: "journal entries" },
  { id: "vault", name: "Vault", what: "The Codex: what must not be lost.", to: "/vault", color: "#94a3b8", roof: "dome", at: [0, 0], steps: [1, 25, 75, 200, 500], unit: "vault entries" },
  { id: "council", name: "Council Chamber", what: "Your council sits here.", to: "/councils", color: "#f43f5e", roof: "dome", at: [2, 0], steps: [1, 5, 15, 30, 60], unit: "council members" },
  { id: "armory", name: "Armory", what: "Everything you carry.", to: "/inventory", color: "#a3a3a3", roof: "flat", at: [3, 1], steps: [1, 10, 30, 75, 150], unit: "items" },
  { id: "allies", name: "Allies' Tavern", what: "The real people in your life. Visit so bonds don't fade.", to: "/allies", color: "#f97316", roof: "peak", at: [2, 2], steps: [1, 5, 10, 25, 50], unit: "allies" },
  { id: "gates", name: "The Gate", what: "Step through to face a boss. The shadows you raise live beyond it.", to: "/gates", color: "#22d3ee", roof: "portal", at: [3, 0], steps: [1, 3, 10, 25, 60], unit: "shadows raised" },
  { id: "health", name: "Healing Spring", what: "Sleep and training. It stays quiet until your body reports in.", to: "/health", color: "#34d399", roof: "dome", at: [3, 2], steps: [1, 7, 30, 90, 365], unit: "days logged" },
  { id: "goals", name: "War Room", what: "Long campaigns are planned on this table.", to: "/goals", color: "#ef4444", roof: "flat", at: [1, 0], steps: [1, 3, 8, 15, 30], unit: "goals" },
  { id: "studio", name: "Broadcast Tower", what: "Nora Vale's studio. Content leaves the city from here.", to: "/content-station", color: "#ec4899", roof: "spire", at: [1, 3], steps: [1, 10, 30, 100, 300], unit: "posts queued" },
  { id: "forge", name: "Forge", what: "Websites, apps and widgets are built here.", to: "/websites", color: "#fb923c", roof: "flat", at: [2, 3], steps: [1, 3, 10, 25, 60], unit: "builds" },
  { id: "personas", name: "Persona Quarter", what: "Where your personas are forged and live.", to: "/personas", color: "#c084fc", roof: "peak", at: [3, 3], steps: [1, 5, 10, 20, 40], unit: "personas" },
  { id: "uplink", name: "Uplink", what: "The bridges to the outside world.", to: "/connections", color: "#facc15", roof: "spire", at: [0, 3], steps: [1, 3, 6, 9, 12], unit: "services" },
];

/** 0 is an empty plot waiting for its first record. A count we could not read is null. */
export const levelFor = (b: Building, count: number | null) => (count === null ? 1 : b.steps.filter((s) => count >= s).length);
export const nextStep = (b: Building, count: number) => b.steps.find((s) => count < s) ?? null;

/** A place the operator approved, pitched by a resident or MAVIS. */
export interface Place { id: string; name: string; kind: string; about: string; proposed_by: string; status: "proposed" | "approved" | "rejected"; level: number }

const KIND_LOOK: Record<string, { roof: Roof; color: string }> = {
  home: { roof: "peak", color: "#fda4af" }, shop: { roof: "flat", color: "#fbbf24" }, hall: { roof: "dome", color: "#818cf8" },
  tower: { roof: "spire", color: "#2dd4bf" }, monument: { roof: "crown", color: "#e2e8f0" },
  garden: { roof: "garden", color: "#4ade80" }, water: { roof: "water", color: "#38bdf8" },
};

/** New districts ring outward from the first 4x4 blocks, so nothing already standing moves. */
export function blockFor(slot: number): [number, number] {
  let n = 4, left = slot;
  while (left >= 2 * n + 1) { left -= 2 * n + 1; n++; }
  return left <= n ? [n, left] : [left - n - 1, n];
}

export const placeBuildings = (places: Place[]): Building[] =>
  places.filter((p) => p.status === "approved").map((p, i) => ({
    id: p.id, name: p.name, what: p.about, to: "", ...(KIND_LOOK[p.kind] ?? KIND_LOOK.hall), at: blockFor(i), steps: [1, 2, 3, 4, 5], unit: "",
  }));

/** Codex Points to found a place (level 1) or raise it to the next level. */
export const PLACE_COST = 100;
export const upgradeCost = (level: number) => PLACE_COST * (level + 1);

export interface Npc { id: string; name: string; role: string; about: string; to: string; color: string }
const ROLE_COLORS: Record<string, string> = { mentor: "#facc15", girlfriend: "#f472b6", companion: "#4ade80", rival: "#f87171", friend: "#60a5fa" };

/** MAVIS and Nora, the public AI voice, are always in town. Retired and duplicate personas are left out. */
export function npcsFrom(rows: Array<{ id: string; name: string; role: string | null; archetype: string | null; is_active: boolean | null }>): Npc[] {
  const seen = new Set(["nora vale", "mavis"]);
  const list: Npc[] = [{ id: "mavis", name: "MAVIS", role: "builder", about: "The mind of the city, building it beside you.", to: "/mavis", color: "#b06cff" }, { id: "nora", name: "Nora Vale", role: "influencer", about: "The public voice of the city. MAVIS writes, Nora posts.", to: "/content-station", color: "#ec4899" }];
  for (const p of rows) {
    const key = p.name.trim().toLowerCase();
    if (p.is_active === false || seen.has(key)) continue;
    seen.add(key);
    list.push({ id: p.id, name: p.name, role: p.role ?? "persona", about: p.archetype ?? "", to: `/personas?chat=${p.id}`, color: ROLE_COLORS[p.role ?? ""] ?? "#a78bfa" });
  }
  return list;
}
