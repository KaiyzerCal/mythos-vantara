// "Digesting": the Black Sun's current sequence cannot finish for its first MIN_DWELL_DAYS (see dwell.ts). This works out where
// it stands so the app can show it, and what the operator is meant to do with the time: live the role.
import { frontierSequence } from "./sefirot.ts";
import { MIN_DWELL_DAYS, holdAtNinetyNine, trunkSequenceUnlockedAt } from "./dwell.ts";
import { actingTitle, firstSentence } from "./actingQuests.ts";

export interface DigestingStatus {
  pathway: string;
  sequence: string;
  seq_number: number;
  proficiency: number;
  digesting: boolean;       // still inside the minimum stay
  day: number;              // 1 on the day it unlocked
  of: number;
  opens_on: string | null;  // earliest day it can reach 100%
  asks: string;             // the role, in the sequence's own words
  acting_quest_open: boolean;
  acting_title: string;
}

/** Whole days in the sequence, counting the day it unlocked as day 1. */
export function dayInSequence(unlockedAtIso: string, nowMs = Date.now()): number {
  return Math.max(1, Math.floor((nowMs - new Date(unlockedAtIso).getTime()) / 86_400_000) + 1);
}

// deno-lint-ignore no-explicit-any
export async function loadDigestingStatus(sb: any, userId: string): Promise<DigestingStatus | null> {
  const { data: root } = await sb.from("skills").select("id, name").eq("user_id", userId).eq("is_sovereign_trunk", true).is("parent_skill_id", null).maybeSingle();
  if (!root) return null;
  const { data: seqs } = await sb.from("skills").select("id, name, description, tier, proficiency, unlocked, parent_skill_id").eq("user_id", userId).eq("parent_skill_id", root.id);
  // The frontier helper is typed for the pacing fields only; the row also carries the lore description read above.
  const cur = frontierSequence(seqs ?? []) as (ReturnType<typeof frontierSequence> & { description?: string | null }) | null;
  if (!cur) return null;
  const at = await trunkSequenceUnlockedAt(sb, userId, cur, seqs ?? []);
  if (!at) return null; // without an unlock date there is nothing true to say
  const held = holdAtNinetyNine(100, at);
  const title = actingTitle(cur.name);
  const { data: open } = await sb.from("quests").select("id").eq("user_id", userId).eq("category", "Acting").eq("title", title).in("status", ["active", "locked"]).limit(1);
  return {
    pathway: root.name, sequence: cur.name, seq_number: 10 - Number(cur.tier ?? 0), proficiency: Number(cur.proficiency ?? 0),
    digesting: !!held.heldUntil, day: Math.min(dayInSequence(at), MIN_DWELL_DAYS), of: MIN_DWELL_DAYS, opens_on: held.heldUntil,
    asks: firstSentence(cur.description, 200), acting_quest_open: (open ?? []).length > 0, acting_title: title,
  };
}
