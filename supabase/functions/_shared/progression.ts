// Quest payout weighting + the digestion gate. Pure functions so they can be unit-tested.
// The numbers here are starting values, meant to be tuned after a few weeks of real use.

/** Highest XP a single quest may pay, by difficulty. Stops one quest from carrying an inflated xp_reward; there is no per-day cap. */
export const XP_CEILING: Record<string, number> = { Easy: 60, Normal: 120, Hard: 250, Extreme: 500, Elite: 750, Impossible: 1000, Legendary: 2500 };

/**
 * Effective XP for a completed quest: the stated reward, held to the difficulty ceiling, scaled down when a multi-step
 * quest is completed part-way (never below half). progress_current of 0 means "not tracked", so it pays in full.
 */
export function weightedXp(
  xpReward: number, difficulty: string, progressCurrent?: unknown, progressTarget?: unknown,
  criteriaDone?: unknown, criteriaTotal?: unknown,
): number {
  const base = Math.max(0, Math.round(Number(xpReward) || 0));
  const level = String(difficulty || "").toLowerCase();
  const ceiling = Object.entries(XP_CEILING).find(([name]) => name.toLowerCase() === level)?.[1] ?? XP_CEILING.Normal;
  const cur = Number(progressCurrent ?? 0);
  const tgt = Number(progressTarget ?? 1);
  const progressFraction = tgt > 1 && cur > 0 && cur < tgt ? Math.max(0.5, cur / tgt) : 1;
  // Ticked "done" conditions take precedence when the operator has been tracking them. Nothing ticked means untracked
  // (pays in full); all ticked is a full payout; some ticked pays that share, never below half.
  const fraction = criteriaFraction(criteriaDone, criteriaTotal) ?? progressFraction;
  return Math.round(Math.min(base, ceiling) * fraction);
}

/** Share of "done" conditions met, or null when tracking is not in use (nothing ticked) or complete. */
export function criteriaFraction(done: unknown, total: unknown): number | null {
  const n = Number(total ?? 0);
  if (!Array.isArray(done) || n <= 0) return null;
  const ticked = done.slice(0, n).filter(Boolean).length;
  if (ticked === 0 || ticked >= n) return null;
  return Math.max(0.5, ticked / n);
}

/** Digestion gate: when on, a Black Sun sequence at 100% waits for an Ascension Ritual before the next one opens. */
export const DIGESTION_GATE_ENABLED = true;

export function ascensionRitualQuest(sequenceId: string, sequenceName: string) {
  return {
    title: `Ascension Ritual: ${sequenceName}`,
    description:
      `You have practised ${sequenceName} to full proficiency. Digest it: act out the role in a real situation, on purpose, ` +
      `and notice what changes. Completing this opens the next sequence.`,
    type: "side",
    difficulty: "Hard",
    xp_reward: 200,
    category: "Ascension Ritual",
    linked_skill_ids: [sequenceId],
    completion_criteria: [
      `Act out the role of ${sequenceName} in a real situation, deliberately`,
      "Write down what you did and what it changed",
      "Do it with intention, not on autopilot",
    ],
  };
}

/** Switch for the rule below: a general skill that hits 100% goes up a tier and its percentage starts again. */
export const SKILL_TIER_PROMOTION = true;

/**
 * Gain applied to a general (non-Beyonder) skill. Returns null when the skill stays under 100%. At or past 100% it
 * returns the next tier and the carried-over percentage (overflow past 100, kept under 100 so one gain never skips two tiers).
 */
export function promoteSkill(before: number, gain: number, tier: unknown): { tier: number; proficiency: number } | null {
  const raw = Number(before || 0) + Number(gain || 0);
  if (raw < 100) return null;
  return { tier: Number(tier ?? 0) + 1, proficiency: Math.min(99, Math.max(0, raw - 100)) };
}

/**
 * Abilities count toward their sequence. When a quest trains an ability, a share of that gain also goes to the sequence
 * the ability belongs to, through the same path a direct gain takes (so the limb gate, the digestion ritual and unlocks
 * all apply). It is added on top and never lowers anything, so existing progress is untouched.
 */
export const ABILITY_PROGRESS_SHARE = 0.25;

export interface AbilityLinkRow { id: string; parent_skill_id: string | null; category: string | null; unlocked?: boolean | null }
export interface SequenceRow { id: string; parent_skill_id: string | null; category: string | null; unlocked?: boolean | null }

/**
 * For the skills a quest trains, the extra proficiency each parent sequence earns from its linked abilities. An ability is
 * a Beyonder skill whose parent is itself a child of a pathway root. Each ability passes up at least 1 point, and one
 * quest never adds more than its own base gain to a single sequence however many of its abilities are linked.
 */
export function abilityDividends(linked: AbilityLinkRow[], parentsById: Map<string, SequenceRow>, gain: number): Map<string, number> {
  const out = new Map<string, number>();
  const per = Math.max(1, Math.round(gain * ABILITY_PROGRESS_SHARE));
  for (const a of linked) {
    if (a.category !== "Beyonder" || !a.parent_skill_id || a.unlocked === false) continue;
    const parent = parentsById.get(a.parent_skill_id);
    if (!parent || parent.category !== "Beyonder" || !parent.parent_skill_id || parent.unlocked === false) continue; // the parent must be a sequence
    out.set(parent.id, Math.min(Math.max(1, gain), (out.get(parent.id) ?? 0) + per));
  }
  return out;
}

/** XP for a day's health entry: a little for logging it, more for a full night. Paid once per date. */
export function healthXp(sleepMinutes: unknown): number {
  const mins = Number(sleepMinutes) || 0;
  if (mins >= 7 * 60) return 40;
  if (mins >= 6 * 60) return 20;
  return 10;
}

/** XP for a day's training, on top of the health entry itself. */
export function workoutXp(workoutMinutes: unknown): number {
  const mins = Number(workoutMinutes) || 0;
  if (mins >= 45) return 40;
  if (mins >= 20) return 20;
  return 0;
}
