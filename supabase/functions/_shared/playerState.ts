// Player stats and states. Stats come from what you have actually trained; states come from how you have actually been
// doing, and change XP. All of it is computed from data the app already has (no wearables needed), and every state is
// designed to reward showing up or soften a bad stretch, never to punish a rough one.

export interface StatSkill { category: string | null; tier: number | null; proficiency: number | null; unlocked?: boolean | null }

// Which skill categories feed which stat. Beyonder pathways feed SENSE (their lore is perception and spirit).
const GROUPS: Record<string, string[]> = {
  STR: ["Combat", "Physical", "Passive"],
  VIT: ["Physical & Mental Resilience", "Chaos Mastery"],
  INT: ["Mental", "Technical", "Strategic Thinking", "Creative", "Adaptability & Problem-Solving"],
  CHA: ["Social Dynamics", "Leadership", "Business"],
  SENSE: ["Metaphysical", "Spiritual", "Meta-Ability", "Beyonder"],
};

export type StatName = keyof typeof GROUPS;

/**
 * A skill's raw points: each tier is worth 100, plus its current percentage. Locked skills count for nothing. A Beyonder
 * sequence's tier is its place on the ladder, not something earned, so only its current percentage counts.
 */
export function skillPoints(s: StatSkill): number {
  if (s.unlocked === false) return 0;
  if (s.category === "Beyonder") return Math.max(0, s.proficiency ?? 0);
  return Math.max(0, ((s.tier ?? 1) - 1) * 100 + (s.proficiency ?? 0));
}

/** Diminishing returns: stat = floor(sqrt(total points)), so breadth and depth both count but nothing runs away. */
export function computeStats(skills: StatSkill[]): Record<StatName, number> {
  const out = {} as Record<StatName, number>;
  for (const [stat, cats] of Object.entries(GROUPS)) {
    const total = skills.filter((s) => s.category && cats.includes(s.category)).reduce((n, s) => n + skillPoints(s), 0);
    out[stat as StatName] = Math.floor(Math.sqrt(total));
  }
  return out;
}

export interface StateInput {
  /** ISO dates (YYYY-MM-DD) of days on which at least one quest was completed, most recent first or any order. */
  completionDays: string[];
  overdueActive: number;
  today: string; // YYYY-MM-DD in the operator's day
}
export interface PlayerState { name: string; effect: string; xp_multiplier: number }

const dayBefore = (d: string, n: number) => new Date(Date.parse(d + "T00:00:00Z") - n * 86_400_000).toISOString().slice(0, 10);

export function currentStreak(completionDays: string[], today: string): number {
  const days = new Set(completionDays);
  // Today need not be done yet: the streak runs through yesterday if today is still open.
  let d = days.has(today) ? today : dayBefore(today, 1);
  let n = 0;
  while (days.has(d)) { n++; d = dayBefore(d, 1); }
  return n;
}

export function computeStates(i: StateInput): { states: PlayerState[]; xp_multiplier: number } {
  const states: PlayerState[] = [];
  const streak = currentStreak(i.completionDays, i.today);
  if (streak >= 5) states.push({ name: "Momentum", effect: `${streak}-day streak: +5% XP`, xp_multiplier: 1.05 });
  // Comeback: three or more quiet days after you had been active. The next completion pays extra; no shame, just a door.
  const last = [...i.completionDays].sort().pop();
  const quiet = last ? Math.floor((Date.parse(i.today) - Date.parse(last)) / 86_400_000) : 0;
  if (last && quiet >= 3) states.push({ name: "Comeback", effect: `${quiet} quiet days: your next completion pays +10% XP`, xp_multiplier: 1.1 });
  if (i.overdueActive >= 8) states.push({ name: "Overextended", effect: `${i.overdueActive} quests past their deadline: -5% XP until some are cleared or dropped`, xp_multiplier: 0.95 });
  const raw = states.reduce((m, s) => m * s.xp_multiplier, 1);
  return { states, xp_multiplier: Math.round(Math.min(1.2, Math.max(0.9, raw)) * 1000) / 1000 };
}
