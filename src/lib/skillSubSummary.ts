// What to show next to a skill that has sub-skills. The skill's own percentage is earned by quests (and, for a Beyonder
// sequence, a quarter of its abilities' progress); each sub-skill keeps its own percentage, so an "average" next to the big
// number reads as if the two should match. They do not.
// Beyonder sequences say how many abilities have any progress; other skills say plainly that it is the sub-skills' average.

export interface SubSkill { proficiency?: number | null }

export function subSummary(parent: { category?: string | null; parent_skill_id?: string | null }, subs: SubSkill[]): { label: string; title: string } {
  const n = subs.length;
  const prof = (s: SubSkill) => Number(s.proficiency ?? 0);
  if (parent.category === "Beyonder") {
    if (!parent.parent_skill_id) return { label: `${n} sequence${n === 1 ? "" : "s"}`, title: "The sequences of this pathway. Open it to see each one's own progress." };
    const trained = subs.filter((s) => prof(s) > 0).length;
    return {
      label: `${n} abilit${n === 1 ? "y" : "ies"} · ${trained} with progress`,
      title: "This sequence's percentage is earned by quests, plus a quarter of the progress its abilities earn. Each ability keeps its own percentage, so the numbers will not match.",
    };
  }
  const avg = n ? Math.round(subs.reduce((t, s) => t + prof(s), 0) / n) : 0;
  return { label: `${n} sub · sub-skills avg ${avg}%`, title: "The average of the sub-skills' own percentages. This skill's own percentage is separate." };
}
