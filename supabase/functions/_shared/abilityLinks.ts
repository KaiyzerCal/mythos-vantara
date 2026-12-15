// Abilities earn progress too. A quest that trains a Beyonder sequence also trains the specific ability of that
// sequence it practises, so abilities fill up from real actions instead of sitting at 0%. Picked by word overlap
// between the quest text and each unlocked ability's name and description; no model call, so it adds no latency or cost.

const STOP = new Set(("the a an and or of to in on for with your you my our at by from into as is are be this that it its it's their them they "
  + "then than too very can will just not but about over under out up down more most some any each every one two three week today daily "
  + "make made get got do did does done doing have has had using use used build built complete finish start run set write read plan").split(/\s+/));

export function tokens(text: string): Set<string> {
  const out = new Set<string>();
  for (const w of text.toLowerCase().replace(/[^a-z0-9\s-]/g, " ").split(/[\s-]+/)) {
    if (w.length < 4 || STOP.has(w)) continue;
    out.add(w.replace(/(ing|ed|es|s)$/, ""));
  }
  return out;
}

export interface AbilityRow { id: string; name: string; description: string | null; parent_skill_id: string }

/** One best ability per sequence, only when at least `minOverlap` meaningful words match. Pure; unit tested. */
export function pickAbilityLinks(questText: string, abilities: AbilityRow[], opts: { minOverlap?: number; maxTotal?: number } = {}): string[] {
  const minOverlap = opts.minOverlap ?? 2;
  const maxTotal = opts.maxTotal ?? 3;
  const q = tokens(questText);
  const bestBySeq = new Map<string, { id: string; score: number }>();
  for (const a of abilities) {
    const at = tokens(`${a.name} ${a.name} ${a.description ?? ""}`); // the name counts double
    let score = 0;
    for (const t of at) if (q.has(t)) score++;
    if (score < minOverlap) continue;
    const cur = bestBySeq.get(a.parent_skill_id);
    if (!cur || score > cur.score) bestBySeq.set(a.parent_skill_id, { id: a.id, score });
  }
  return [...bestBySeq.values()].sort((x, y) => y.score - x.score).slice(0, maxTotal).map((x) => x.id);
}

// deno-lint-ignore no-explicit-any
export async function abilityLinkIds(sb: any, userId: string, linkedSkillIds: string[], questText: string): Promise<string[]> {
  if (linkedSkillIds.length === 0) return [];
  const { data: linked } = await sb.from("skills").select("id, parent_skill_id, category").eq("user_id", userId).in("id", linkedSkillIds);
  const beyond = ((linked ?? []) as Array<{ id: string; parent_skill_id: string | null; category: string | null }>).filter((s) => s.category === "Beyonder" && s.parent_skill_id);
  if (beyond.length === 0) return [];
  // A sequence is a child of a root; an ability is a child of a sequence.
  const { data: parents } = await sb.from("skills").select("id, parent_skill_id").eq("user_id", userId).in("id", beyond.map((s) => s.parent_skill_id));
  const rootChildren = new Set(((parents ?? []) as Array<{ id: string; parent_skill_id: string | null }>).filter((p) => !p.parent_skill_id).map((p) => p.id));
  const seqIds = beyond.filter((s) => s.parent_skill_id && rootChildren.has(s.parent_skill_id)).map((s) => s.id);
  if (seqIds.length === 0) return [];
  const { data: abilities } = await sb.from("skills").select("id, name, description, parent_skill_id")
    .eq("user_id", userId).eq("category", "Beyonder").eq("unlocked", true).in("parent_skill_id", seqIds);
  const already = new Set(linkedSkillIds);
  return pickAbilityLinks(questText, (abilities ?? []) as AbilityRow[]).filter((id) => !already.has(id));
}
