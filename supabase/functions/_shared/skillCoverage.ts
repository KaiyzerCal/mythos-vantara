// Which skills are being forgotten? A skill is "neglected" when no open quest trains it and it has not moved in a
// while. Pure and dependency-free so the weekly nudge, the MAVIS read action and the Skills page all use one rule.
// Covers general skills and unlocked Beyonder sequences. Abilities are counted separately (there are over a thousand).

export interface CoverageSkill {
  id: string; name: string; category: string | null; tier: number | null; proficiency: number | null;
  unlocked: boolean | null; parent_skill_id: string | null; energy_type?: string | null;
  last_trained_at?: string | null; updated_at?: string | null; description?: string | null;
}
export interface CoverageQuest { status: string; linked_skill_ids: string[] | null }

export interface NeglectedSkill {
  id: string; name: string; group: string; tier: number; proficiency: number; days_idle: number | null; kind: "general" | "sequence";
  description: string | null; pathway: string | null; // pathway = the Beyonder root name, for sequences
}

const DAY = 86_400_000;
const isCanary = (s: CoverageSkill) => s.name.startsWith("[Smoke]");

export function neglectedSkills(skills: CoverageSkill[], quests: CoverageQuest[], opts: { now?: number; idleDays?: number } = {}): NeglectedSkill[] {
  const now = opts.now ?? Date.now();
  const idleDays = opts.idleDays ?? 21; // matches when an idle limb starts to decay
  const open = new Set<string>();
  for (const q of quests) {
    if (q.status === "completed" || q.status === "failed") continue;
    for (const id of q.linked_skill_ids ?? []) open.add(String(id));
  }
  const byId = new Map(skills.map((s) => [s.id, s]));
  const out: NeglectedSkill[] = [];
  for (const s of skills) {
    if (isCanary(s) || open.has(s.id)) continue;
    const beyonder = s.category === "Beyonder";
    let kind: "general" | "sequence";
    if (!beyonder) kind = "general";
    else {
      // A sequence is a child of a pathway root; an ability is a child of a sequence. Only unlocked, unfinished sequences count.
      const parent = s.parent_skill_id ? byId.get(s.parent_skill_id) : undefined;
      if (!parent || parent.parent_skill_id || !s.unlocked || (s.proficiency ?? 0) >= 100) continue;
      kind = "sequence";
    }
    // last_trained_at only: updated_at moves on any edit (renames, descriptions), so it says nothing about training.
    const last = s.last_trained_at ?? null;
    const idle = last ? Math.floor((now - new Date(last).getTime()) / DAY) : null;
    if (idle !== null && idle < idleDays) continue;
    const parent = s.parent_skill_id ? byId.get(s.parent_skill_id) : undefined;
    out.push({ id: s.id, name: s.name, group: kind === "sequence" ? `Beyonder: ${parent?.name ?? "pathway"}` : (s.category || "General"), tier: s.tier ?? 1, proficiency: s.proficiency ?? 0, days_idle: idle, kind, description: s.description ?? null, pathway: kind === "sequence" ? (parent?.name ?? null) : null });
  }
  // Most progress at risk first: the higher the proficiency, the more there is to lose, then the longest idle.
  return out.sort((a, b) => b.proficiency - a.proficiency || (b.days_idle ?? 9999) - (a.days_idle ?? 9999));
}

export function groupNeglected(list: NeglectedSkill[]): Array<{ group: string; skills: NeglectedSkill[] }> {
  const m = new Map<string, NeglectedSkill[]>();
  for (const s of list) m.set(s.group, [...(m.get(s.group) ?? []), s]);
  return [...m.entries()].map(([group, skills]) => ({ group, skills })).sort((a, b) => b.skills.length - a.skills.length);
}
