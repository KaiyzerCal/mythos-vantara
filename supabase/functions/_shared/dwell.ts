// Pacing for the Black Sun trunk. Two rules, both so the operator has time to live in a sequence before it ends:
//
//   1. A quest that also trains a limb pathway gives the trunk's own sequence HALF its usual gain. (The trunk is added to
//      every limb quest as the primary axis, and that full gain was most of why the trunk raced ahead.)
//   2. A trunk sequence cannot pass 99% until it has been unlocked for MIN_DWELL_DAYS. Heavy quest days cannot skip it.
//      Points that would push it over are not banked; limbs train at full speed the whole time.
//
// If the unlock date cannot be found, nothing is held: a missing date must never trap a sequence at 99%.
export const MIN_DWELL_DAYS = 7;
export const TRUNK_SHARE_ON_LIMB_QUESTS = 0.5;

export function trunkDirectGain(gain: number, touchesLimbs: boolean): number {
  return touchesLimbs ? Math.max(1, Math.round(gain * TRUNK_SHARE_ON_LIMB_QUESTS)) : gain;
}

/** Caps `after` at 99 while the sequence is younger than `days`. `heldUntil` is the day it opens, or null when not held. */
export function holdAtNinetyNine(after: number, unlockedAtIso: string | null | undefined, nowMs = Date.now(), days = MIN_DWELL_DAYS): { value: number; heldUntil: string | null } {
  if (after < 100 || !unlockedAtIso) return { value: after, heldUntil: null };
  const opensAt = new Date(unlockedAtIso).getTime() + days * 86_400_000;
  if (!Number.isFinite(opensAt) || nowMs >= opensAt) return { value: after, heldUntil: null };
  return { value: 99, heldUntil: new Date(opensAt).toISOString().slice(0, 10) };
}

interface SeqRef { id: string; tier?: number | null; parent_skill_id?: string | null }

/**
 * When a trunk sequence was unlocked: tier 1 from its own creation; any other from the completion of the Ascension Ritual
 * of the sequence before it (that ritual is what opens it). Returns null when it cannot be found.
 */
// deno-lint-ignore no-explicit-any
export async function trunkSequenceUnlockedAt(sb: any, userId: string, seq: SeqRef, all: SeqRef[]): Promise<string | null> {
  try {
    const tier = Number(seq.tier ?? 0);
    if (tier <= 1) {
      const { data } = await sb.from("skills").select("created_at").eq("id", seq.id).eq("user_id", userId).maybeSingle();
      return data?.created_at ?? null;
    }
    const prev = all.find((s) => s.parent_skill_id === seq.parent_skill_id && Number(s.tier ?? 0) === tier - 1);
    if (!prev) return null;
    const { data } = await sb.from("quests").select("updated_at").eq("user_id", userId).eq("category", "Ascension Ritual").eq("status", "completed")
      .contains("linked_skill_ids", [prev.id]).order("updated_at", { ascending: false }).limit(1).maybeSingle();
    return data?.updated_at ?? null;
  } catch {
    return null;
  }
}
