// Skill chains, planned from structure instead of asking a model to sort every skill at once.
// A Beyonder pathway already is a chain: its sequences from Seq.9 up to Seq.0. Those are built directly (no model call, same
// result every time, locked sequences included as the road ahead). The model is only asked to group general skills, and
// abilities (over a thousand) are left out of chains entirely.

export interface ChainSkill { id: string; name: string; category: string | null; tier: number | null; parent_skill_id: string | null; proficiency?: number | null }
export interface LadderPlan { title: string; description: string; category: string; skillIds: string[] }

const isCanary = (s: ChainSkill) => s.name.startsWith("[Smoke]");

/** One chain per Beyonder pathway with at least two sequences, ordered Seq.9 first. Skips pathways that already have one. */
export function planLadders(skills: ChainSkill[], existingTitles: Set<string> = new Set()): LadderPlan[] {
  const bey = skills.filter((s) => s.category === "Beyonder");
  const roots = bey.filter((s) => !s.parent_skill_id);
  const out: LadderPlan[] = [];
  for (const root of roots) {
    const seqs = bey.filter((s) => s.parent_skill_id === root.id).sort((a, b) => Number(a.tier ?? 0) - Number(b.tier ?? 0));
    const title = `${root.name} pathway`;
    if (seqs.length < 2 || existingTitles.has(title)) continue;
    out.push({
      title,
      description: `The ${root.name} sequences in order, from ${seqs[0].name} to ${seqs[seqs.length - 1].name}.`,
      category: "Beyonder",
      skillIds: seqs.map((s) => s.id),
    });
  }
  return out;
}

/** General skills worth sending to the model: not Beyonder, not the canary, not already in a chain. */
export function generalCandidates(skills: ChainSkill[], alreadyChained: Set<string> = new Set()): ChainSkill[] {
  return skills.filter((s) => s.category !== "Beyonder" && !s.parent_skill_id && !isCanary(s) && !alreadyChained.has(s.id));
}
