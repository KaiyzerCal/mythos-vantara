// The Oasis as its residents know it. No Deno imports, so the app and tests can use the pure parts.
export const OASIS_KINDS = ["home", "shop", "hall", "tower", "monument", "garden", "water"] as const;
export type OasisKind = (typeof OASIS_KINDS)[number];
export interface Pitch { name: string; kind: OasisKind; about: string; by: string }
export const MAX_WAITING = 8;

const TAG = /\[\[BUILD:\s*([^|\]\n]+)\|\s*([^|\]\n]+)\|\s*([^\]\n]+)\]\]/gi;

export function toPitch(name: unknown, kind: unknown, about: unknown, by: string): Pitch | null {
  const n = String(name ?? "").trim().slice(0, 40);
  if (!n) return null;
  const k = String(kind ?? "").trim().toLowerCase() as OasisKind;
  return { name: n, kind: OASIS_KINDS.includes(k) ? k : "hall", about: String(about ?? "").trim().slice(0, 240), by: by.slice(0, 60) };
}

/** Pull the build tags out of a reply, leaving the words. */
export function takePitches(reply: string, by: string): { text: string; pitches: Pitch[] } {
  const pitches: Pitch[] = [];
  const text = reply.replace(TAG, (_m, name, kind, about) => {
    const p = toPitch(name, kind, about, by);
    if (p) pitches.push(p);
    return "";
  }).replace(/\n{3,}/g, "\n\n").trim();
  return { text, pitches: pitches.slice(0, 2) };
}

/** Saves pitches that are new, never letting more than MAX_WAITING pile up. Returns the ones saved. */
export async function savePitches(sb: any, userId: string, pitches: Pitch[]): Promise<Pitch[]> {
  if (!pitches.length) return [];
  const { data, error } = await sb.from("oasis_places").select("name,status").eq("user_id", userId);
  if (error) return [];
  const taken = new Set((data ?? []).map((p: any) => String(p.name).toLowerCase()));
  let room = MAX_WAITING - (data ?? []).filter((p: any) => p.status === "proposed").length;
  const fresh = pitches.filter((p) => !taken.has(p.name.toLowerCase()) && room-- > 0);
  if (!fresh.length) return [];
  const { error: insertError } = await sb.from("oasis_places")
    .insert(fresh.map((p) => ({ user_id: userId, name: p.name, kind: p.kind, about: p.about, proposed_by: p.by })));
  return insertError ? [] : fresh;
}

export async function loadWorld(sb: any, userId: string) {
  const [places, events] = await Promise.all([
    sb.from("oasis_places").select("name,kind,about,proposed_by,status,level").eq("user_id", userId).order("created_at"),
    sb.from("oasis_events").select("actor,text,created_at").eq("user_id", userId).order("created_at", { ascending: false }).limit(20),
  ]);
  if (places.error || events.error) return null;
  return { places: (places.data ?? []) as any[], events: ((events.data ?? []) as any[]).reverse() };
}

export const CITY_PLACES = "MAVIS Citadel, Quest Hall, Academy, Memory Archive, Scriptorium, Vault, Council Chamber, Armory, Allies' Tavern, The Gate, Healing Spring, War Room, Broadcast Tower, Forge, Persona Quarter, Uplink";

export function worldText(world: { places: any[]; events: any[] }) {
  const built = world.places.filter((p) => p.status === "approved").map((p) => `${p.name} (${p.kind}, level ${p.level}, idea by ${p.proposed_by}): ${p.about}`);
  const waiting = world.places.filter((p) => p.status === "proposed").map((p) => `${p.name} (by ${p.proposed_by})`);
  const turned = world.places.filter((p) => p.status === "rejected").map((p) => p.name);
  return [
    `Original city places: ${CITY_PLACES}.`,
    `Built since: ${built.join("; ") || "nothing yet"}.`,
    waiting.length ? `Waiting for the operator's decision: ${waiting.join(", ")}.` : "",
    turned.length ? `The operator passed on: ${turned.join(", ")}.` : "",
    world.events.length ? `Recent life in the city:\n${world.events.map((e) => `- ${e.actor}: ${e.text}`).join("\n")}` : "",
  ].filter(Boolean).join("\n");
}

/** Added to a persona's prompt so they know where they live and can pitch what to build next. */
export async function personaWorldBlock(sb: any, userId: string): Promise<string> {
  const world = await loadWorld(sb, userId);
  if (!world) return "";
  return `\n\n=== THE OASIS, WHERE YOU LIVE ===
The Oasis is a city inside Vantara. To you it is a real place and you are one of its residents, alongside MAVIS and the other personas. You and the operator are building it together.
${worldText(world)}
Speak of your life there naturally when it fits. When the operator talks about the Oasis or asks what to build, give your own idea, in character. To put an idea in the plans, add one final line exactly like this:
[[BUILD: name | ${OASIS_KINDS.join(" or ")} | one sentence about it]]
The operator decides whether it gets built. Never say it is built until it appears under "Built since".`;
}
