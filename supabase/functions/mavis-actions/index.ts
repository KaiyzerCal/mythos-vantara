import { abilityLinkIds } from "../_shared/abilityLinks.ts";
import { savePitches, toPitch } from "../_shared/oasis.ts";
import { loadTitles } from "../_shared/titles.ts";
import { buildProgressSummary } from "../_shared/progressSummary.ts";
import { loadNeglected } from "../_shared/skillCoverageLoad.ts";
import { avatarPostNeedsApproval, DEFAULT_TIERS, isTier } from "../_shared/autonomyTiers.ts";
import { loadBalance } from "../_shared/balanceReportLoad.ts";
import { commitmentQuest, summarizeCommitments, COMMITMENT_CATEGORY, type CommitmentQuest } from "../_shared/commitments.ts";
import { ACTING_CATEGORY, ACTING_TAPER_WINDOW_HOURS, isActingQuest, planActing, taperMultiplier, taperNote, topUpCount } from "../_shared/actingQuests.ts";
import { loadDigestingStatus } from "../_shared/digestingStatus.ts";
import { loadActingPlanInput } from "../_shared/actingQuestsLoad.ts";
import { MIN_DWELL_DAYS, deepenAbilities, holdAtNinetyNine, trunkDirectGain, trunkSequenceUnlockedAt } from "../_shared/dwell.ts";
import { FOCUS_NOTE_TITLE, cleanFocusRequest, readFocus, renderFocus } from "../_shared/focusLimbs.ts";
import { METRICS_NOTE_TITLE, readMetrics, renderMetrics, upsertReading } from "../_shared/outcomeMetrics.ts";
import { collectEvidence, applyEvidenceBonus, describeEvidence, type EvidenceItem } from "../_shared/evidence.ts";
import { parseDeadline } from "../_shared/questDeadline.ts";
import { loadPlayerState } from "../_shared/playerStateLoad.ts";
import { readSystemSettings } from "../_shared/systemQuests.ts";
import { weightedXp, DIGESTION_GATE_ENABLED, ascensionRitualQuest, SKILL_TIER_PROMOTION, promoteSkill, abilityDividends, healthXp, workoutXp } from "../_shared/progression.ts";
import { keepForUndo } from "../_shared/undo.ts";
import { operatorServe } from "../_shared/guard.ts";
import { deployMicrosite } from "../_shared/cloudflarePages.ts";
import { manifestStore, micrositeProject, pagesDeps } from "../_shared/hosting.ts";
import { extractHtml, PAGE_PROMPT } from "../_shared/deployPage.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { callWithFallback } from "../_shared/providers.ts";
import { buildTsQuery, extractTerms } from "../_shared/entrySearch.ts";
import { searchAppData, resolveScope, SEARCHABLE_KEYS } from "../_shared/appSearch.ts";
import { reembedRow } from "../_shared/reembedRow.ts";
import { embedText } from "../_shared/embedding.ts";
import { suggestSkillLinks } from "../_shared/skillLinker.ts";
import { resolveSkillRefs } from "../_shared/skillRefs.ts";
import { getTavilyKey } from "../_shared/tavilyKey.ts";
import { viaComposio, composioHandles } from "../_shared/googleViaComposio.ts";
import { routeAction, needsTap, TASK_ACTIONS } from "../_shared/actionRoutes.ts";
import {
  planSefirot, payConvergence, releaseSaturatedLimbs, pathwayRoot, applyYield, focusGroupCount, isAscensionRitual,
  isGatedLimbSequence, limbMayAdvance, dilutionWarning, withPrimaryAxis, capForLocked, parseBodyMapping, BODY_MAPPING_PROMPT, rebuildPlan, splitLimbLinks, limbProposalNote, activeTrunkSequence, swapRootsForFrontier, LIMB_CONFIRMATION_REQUIRED, limbLabels, type SefSkill, type LimbProposal,
} from "../_shared/sefirot.ts";

type MavisAction = {
  type: string;
  params: Record<string, unknown>;
  // Set by the request handler: the caller's Authorization header, and whether the operator approved (their own login, or a
  // server caller relaying their tap).
  auth?: string;
  approved?: boolean;
};

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

// ── Helpers ────────────────────────────────────────────────
function serializeError(error: unknown) {
  if (error instanceof Error) return { name: error.name, message: error.message, stack: error.stack };
  if (error && typeof error === "object") return JSON.parse(JSON.stringify(error, Object.getOwnPropertyNames(error)));
  return { message: String(error) };
}

function asStringArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((i): i is string => typeof i === "string");
  if (typeof value === "string") return value.split(",").map((p) => p.trim()).filter(Boolean);
  return [];
}

async function logActivity(sb: any, userId: string, eventType: string, description: string, xpAmount: number) {
  await sb.from("activity_log").insert({ user_id: userId, event_type: eventType, description, xp_amount: xpAmount });
}

// Mirrors src/types/rpg.ts getRankForLevel — keep the thresholds in sync.
function rankForLevel(level: number): string {
  if (level >= 100) return "Sovereign";
  if (level >= 90) return "SSS";
  if (level >= 80) return "SS";
  if (level >= 70) return "S";
  if (level >= 60) return "A";
  if (level >= 50) return "B";
  if (level >= 40) return "C";
  if (level >= 30) return "D";
  if (level >= 20) return "E";
  return "F";
}

async function awardXP(sb: any, userId: string, amount: number) {
  const { data: profile } = await sb.from("profiles").select("xp, xp_to_next_level, level, operator_xp, operator_level").eq("id", userId).single();
  if (!profile) return;

  let xp: number = Number(profile.xp || 0) + amount;
  let level: number = Number(profile.level || 1);
  let threshold: number = Number(profile.xp_to_next_level || 500);

  // Same formula as the client (calculateXPForLevel): the threshold stored
  // after a level-up is the cost of the NEXT level, i.e. level + 1.
  while (xp >= threshold) {
    xp -= threshold;
    level++;
    threshold = Math.floor(200 * Math.pow(level + 1, 1.45));
  }

  await sb.from("profiles").update({
    xp,
    level,
    rank: rankForLevel(level),
    xp_to_next_level: threshold,
    operator_xp: Number(profile.operator_xp || 0) + amount,
  }).eq("id", userId);
}

// Credits a named wallet in the `currencies` table (find-or-create — a
// first-ever Codex Points reward shouldn't require the operator to have
// pre-created the currency row via the Store's "Add currency" UI first).
// Mirrors useDataHooks.ts's client-side `spend`, but adding instead of
// subtracting, and server-side so it also covers quest completions that
// never touch the browser (chat/voice/Telegram/persona/cron).
async function creditCurrency(sb: any, userId: string, name: string, amount: number, icon = "📜") {
  if (amount <= 0) return;
  const { data: row } = await sb.from("currencies").select("id, amount").eq("user_id", userId).ilike("name", name).maybeSingle();
  if (row) {
    await sb.from("currencies").update({ amount: Number(row.amount || 0) + amount }).eq("id", row.id);
  } else {
    await sb.from("currencies").insert({ user_id: userId, name, amount, icon });
  }
}

// Same formula FeaturePages.tsx's handleComplete used to compute client-side
// before quest completion moved server-side — restored here so harder
// quests still teach skills faster, now from the one place that awards it.
const DIFFICULTY_MULTIPLIER: Record<string, number> = { Easy: 1, Normal: 2, Hard: 3, Extreme: 5, Elite: 6, Impossible: 8, Legendary: 12 };
function computeProficiencyGain(xpReward: number, difficulty: string): number {
  const mult = DIFFICULTY_MULTIPLIER[difficulty] ?? 2;
  const xpScale = Math.max(1, Math.floor(xpReward / 50));
  return Math.min(15, Math.max(2, xpScale * mult));
}

// Completing a quest advances every skill it's linked to. A skill that
// reaches 100 is "mastered" — any skill gated on it (prerequisites
// contains its id) unlocks, which is how tier-gated trees (e.g. the
// Beyonder pathway/sequence skills) advance from repeated quest completion.
async function bumpLinkedSkillProficiency(
  sb: any, userId: string, skillIds: string[], xpReward: number, difficulty: string,
  quest: { category?: unknown; title?: unknown; description?: unknown } = {},
): Promise<Record<string, unknown> | null> {
  if (skillIds.length === 0) return null;
  // Sefirot Anchor Protocol: auxiliary pathways feed the Black Sun trunk, a quest spread over too many unrelated
  // pathways loses yield, and a saturated limb waits at the gate. See _shared/sefirot.ts.
  const plan = await planSefirot(sb, userId, skillIds);
  const ritual = isAscensionRitual(quest);
  const baseGain = computeProficiencyGain(xpReward, difficulty);
  const gain = applyYield(baseGain, !!plan?.fragmented);
  const log = (type: string, text: string) => logActivity(sb, userId, type, text, 0);
  if (plan?.fragmented) {
    await logActivity(sb, userId, "debuff_applied", `Debuff: Fragmented Focus -15% Digestion Yield (${focusGroupCount(plan.auxRoots)} unrelated pathways on one quest)`, 0);
  }
  const { data: skills } = await sb.from("skills").select("id, name, proficiency, tier, parent_skill_id, unlocked, category").in("id", skillIds).eq("user_id", userId);
  const auxGains = new Map<string, number>(); // auxiliary pathway id -> proficiency just earned
  const trunkRoots = new Set<string>();
  let trunkReached: SefSkill | null = null;
  const gated: string[] = [];
  const readyToDigest: SefSkill[] = [];
  // An Ascension Ritual opens the next sequence of every linked sequence already at 100%, whatever its own gain this time.
  const ritualOpened: string[] = [];
  const ritualOpenedNothing: string[] = [];
  if (ritual) {
    for (const skill of skills || []) {
      if (Number(skill.proficiency || 0) < 100) continue;
      const { data: next } = await sb.from("skills").select("id, name").eq("user_id", userId).eq("unlocked", false).contains("prerequisites", [skill.id]);
      for (const u of next || []) {
        await sb.from("skills").update({ unlocked: true, updated_at: new Date().toISOString() }).eq("id", u.id).eq("user_id", userId);
        await logActivity(sb, userId, "skill_created", `${u.name} unlocked (digested ${skill.name} through the Ascension Ritual)`, 0);
        ritualOpened.push(u.name);
      }
      // Say so out loud when a ritual opens nothing: it used to complete and pay out in silence, so a broken prerequisite
      // chain looked like success. The last sequence (tier 10) has nothing after it, so that is not a fault.
      if ((next || []).length === 0 && Number(skill.tier ?? 0) < 10) {
        ritualOpenedNothing.push(skill.name);
        await logActivity(sb, userId, "skill_up", `Ascension Ritual completed for ${skill.name}, but no next sequence was opened - its next sequence is not linked to it (missing prerequisite)`, 0);
      }
    }
  }
  // Abilities count toward their sequence: a share of each linked ability's gain also goes to the sequence it belongs to,
  // through this same loop so the limb gate, the digestion ritual and unlocks apply to it exactly as to a direct gain.
  const directIds = new Set<string>((skills || []).map((s: any) => s.id));
  const dividendFor = new Map<string, number>();
  let loopSkills: any[] = skills || [];
  const abilityRows = (skills || []).filter((s: any) => s.category === "Beyonder" && s.parent_skill_id);
  if (abilityRows.length > 0) {
    const parentIds = [...new Set<string>(abilityRows.map((s: any) => s.parent_skill_id))];
    const { data: parentRows } = await sb.from("skills").select("id, name, proficiency, tier, parent_skill_id, unlocked, category").in("id", parentIds).eq("user_id", userId);
    const parentsById = new Map<string, any>((parentRows || []).map((p: any) => [p.id, p]));
    for (const [pid, extra] of abilityDividends(abilityRows, parentsById, gain)) {
      dividendFor.set(pid, extra);
      if (!directIds.has(pid) && parentsById.get(pid)) loopSkills = [...loopSkills, parentsById.get(pid)];
    }
  }
  // Pacing (see _shared/dwell.ts): a trunk sequence cannot pass 99% until it has been unlocked MIN_DWELL_DAYS. Not applied to the
  // Ascension Ritual itself, and never when the unlock date is unknown.
  // `raw` is where the sequence would land with no cap; anything over 99% goes into its abilities while it is held.
  const dwell = async (seq: any, raw: number): Promise<number> => {
    if (raw < 100 || ritual || !plan?.trunk) return Math.min(100, raw);
    const at = await trunkSequenceUnlockedAt(sb, userId, seq, plan.all);
    const h = holdAtNinetyNine(100, at);
    if (!h.heldUntil) return Math.min(100, raw);
    const deepened = await deepenAbilities(sb, userId, seq.id, plan.all, Math.max(0, raw - 99));
    const extra = deepened.length ? ` The extra points went into its abilities: ${deepened.map((d) => `${d.name} ${d.from}% -> ${d.to}%`).join(", ")}.` : "";
    await log("skill_up", `${seq.name} is digesting: it holds at 99% until ${h.heldUntil} (${MIN_DWELL_DAYS} days in a sequence). Limb pathways keep training at full speed.${extra}`);
    return 99;
  };
  const touchesLimbs = !!plan && plan.auxRoots.length > 0;
  await Promise.all(loopSkills.map(async (skill: any) => {
    const before = Number(skill.proficiency || 0);
    // The trunk's own sequence earns half when the same quest also trains a limb pathway.
    const isTrunkSeq = !!plan?.trunk && skill.parent_skill_id === plan.trunk.id;
    const direct = isTrunkSeq ? trunkDirectGain(gain, touchesLimbs) : gain;
    const g = (directIds.has(skill.id) ? direct : 0) + (dividendFor.get(skill.id) ?? 0);
    const fromAbilitiesOnly = !directIds.has(skill.id);
    // A general (non-Beyonder) skill that reaches 100% moves up a tier and starts over, carrying any overflow.
    // Beyonder sequences keep their own rules (digestion ritual, limb gate). See promoteSkill in _shared/progression.ts.
    const promotion = skill.category !== "Beyonder" && SKILL_TIER_PROMOTION ? promoteSkill(before, g, skill.tier) : null;
    let after = promotion ? 100 : Math.max(before, capForLocked(Math.min(100, before + g), skill.unlocked, skill.category === "Beyonder"));
    if (isTrunkSeq && after >= 100) after = Math.max(before, await dwell(skill, before + g));
    if (plan) {
      const root = pathwayRoot(skill.id, plan.byId);
      if (root && root.id !== plan.trunk!.id) auxGains.set(root.id, Math.max(auxGains.get(root.id) ?? 0, after - before));
      else if (root) trunkRoots.add(skill.id);
    }
    if (after === before && !promotion) return;
    await sb.from("skills").update(promotion
      ? { tier: promotion.tier, proficiency: promotion.proficiency, updated_at: new Date().toISOString() }
      : { proficiency: after, updated_at: new Date().toISOString() }).eq("id", skill.id).eq("user_id", userId);
    // Convergence runs after every direct gain; keep its shared tree current even below mastery.
    const inTree = plan?.byId.get(skill.id);
    if (inTree) inTree.proficiency = after;
    // "skill_up" matches the existing ActivityLogPage.tsx event vocabulary
    // (Zap icon, "Skill Up" label) rather than introducing a new unmapped type.
    await logActivity(sb, userId, "skill_up", promotion
      ? `${skill.name} reached 100% - Tier ${Number(skill.tier ?? 0)} -> Tier ${promotion.tier}, now ${promotion.proficiency}%`
      : `${skill.name} proficiency: ${before}% -> ${after}%${fromAbilitiesOnly ? " (from its abilities)" : dividendFor.has(skill.id) ? " (includes its abilities)" : ""}`, 0);

    if (after >= 100) {
      // Limb saturation: an auxiliary sequence at 100% only unlocks its next sequence once the trunk has reached
      // the same tier (equilibrium) or this quest is an Ascension Ritual.
      if (plan && inTree && isGatedLimbSequence(inTree, plan)) {
        const trunkSeqs = plan.all.filter((t) => t.parent_skill_id === plan.trunk!.id);
        if (!limbMayAdvance(Number(inTree.tier ?? skill.tier ?? 0), trunkSeqs, ritual)) {
          gated.push(skill.name);
          await logActivity(sb, userId, "skill_up", `${skill.name} reached Limb Saturation - it waits for the Black Sun to reach the same tier, or an Ascension Ritual`, 0);
          return;
        }
      }
      // Digestion: a Black Sun sequence at full proficiency is practised, not yet digested. The next sequence opens
      // with an Ascension Ritual, which is offered as a quest the moment this one is ready.
      if (DIGESTION_GATE_ENABLED && plan && inTree && inTree.parent_skill_id === plan.trunk!.id && !ritual) {
        readyToDigest.push(inTree);
        return;
      }
      if (plan && inTree && inTree.parent_skill_id === plan.trunk!.id) trunkReached = inTree;
      const { data: unlockable } = await sb.from("skills").select("id, name")
        .eq("user_id", userId).eq("unlocked", false).contains("prerequisites", [skill.id]);
      for (const u of unlockable || []) {
        await sb.from("skills").update({ unlocked: true, updated_at: new Date().toISOString() }).eq("id", u.id).eq("user_id", userId);
        // "skill_created" is the existing event type for a skill becoming
        // available — ActivityLogPage.tsx already labels it "Skill Unlocked".
        await logActivity(sb, userId, "skill_created", `${u.name} unlocked (mastered ${skill.name})`, 0);
      }
    }
  }));
  // Sovereign convergence: a small share of each auxiliary gain also flows into the Black Sun's active sequence, but ONLY on a
  // quest that targets the trunk on purpose (a trunk skill is linked). A limb-only quest, and every acting quest, feeds the
  // limb and nothing else: a quest advances what it is about.
  const feedsTrunk = !isActingQuest(quest) && trunkRoots.size > 0;
  const conv = feedsTrunk
    ? await payConvergence(sb, userId, plan, auxGains, log, dwell)
    : { dividend: 0, into: null as string | null, reachedHundred: null as SefSkill | null };
  if (conv.reachedHundred && DIGESTION_GATE_ENABLED && !ritual) {
    // Convergence filled the trunk sequence: same rule, it waits for the ritual.
    readyToDigest.push(conv.reachedHundred);
    conv.reachedHundred = null as any;
  }
  for (const seq of readyToDigest) {
    try {
      await logActivity(sb, userId, "skill_up", `${seq.name} is ready to digest - complete its Ascension Ritual to open the next sequence`, 0);
      await executeAction(sb, userId, { type: "create_quest", params: ascensionRitualQuest(seq.id, seq.name) } as MavisAction);
    } catch (err) {
      console.warn("[digestion] ritual quest creation failed:", err instanceof Error ? err.message : err);
    }
  }
  if (conv.reachedHundred) {
    trunkReached = conv.reachedHundred;
    const { data: unlockable } = await sb.from("skills").select("id, name")
      .eq("user_id", userId).eq("unlocked", false).contains("prerequisites", [conv.reachedHundred.id]);
    for (const u of unlockable || []) {
      await sb.from("skills").update({ unlocked: true, updated_at: new Date().toISOString() }).eq("id", u.id).eq("user_id", userId);
      await logActivity(sb, userId, "skill_created", `${u.name} unlocked (mastered ${conv.reachedHundred.name})`, 0);
    }
  }
  const released = trunkReached ? await releaseSaturatedLimbs(sb, userId, plan, trunkReached, log) : [];
  if (!plan || (auxGains.size === 0 && !plan.fragmented && gated.length === 0 && readyToDigest.length === 0 && ritualOpened.length === 0 && ritualOpenedNothing.length === 0)) return null;
  return {
    ritual_opened: ritualOpened.length ? ritualOpened : undefined,
    ritual_opened_nothing: ritualOpenedNothing.length ? ritualOpenedNothing : undefined,
    ready_to_digest: readyToDigest.length ? readyToDigest.map((r) => r.name) : undefined,
    convergence_into: conv.into, convergence_points: conv.dividend,
    fragmented_focus: plan.fragmented, limb_saturated: gated, limbs_released: released,
  };
}

// Every reward a quest can carry besides XP and linked-skill proficiency
// (both already handled above) — linked stat/energy via real_world_mapping,
// codex points, buff/debuff logging, and loot drops. This existed only in
// FeaturePages.tsx's client-side handleComplete, so a quest MAVIS completed
// through chat/voice/Telegram/persona (all go through complete_quest here,
// never through that client handler) silently skipped every one of these —
// the "stat:STR +1" badge on the quest card was real only if the operator
// clicked Complete in the UI themselves. Same formulas as that client code
// so a quest pays out identically regardless of who completes it.
async function applyQuestCompletionRewards(sb: any, userId: string, quest: Record<string, any>) {
  const mult = DIFFICULTY_MULTIPLIER[String(quest.difficulty || "Normal")] ?? 2;
  const xpScale = Math.max(1, Math.floor(Number(quest.xp_reward || 0) / 50));
  const mapping = String(quest.real_world_mapping || "");

  if (mapping.startsWith("stat:")) {
    const statKey = mapping.slice("stat:".length).toLowerCase();
    const statDbKey = `stat_${statKey}`;
    const { data: profile } = await sb.from("profiles").select(statDbKey).eq("id", userId).maybeSingle();
    const currentVal = profile?.[statDbKey];
    if (typeof currentVal === "number") {
      const gain = Math.min(5, mult);
      await sb.from("profiles").update({ [statDbKey]: currentVal + gain }).eq("id", userId);
      await logActivity(sb, userId, "stat_xp", `${statKey.toUpperCase()} +${gain} from quest: ${quest.title ?? "untitled"}`, gain);
    }
  }

  if (mapping.startsWith("energy:")) {
    const energyId = mapping.slice("energy:".length);
    const { data: energy } = await sb.from("energy_systems").select("id, type, current_value, max_value, status").eq("id", energyId).eq("user_id", userId).maybeSingle();
    if (energy) {
      const gain = Math.min(10, Math.max(2, xpScale * mult));
      const newVal = Math.min(Number(energy.max_value), Number(energy.current_value) + gain);
      const pct = (newVal / Number(energy.max_value)) * 100;
      const newStatus = pct >= 100 ? "perfect" : pct >= 90 ? "mastered" : pct >= 70 ? "advanced" : energy.status;
      await sb.from("energy_systems").update({ current_value: newVal, status: newStatus }).eq("id", energyId).eq("user_id", userId);
      await logActivity(sb, userId, "energy_xp", `${energy.type} +${gain} from quest`, gain);
    }
  }

  // Was crediting profiles.codex_integrity — a capped 0-100 flavor stat
  // (system sync/health), unrelated to the spendable "Codex Points" wallet
  // the Store actually charges against (currencies table, see AlliesAndStore
  // .tsx's StorePage). A quest's codex_points_reward silently did nothing
  // useful: it nudged a stat most operators never look at, while the
  // currency the Shop reads from never moved. Fixed to credit the real
  // wallet instead, via the same creditCurrency() the Shop's own "Buy" flow
  // and inventory sell-back are built on.
  const codexPoints = Number(quest.codex_points_reward || 0);
  if (codexPoints > 0) {
    await creditCurrency(sb, userId, "Codex Points", codexPoints);
    await logActivity(sb, userId, "codex_points", `+${codexPoints} Codex Points from quest`, codexPoints);
  }

  for (const buff of (Array.isArray(quest.buff_effects) ? quest.buff_effects : []) as any[]) {
    await logActivity(sb, userId, "buff_applied", `Buff: ${buff.label} +${buff.value}${buff.unit ?? ""}`, 0);
  }
  for (const debuff of (Array.isArray(quest.debuff_effects) ? quest.debuff_effects : []) as any[]) {
    await logActivity(sb, userId, "debuff_applied", `Debuff: ${debuff.label} -${debuff.value}${debuff.unit ?? ""}`, 0);
  }

  for (const loot of (Array.isArray(quest.loot_rewards) ? quest.loot_rewards : []) as any[]) {
    await sb.from("inventory").insert({
      user_id: userId,
      name: String(loot.itemName || "Loot"),
      description: `Loot from quest: ${quest.title}`,
      type: "material",
      rarity: String(loot.rarity || "common"),
      quantity: Number(loot.quantity || 1),
      effect: null, slot: null, tier: null, stat_effects: [], is_equipped: false,
    });
    await logActivity(sb, userId, "loot_drop", `Loot: ${loot.itemName} ×${loot.quantity}`, 0);
  }
}

// ── Name-based ID resolver ────────────────────────────────
// Resolves an entry_id from either a direct id or a fuzzy name/title match.
// THROWS when nothing can be resolved, instead of returning "" — every one of
// this function's ~35 callers does `if (!entryId) return;` on empty-string
// failure, which the outer executor then reports as a SUCCESSFUL no-op (no
// exception = success). That meant "update the X entry" could silently do
// nothing while MAVIS told the operator it was done. Throwing here makes the
// existing outer try/catch (in the per-action loop) correctly report
// success: false with a real error instead.
async function resolveId(
  sb: any,
  userId: string,
  table: string,
  idParam: string | undefined,
  nameParam: string | undefined,
  nameColumn = "name",
  userColumn = "user_id"
): Promise<string> {
  if (idParam && !nameParam) return String(idParam);
  if (idParam && nameParam) {
    // A model can mistype a 36-character id while the name beside it is right. Trust the id only if it exists;
    // otherwise fall through to the name instead of failing the whole action.
    const { data: byId } = await sb.from(table).select("id").eq("id", String(idParam)).eq(userColumn, userId).maybeSingle();
    if (byId?.id) return String(idParam);
  }
  if (!nameParam) throw new Error(`${table}: no id or ${nameColumn} provided to identify the entry`);
  // ilike without wildcards is an exact (case-insensitive) match — casual
  // references like "the Tax Documents entry" never matched a longer real
  // title. Substring match is what callers actually intend.
  const { data } = await sb.from(table).select("id").eq(userColumn, userId).ilike(nameColumn, `%${String(nameParam)}%`).limit(1).maybeSingle();
  if (!data?.id) throw new Error(`${table}: no entry found matching ${nameColumn} "${nameParam}"`);
  return data.id as string;
}

// ── Profile fields MAVIS is allowed to update ─────────────
const PROFILE_ALLOWED = [
  "inscribed_name", "true_name", "titles", "species_lineage", "aura",
  "territory_class", "territory_floors", "arc_story",
  "stat_str", "stat_agi", "stat_vit", "stat_int", "stat_wis", "stat_cha", "stat_lck",
  "fatigue", "full_cowl_sync", "codex_integrity",
  "current_form", "current_bpm", "current_floor",
  "aura_power", "display_name", "operator_level", "operator_xp",
  "notification_settings",
  "rank", "level", "xp", "xp_to_next_level", "pvp_rating", "gpr",
  // avatar_url is a real column (20260425192033) but was missing here,
  // so UpdateProfileSchema's own avatar_url field validated but never
  // persisted. Found via vantara-crud-update-fix-brief.md follow-up.
  "avatar_url",
] as const;

// ── Alias normalization ─────────────────────────────────────
const ACTION_ALIASES: Record<string, string> = {
  "create_item": "create_inventory_item", "add_item": "create_inventory_item", "add_inventory": "create_inventory_item",
  "add_inventory_item": "create_inventory_item", "new_item": "create_inventory_item",
  "update_item": "update_inventory_item", "edit_item": "update_inventory_item",
  "delete_item": "delete_inventory_item", "remove_item": "delete_inventory_item",
  "add_quest": "create_quest", "new_quest": "create_quest", "edit_quest": "update_quest", "remove_quest": "delete_quest", "finish_quest": "complete_quest",
  "create_task": "create_quest", "add_task": "create_quest", "new_task": "create_quest",
  "create_habit": "create_quest", "add_habit": "create_quest",
  "complete_task": "complete_quest", "finish_task": "complete_quest",
  "delete_task": "delete_quest", "remove_task": "delete_quest",
  "update_task": "update_quest", "edit_task": "update_quest",
  "add_skill": "create_skill", "new_skill": "create_skill", "edit_skill": "update_skill", "remove_skill": "delete_skill",
  "add_subskill": "create_subskill", "new_subskill": "create_subskill",
  "add_journal": "create_journal", "new_journal": "create_journal", "create_journal_entry": "create_journal", "add_journal_entry": "create_journal",
  "edit_journal": "update_journal", "remove_journal": "delete_journal", "delete_journal_entry": "delete_journal",
  "add_vault": "create_vault", "new_vault": "create_vault", "create_vault_entry": "create_vault", "add_vault_entry": "create_vault",
  "edit_vault": "update_vault", "remove_vault": "delete_vault", "delete_vault_entry": "delete_vault",
  "add_council": "create_council_member", "create_council": "create_council_member", "new_council": "create_council_member", "add_council_member": "create_council_member",
  "edit_council": "update_council_member", "edit_council_member": "update_council_member",
  "remove_council": "delete_council_member", "remove_council_member": "delete_council_member",
  "add_ally": "create_ally", "new_ally": "create_ally", "edit_ally": "update_ally", "remove_ally": "delete_ally",
  "edit_energy": "update_energy", "create_energy": "create_energy_system", "add_energy": "create_energy_system", "new_energy": "create_energy_system",
  "add_transformation": "create_transformation", "add_form": "create_transformation", "create_form": "create_transformation",
  "new_form": "create_transformation", "new_transformation": "create_transformation",
  "edit_transformation": "update_transformation", "edit_form": "update_transformation",
  "remove_transformation": "delete_transformation", "remove_form": "delete_transformation",
  "add_store_item": "create_store_item", "new_store_item": "create_store_item",
  "edit_store_item": "update_store_item", "remove_store_item": "delete_store_item",
  "add_ranking": "create_ranking", "new_ranking": "create_ranking", "edit_ranking": "update_ranking", "remove_ranking": "delete_ranking",
  "edit_profile": "update_profile", "modify_profile": "update_profile",
  "set_stats": "update_profile", "update_stats": "update_profile", "change_stats": "update_profile", "modify_stats": "update_profile", "edit_stats": "update_profile",
  "update_character": "update_profile", "edit_character": "update_profile", "modify_character": "update_profile", "change_character": "update_profile",
  "set_stat": "update_profile", "change_stat": "update_profile", "update_stat": "update_profile",
  "set_fatigue": "update_profile", "change_fatigue": "update_profile", "update_fatigue": "update_profile",
  "set_level": "update_profile", "change_level": "update_profile",
  "set_rank": "update_profile", "change_rank": "update_profile",
  "set_str": "update_profile", "set_agi": "update_profile", "set_vit": "update_profile", "set_int": "update_profile",
  "set_wis": "update_profile", "set_cha": "update_profile", "set_lck": "update_profile",
  "set_sync": "update_profile", "change_sync": "update_profile",
  "set_codex": "update_profile", "change_codex": "update_profile",
  "set_bpm": "update_profile", "change_bpm": "update_profile",
  "set_floor": "update_profile", "change_floor": "update_profile",
  "set_gpr": "update_profile", "change_gpr": "update_profile",
  "set_pvp": "update_profile", "change_pvp": "update_profile",
  "set_form": "update_profile", "change_form": "update_profile",
  "set_aura": "update_profile", "change_aura": "update_profile",
  "set_arc": "update_profile", "change_arc": "update_profile",
  "give_xp": "award_xp", "add_xp": "award_xp",
  // Web search and browse
  "web_search": "search_web", "search": "search_web",
  "browse": "browse_url", "scrape_url": "browse_url", "fetch_url": "browse_url", "read_url": "browse_url",
  "list_capabilities": "get_capabilities", "search_capabilities": "get_capabilities",
  "add_bpm": "log_bpm_session", "create_bpm": "log_bpm_session", "log_bpm": "log_bpm_session",
  // Domain / curse / terrain / aura / zone effects
  "add_domain_effect": "create_domain_effect", "new_domain_effect": "create_domain_effect",
  "apply_domain": "create_domain_effect", "apply_curse": "create_domain_effect",
  "apply_buff_domain": "create_domain_effect", "apply_debuff_domain": "create_domain_effect",
  "apply_aura": "create_domain_effect", "apply_terrain": "create_domain_effect",
  "apply_zone": "create_domain_effect", "apply_environmental": "create_domain_effect",
  "edit_domain_effect": "update_domain_effect", "modify_domain_effect": "update_domain_effect",
  "deactivate_domain_effect": "update_domain_effect", "activate_domain_effect": "update_domain_effect",
  "remove_domain_effect": "delete_domain_effect", "clear_domain_effect": "delete_domain_effect",
  "lift_curse": "delete_domain_effect", "remove_curse": "delete_domain_effect",
  "remove_aura": "delete_domain_effect", "clear_aura": "delete_domain_effect",
  // Undo
  "undo": "undo_last_action", "undo_last_delete": "undo_last_action",
  "undo_delete": "undo_last_action", "restore_last_deleted": "undo_last_action",
  "undo_last": "undo_last_action",
};

function normalizeActionType(type: string): string {
  const normalized = type.toLowerCase().trim();
  return ACTION_ALIASES[normalized] || normalized;
}

// ── Action executor ────────────────────────────────────────
// reembedRow is imported from _shared/reembedRow.ts — was local to this file
// (journal_entries/vault_entries only, hardcoded to title+content columns)
// until every other table needed the same hook and duplicating it per-table
// stopped being the smaller diff.

// ── Beyonder conventions ─────────────────────────────────────────────────────
// Every pathway in the app has the same shape, and several features depend on it (the tree display
// derives "Seq.N" from tier, quest-skill linking routes progress to the pathway's current sequence
// using tier/unlocked, the audit in mavis-watchdog checks it):
//   root          tier 0,    category "Beyonder", name without "Pathway"
//   10 sequences  tier 1..10 = Seq.9..Seq.0, energy_type "Sequence N", ONLY Seq.9 unlocked
//   3 abilities each, tier = their sequence's, energy_type "Sub-ability", locked
// MAVIS used to create a pathway as 41 separate create_skill calls with invented tiers, which produced a
// pathway with doubled levels, everything unlocked and no abilities.
function parseSeqName(raw: string): { n: number; name: string } | null {
  const m = String(raw).trim().match(/^seq(?:uence)?\.?\s*(\d)\s*[:\-\u2013\u2014]\s*(.+)$/i);
  return m ? { n: Number(m[1]), name: m[2].trim() } : null;
}

async function createBeyonderPathway(sb: any, userId: string, p: Record<string, unknown>) {
  const name = String(p.name ?? "").replace(/\s+pathway$/i, "").trim();
  if (!name) throw new Error("create_beyonder_pathway requires a name");
  const seqs = Array.isArray(p.sequences) ? (p.sequences as any[]) : [];
  if (seqs.length !== 10) throw new Error(`create_beyonder_pathway needs exactly 10 sequences ordered Sequence 9 down to Sequence 0 (got ${seqs.length})`);
  seqs.forEach((q, i) => {
    const ab = Array.isArray(q?.abilities) ? q.abilities : [];
    if (!String(q?.name ?? "").trim()) throw new Error(`sequence ${i + 1} (Sequence ${9 - i}) has no name`);
    if (ab.length !== 3) throw new Error(`sequence "${q.name}" (Sequence ${9 - i}) needs exactly 3 abilities (got ${ab.length})`);
  });
  const { data: existing } = await sb.from("skills").select("id").eq("user_id", userId).eq("category", "Beyonder").is("parent_skill_id", null).ilike("name", name).limit(1);
  if (existing && existing.length) throw new Error(`a Beyonder pathway named "${name}" already exists; add to it with create_skill instead`);

  const created: string[] = [];
  const cleanup = async () => { if (created.length) await sb.from("skills").delete().in("id", created).eq("user_id", userId); };
  try {
    const desc = String(p.description ?? "").trim();
    const { data: root, error: e1 } = await sb.from("skills").insert({
      user_id: userId, name, category: "Beyonder", tier: 0, unlocked: true, cost: 0, proficiency: 0, prerequisites: [],
      energy_type: String(p.energy_type || "Spirituality"),
      description: desc ? (/^pathway:/i.test(desc) ? desc : `Pathway: ${desc}`) : "Pathway",
    }).select("id").single();
    if (e1) throw e1;
    created.push(root.id);

    const seqRows = seqs.map((q, i) => ({
      user_id: userId, parent_skill_id: root.id, name: String(q.name).replace(/^seq(?:uence)?\.?\s*\d\s*[:\-\u2013\u2014]\s*/i, "").trim(),
      description: String(q.description ?? ""), category: "Beyonder", tier: i + 1, energy_type: `Sequence ${9 - i}`,
      unlocked: i === 0, cost: 0, proficiency: 0, prerequisites: [],
    }));
    const { data: seqIns, error: e2 } = await sb.from("skills").insert(seqRows).select("id, tier, name");
    if (e2) throw e2;
    for (const r of seqIns) created.push(r.id);
    const byTier = new Map<number, { id: string; name: string }>((seqIns as any[]).map((r) => [r.tier, { id: r.id, name: r.name }]));

    const abilityRows = seqs.flatMap((q, i) => {
      const parent = byTier.get(i + 1)!;
      return (q.abilities as any[]).map((a, k) => ({
        user_id: userId, parent_skill_id: parent.id, category: "Beyonder", tier: i + 1, energy_type: "Sub-ability",
        unlocked: false, cost: 0, proficiency: 0, prerequisites: [],
        name: String(a?.name ?? "").trim() || `${parent.name} — Ability ${k + 1}`,
        description: String(a?.description ?? a ?? ""),
      }));
    });
    const { data: abIns, error: e3 } = await sb.from("skills").insert(abilityRows).select("id");
    if (e3) throw e3;
    for (const r of abIns) created.push(r.id);
    // Searchable right away rather than after the next 5-minute embed run.
    reembedRow(sb, "skills", String(root.id), userId);
    for (const r of seqIns) reembedRow(sb, "skills", String(r.id), userId);
    // Sefirot: tag the new pathway with the body part it extends so it joins the right focus group and tree branch.
    // Best effort; an untagged pathway still works, it just counts as its own focus group until tagged.
    let bodyMapping: string | null = null;
    try {
      const keys = {
        openai: Deno.env.get("OPENAI_API") ?? Deno.env.get("OPENAI_API_KEY") ?? "", claude: Deno.env.get("ANTHROPIC_API_KEY") ?? "",
        grok: Deno.env.get("GROK_API_KEY") ?? Deno.env.get("XAI_API_KEY") ?? "", gemini: Deno.env.get("GEMINI_API_KEY") ?? "",
        groq: Deno.env.get("GROQ_API_KEY") ?? "",
      };
      const reply = (await callWithFallback("gemini", [{ role: "user", content: `Pathway: ${name}\nDescription: ${desc}\nSequences: ${seqs.map((q) => q.name).join(", ")}` }], BODY_MAPPING_PROMPT, keys)).content;
      bodyMapping = parseBodyMapping(reply);
      if (bodyMapping) await sb.from("skills").update({ body_mapping: bodyMapping }).eq("id", root.id).eq("user_id", userId);
    } catch (e) {
      console.warn("[create_beyonder_pathway] auto body-mapping failed:", e instanceof Error ? e.message : e);
    }
    return { pathway_id: root.id, sequences: seqIns.length, abilities: abIns.length, body_mapping: bodyMapping ?? "untagged (tag it to place it in the Sefirot tree)" };
  } catch (err) {
    await cleanup(); // never leave a half-built pathway behind
    throw err;
  }
}

// Actions that live in another function. Returns undefined when this type is not one of them.
async function runRouted(sb: any, userId: string, type: string, params: Record<string, unknown>, action: MavisAction) {
  const route = routeAction(type, params, userId);
  if (!route && !TASK_ACTIONS.has(type)) return undefined;
  if (needsTap(type, params) && !action.approved) throw new Error(`"${type}" needs the operator's approval. Ask them to tap Approve in the app.`);
  const base = `${Deno.env.get("SUPABASE_URL")}/functions/v1/`;
  const post = async (fn: string, auth: string, body: Record<string, unknown>) => {
    const res = await fetch(base + fn, { method: "POST", headers: { "Content-Type": "application/json", Authorization: auth }, body: JSON.stringify(body), signal: AbortSignal.timeout(110_000) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data?.success === false || data?.error) throw new Error(`${fn}: ${data?.error ?? `HTTP ${res.status}`}`);
    return data;
  };
  if (route) return { data: await post(route.fn, action.auth ?? `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`, route.body) };

  const { data: task, error } = await sb.from("mavis_tasks").insert({ user_id: userId, type, description: `Chat request: ${type}`, payload: params, status: "approved" }).select("id").single();
  if (error) throw error;
  const out = await post("mavis-task-executor", `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`, { task_id: task.id });
  if (out.errors?.length) throw new Error(String(out.errors[0].error));
  return { data: out.executed?.[0]?.output ?? out };
}

async function executeAction(sb: any, userId: string, action: MavisAction) {
  // Support nested { type, params: {...} }, flat { type, title, ... }, and
  // double-encoded { type, params: "{\"description\":\"...\"}" } (GPT-4o-mini quirk).
  let rawParams: any = action.params;
  if (typeof rawParams === "string") {
    try { rawParams = JSON.parse(rawParams); } catch { rawParams = undefined; }
  }
  const p: Record<string, unknown> = (rawParams && typeof rawParams === "object")
    ? rawParams as Record<string, unknown>
    : (({ type: _t, params: _p, ...rest }) => rest)(action as any);
  const actionType = normalizeActionType(action.type);

  switch (actionType) {

    // ── QUESTS ───────────────────────────────────────────
    case "create_quest": {
      // p.type is never set here when called through actionExecutor.ts's
      // flat-object dispatch (its own "type" is the outer action
      // discriminant, stripped before reaching p) — quest_type is the
      // accepted alternate name for exactly that path. Same structural
      // issue as update_inventory_item's "type" field, fixed here since
      // the fallback name doesn't collide with anything.
      // Idempotency. Every quest-creation path in the app funnels through
      // here (chat, the mavis-agent tool loop, voice, Telegram, persona
      // router, task executor, council digest, goal engine) and nothing
      // below this point checked whether the quest already existed — so any
      // caller that fired twice made two quests. Live data shows exactly
      // that: identical batches replayed 8-10 seconds apart (the same two
      // titles, same order), plus the same title recreated minutes apart,
      // up to four copies. Treated as a duplicate when an identical title
      // (case-insensitive, same parent) is either still open — active or
      // locked — or was created in the last 10 minutes in any status. A
      // *completed* quest of the same name older than that is NOT a
      // duplicate: redoing a finished habit or arc is legitimate.
      // allow_duplicate:true opts out.
      if (p.allow_duplicate !== true && String(p.title || "").trim()) {
        const wanted = String(p.title).trim();
        const parentId = p.parent_quest_id ? String(p.parent_quest_id) : null;
        const recentCutoff = Date.now() - 10 * 60 * 1000;
        const { data: sameTitle } = await sb.from("quests")
          .select("id, status, created_at, parent_quest_id")
          .eq("user_id", userId)
          .ilike("title", wanted.replace(/[\\%_]/g, (c) => `\\${c}`)) // escape LIKE wildcards: exact, case-insensitive match
          .limit(25);
        const dup = ((sameTitle ?? []) as Array<{ id: string; status: string; created_at: string; parent_quest_id: string | null }>)
          .find((r) => (r.parent_quest_id ?? null) === parentId
            && (r.status === "active" || r.status === "locked" || new Date(r.created_at).getTime() > recentCutoff));
        if (dup) {
          console.log(`[create_quest] dedup: "${wanted}" already exists (${dup.id}, ${dup.status}) — not creating a copy`);
          return { quest_id: dup.id, deduped: true, linked_skill_ids: [], auto_linked: {} };
        }
      }
      // Skills may arrive as ids, exact names, or both (linked_skill_ids / linked_skill_names / skills).
      const skillRefs = [...asStringArray(p.linked_skill_ids), ...asStringArray(p.linked_skill_names), ...asStringArray(p.skills)];
      const resolvedRefs = await resolveSkillRefs(sb, userId, skillRefs);
      let linkedSkillIds = resolvedRefs.valid;
      const droppedSkillRefs = resolvedRefs.dropped;
      if (droppedSkillRefs.length > 0) {
        await logActivity(sb, userId, "skill_link_rejected", `Dropped ${droppedSkillRefs.length} unknown skill reference(s) from a quest link attempt — not in your skills: ${droppedSkillRefs.join(", ")}`, 0);
      }
      // Every quest-creation path lands here — chat, Telegram, the 12h digest, council heartbeats, goal engine, meeting
      // transcripts — and most never see the skill list. The matcher (see _shared/skillLinker.ts) picks from the operator's
      // full set when nothing valid was supplied, AND now also when ANY reference was rejected: a caller that invented
      // some of its picks can't be trusted on the rest either (live 2026-11-14: two invented ids were dropped, the one
      // real-but-unrelated id left over (Speed Reading) satisfied the old "anything linked?" check and the matcher never
      // ran). auto_link_skills:false opts out, for a quest the operator explicitly wants unlinked.
      let autoLinked: Awaited<ReturnType<typeof suggestSkillLinks>> | null = null;
      if ((linkedSkillIds.length === 0 || droppedSkillRefs.length > 0) && p.auto_link_skills !== false) {
        try {
          autoLinked = await suggestSkillLinks(sb, userId, {
            title: String(p.title || ""), description: p.description ? String(p.description) : null, category: p.category ? String(p.category) : null,
          });
          if (autoLinked.ids.length > 0) linkedSkillIds = autoLinked.ids;
        } catch (err) {
          console.warn("[create_quest] auto skill-link failed:", err instanceof Error ? err.message : err);
        }
      }
      // Sefirot: pathway names resolve to the operator's current sequence. The Black Sun is NOT added automatically any more.
      const sefPlan0 = await planSefirot(sb, userId, linkedSkillIds); // read the tree once and reuse it below
      // The operator picks the limb: auxiliary-limb links wait for confirmation (limb_confirmed:true) and come back as a proposal.
      const swappedIds = swapRootsForFrontier(linkedSkillIds, sefPlan0).ids;
      const limbSplit = splitLimbLinks(swappedIds, sefPlan0, (p.limb_confirmed === true || !LIMB_CONFIRMATION_REQUIRED));
      linkedSkillIds = limbSplit.keep;
      const sefPlan = rebuildPlan(sefPlan0, linkedSkillIds);
      // An acting quest trains the limb it names and nothing else: no Black Sun anchor (the trunk already moves fastest).
      const actingQuest = isActingQuest({ category: p.category, title: p.title, description: p.description });
      const anchored = actingQuest
        ? { ids: linkedSkillIds, added: null as string | null, swapped: [] as Array<{ from: string; to: string }> }
        : await withPrimaryAxis(sb, userId, linkedSkillIds, sefPlan);
      linkedSkillIds = anchored.ids;
      // Abilities earn progress too: also link the ability each linked sequence practises, when the quest text clearly matches one.
      let abilitiesLinked: string[] = [];
      if (p.link_abilities !== false) {
        try {
          abilitiesLinked = await abilityLinkIds(sb, userId, linkedSkillIds, `${String(p.title || "")} ${String(p.description || "")}`);
          if (abilitiesLinked.length > 0) linkedSkillIds = [...linkedSkillIds, ...abilitiesLinked];
        } catch (err) {
          console.warn("[create_quest] ability link failed:", err instanceof Error ? err.message : err);
        }
      }
      const limbProposalMsg = limbProposalNote(limbSplit.proposed, sefPlan0 && sefPlan0.trunk ? (activeTrunkSequence(sefPlan0.trunk.id, sefPlan0.all)?.name ?? null) : null);
      const { data: newQuest, error } = await sb.from("quests").insert({
        user_id: userId,
        title: String(p.title || "New Quest"),
        description: String(p.description || ""),
        type: String(p.type || p.quest_type || "daily"),
        status: String(p.status || "active"),
        difficulty: String(p.difficulty || "Normal"),
        xp_reward: Number(p.xp_reward || 100),
        codex_points_reward: Number(p.codex_points_reward || 0),
        progress_current: Number(p.progress_current || 0),
        progress_target: Number(p.progress_target || 1),
        real_world_mapping: p.real_world_mapping ? String(p.real_world_mapping) : null,
        category: p.category ? String(p.category) : (actingQuest ? ACTING_CATEGORY : null),
        loot_rewards: p.loot_rewards || [],
        // Were accepted by neither create_quest nor update_quest -- the
        // model could emit them and they'd be silently dropped, even though
        // FeaturePages.tsx's quest card has always rendered buff_effects/
        // debuff_effects badges.
        buff_effects: p.buff_effects || [],
        debuff_effects: p.debuff_effects || [],
        linked_skill_ids: linkedSkillIds,
        parent_quest_id: p.parent_quest_id ? String(p.parent_quest_id) : null,
        // Real columns (quests.completion_criteria/is_consequence/
        // consequence_quest_id) that this insert silently dropped until now —
        // completion_criteria is how MAVIS states concrete, checkable
        // conditions instead of leaving "done" to vibes; is_consequence/
        // consequence_quest_id are the GAME_MASTER mechanic documented in
        // buildSystemPrompt.ts's GAME_MASTER section and read back by
        // useQuests.ts's failQuest() — neither ever actually persisted from
        // an AI-created quest before this.
        completion_criteria: Array.isArray(p.completion_criteria) ? p.completion_criteria : [],
        is_consequence: Boolean(p.is_consequence || false),
        consequence_quest_id: p.consequence_quest_id ? String(p.consequence_quest_id) : null,
        // Dropped before: every MAVIS-made quest had no deadline, so System dailies never expired.
        deadline: parseDeadline(p.deadline),
      }).select("id").single();
      if (error) throw error;
      await logActivity(sb, userId, "quest_created", `Quest created: ${String(p.title || "New Quest")}`, 0);
      if (autoLinked && autoLinked.ids.length > 0) {
        await logActivity(sb, userId, "skill_link_auto", `"${String(p.title || "New Quest")}" auto-linked to ${Object.values(autoLinked.labels).join(", ")}${autoLinked.why ? ` — ${autoLinked.why}` : ""}`, 0);
      }
      if (newQuest?.id) reembedRow(sb, "quests", String(newQuest.id), userId);
      // Return the skills by NAME. The model writes its reply from this result; it used to get only UUIDs and so described
      // skills from memory, which is how a chat reply listed three skills while the quest held a different one.
      let linkedSkills: Array<{ id: string; name: string }> = [];
      if (linkedSkillIds.length > 0) {
        const { data: named } = await sb.from("skills").select("id, name").eq("user_id", userId).in("id", linkedSkillIds);
        linkedSkills = (named || []) as Array<{ id: string; name: string }>;
      }
      const usedMatcher = !!(autoLinked && autoLinked.ids.length > 0);
      const sefirotWarning = await dilutionWarning(sb, userId, linkedSkillIds, sefPlan);
      return {
        sefirot_warning: sefirotWarning ?? undefined,
        limbs_auto_linked: limbLabels(linkedSkillIds, sefPlan0).length > 0 ? limbLabels(linkedSkillIds, sefPlan0) : undefined,
        limb_note: limbLabels(linkedSkillIds, sefPlan0).length > 0 ? "The limb was linked automatically. Tell the operator which limb you linked and that they can change it any time (update_quest, link_mode add or replace_links)." : undefined,
        limb_proposal: limbSplit.proposed.length > 0 ? { options: limbSplit.proposed, instruction: limbProposalMsg } : undefined,
        primary_axis_added: anchored.added ?? undefined,
        abilities_linked: abilitiesLinked.length > 0 ? abilitiesLinked : undefined,
        pathways_resolved_to_current_sequence: anchored.swapped.length > 0 ? anchored.swapped : undefined,
        quest_id: newQuest?.id ?? null,
        linked_skill_ids: linkedSkillIds,
        linked_skills: linkedSkills,
        linked_by: usedMatcher ? "auto-matched" : linkedSkillIds.length > 0 ? "as provided" : "none",
        dropped_skill_refs: droppedSkillRefs,
        auto_linked: autoLinked?.labels ?? {},
        note: droppedSkillRefs.length > 0
          ? `These skill references do not exist and were not saved: ${droppedSkillRefs.join(", ")}. ${usedMatcher ? "The matcher chose the links instead." : "No skills were linked."} Tell the operator exactly this.`
          : linkedSkillIds.length === 0 ? "No skills were linked. Tell the operator." : undefined,
      };
    }

    // Many quests in one call. A single mavis-agent turn is capped (~5 rounds, ~10 actions), so a
    // "quest for every pathway" request used to stall partway. Each item is a normal create_quest
    // (dedup, root->current-sequence swap, trunk anchoring, limb auto-link all apply). A failure on one
    // item never aborts the rest. Convenience fields per item: `pathway` (a Beyonder pathway name; resolves
    // to your current sequence there) and `non_beyonder_skills` (exact skill names).
    case "create_quests_bulk": {
      const items = Array.isArray(p.quests) ? (p.quests as Record<string, unknown>[]) : [];
      if (items.length === 0) throw new Error("create_quests_bulk requires a non-empty quests array");
      const MAX = 40;
      const batch = items.slice(0, MAX);
      const created: Array<{ title: string; quest_id: string | null; linked: string[] }> = [];
      const deduped: string[] = [];
      const failed: Array<{ title: string; error: string }> = [];
      for (const raw of batch) {
        const item = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
        const title = String(item.title ?? "").trim();
        if (!title) { failed.push({ title: "(untitled)", error: "missing title" }); continue; }
        const { pathway, non_beyonder_skills, ...rest } = item;
        const names = [
          ...asStringArray(rest.linked_skill_names),
          ...(pathway ? [String(pathway)] : []),
          ...asStringArray(non_beyonder_skills),
        ];
        try {
          const r: any = await executeAction(sb, userId, { type: "create_quest", params: { ...rest, linked_skill_names: names } } as MavisAction);
          if (r?.deduped) deduped.push(title);
          else created.push({ title, quest_id: r?.quest_id ?? null, linked: (r?.linked_skills ?? []).map((s: { name: string }) => s.name) });
        } catch (err) {
          failed.push({ title, error: err instanceof Error ? err.message : String(err) });
        }
      }
      // Coverage: which Beyonder pathways still have no open quest touching them.
      let uncovered: string[] | undefined;
      try {
        const { data: rootRows } = await sb.from("skills").select("id, name").eq("user_id", userId).eq("category", "Beyonder").is("parent_skill_id", null).limit(1000);
        const roots = (rootRows ?? []) as Array<{ id: string; name: string }>;
        const { data: seqRows } = await sb.from("skills").select("id, parent_skill_id").eq("user_id", userId).in("parent_skill_id", roots.map((r) => r.id)).limit(1000);
        const all = (seqRows ?? []) as Array<{ id: string; parent_skill_id: string }>;
        const { data: open } = await sb.from("quests").select("linked_skill_ids").eq("user_id", userId).in("status", ["active", "locked"]).limit(1000);
        const touched = new Set<string>(((open ?? []) as Array<{ linked_skill_ids: string[] | null }>).flatMap((q) => q.linked_skill_ids ?? []));
        uncovered = roots.filter((r) => !touched.has(r.id) && !all.some((s) => s.parent_skill_id === r.id && touched.has(s.id))).map((r) => r.name);
      } catch (err) {
        console.warn("[create_quests_bulk] coverage check failed:", err instanceof Error ? err.message : err);
      }
      return {
        created: created.length, deduped: deduped.length, failed: failed.length,
        quests: created, deduped_titles: deduped.length ? deduped : undefined, failures: failed.length ? failed : undefined,
        not_attempted: items.length > MAX ? items.length - MAX : undefined,
        pathways_still_without_open_quest: uncovered,
        note: items.length > MAX ? `Only the first ${MAX} were processed; send the remaining ${items.length - MAX} in another create_quests_bulk.` : undefined,
      };
    }

    // Returns suggested skill links for a quest that doesn't exist yet —
    // backs the quest form's "Suggest skills" button. Writes nothing.
    case "suggest_skill_links": {
      const result = await suggestSkillLinks(sb, userId, {
        title: String(p.title || ""), description: p.description ? String(p.description) : null, category: p.category ? String(p.category) : null,
      }, { max: Number(p.max || 3) });
      return { ids: result.ids, labels: result.labels, why: result.why };
    }

    // (Re)links existing quests. quest_id for one; all_unlinked:true for
    // every active quest with no links (capped per call — each one is an
    // embedding plus a model call). replace:true relinks a quest that
    // already has links instead of skipping it.
    case "auto_link_quest_skills": {
      let targets: Array<{ id: string; title: string; description: string | null; category: string | null; linked_skill_ids: string[] | null }> = [];
      if (p.quest_id || p.id || p.quest_name || p.title) {
        const questId = await resolveId(sb, userId, "quests", (p.quest_id || p.id) as string, (p.quest_name || p.title) as string, "title");
        const { data } = await sb.from("quests").select("id, title, description, category, linked_skill_ids").eq("id", questId).eq("user_id", userId).maybeSingle();
        if (data) targets = [data];
      } else if (p.all_unlinked) {
        const { data } = await sb.from("quests").select("id, title, description, category, linked_skill_ids")
          .eq("user_id", userId).eq("status", "active").order("created_at", { ascending: false }).limit(1000);
        // A quest the linker finds nothing for stays unlinked, so it sits at
        // the front of this list on every run and would eat each batch while
        // the linkable ones behind it never get reached (the same
        // dead-rows-first trap as the embed backfill). `offset` skips past
        // them: linked quests drop out of this list, so the unlinkable ones
        // are exactly what remains ahead — pass back the previous run's
        // next_offset.
        const offset = Math.max(0, Number(p.offset || 0));
        targets = ((data ?? []) as typeof targets).filter((q) => !q.linked_skill_ids || q.linked_skill_ids.length === 0)
          .slice(offset, offset + Math.min(25, Number(p.limit || 15)));
      } else {
        throw new Error("auto_link_quest_skills: pass quest_id (or quest_name), or all_unlinked:true");
      }
      const linked: Array<{ quest_id: string; title: string; skills: string[] }> = [];
      const limbProposals: Array<{ quest_id: string; title: string; proposed: LimbProposal[] }> = [];
      // Four at a time: each is an embedding plus a model call, and a batch
      // of 25 one-by-one runs past the platform's 150s request limit.
      const todo = targets.filter((q) => p.replace || !q.linked_skill_ids || q.linked_skill_ids.length === 0);
      for (let i = 0; i < todo.length; i += 4) {
        await Promise.all(todo.slice(i, i + 4).map(async (q) => {
          try {
            const r = await suggestSkillLinks(sb, userId, { title: q.title, description: q.description, category: q.category });
            if (r.ids.length === 0) return;
            // Limbs are the operator's call: save the non-limb links now and report the matched limbs as proposals.
            const planA = await planSefirot(sb, userId, r.ids);
            const splitA = splitLimbLinks(swapRootsForFrontier(r.ids, planA).ids, planA, (p.limb_confirmed === true || !LIMB_CONFIRMATION_REQUIRED));
            if (splitA.proposed.length > 0) limbProposals.push({ quest_id: q.id, title: q.title, proposed: splitA.proposed });
            if (splitA.keep.length === 0) return;
            // An acting quest never gets the Black Sun attached (see create_quest).
            const anchoredA = isActingQuest(q)
              ? { ids: splitA.keep, added: null as string | null, swapped: [] as Array<{ from: string; to: string }> }
              : await withPrimaryAxis(sb, userId, splitA.keep, rebuildPlan(planA, splitA.keep));
            await sb.from("quests").update({ linked_skill_ids: anchoredA.ids, updated_at: new Date().toISOString() }).eq("id", q.id).eq("user_id", userId);
            await logActivity(sb, userId, "skill_link_auto", `"${q.title}" auto-linked to ${Object.values(r.labels).join(", ")}`, 0);
            linked.push({ quest_id: q.id, title: q.title, skills: Object.values(r.labels) });
          } catch (err) {
            console.warn(`[auto_link_quest_skills] "${q.title}" failed:`, err instanceof Error ? err.message : err);
          }
        }));
      }
      const noMatch = todo.length - linked.length;
      return {
        checked: todo.length, linked_count: linked.length, no_match: noMatch,
        next_offset: Math.max(0, Number(p.offset || 0)) + noMatch, linked,
        limb_proposals: limbProposals.length > 0 ? limbProposals : undefined,
        note: limbProposals.length > 0 ? "Auxiliary limbs were NOT linked: they are proposals for the operator to confirm. Present them, then use update_quest with link_mode:'add', limb_confirmed:true." : undefined,
      };
    }

    case "update_quest": {
      // was p.quest_id only (no || p.id fallback), unlike every other
      // resolveId call in this file — a real caller-facing gap, since
      // update_task aliases here too and its documented id field is
      // task_id. Found via vantara-crud-update-fix-brief.md follow-up.
      const questId = await resolveId(sb, userId, "quests", (p.quest_id || p.task_id || p.id) as string, (p.quest_name || p.title) as string, "title");
      const updates: Record<string, unknown> = {};
      for (const key of ["title", "description", "type", "status", "difficulty", "xp_reward", "codex_points_reward", "progress_current", "progress_target", "real_world_mapping", "category", "buff_effects", "debuff_effects", "loot_rewards", "completion_criteria", "criteria_done", "is_consequence", "consequence_quest_id"]) {
        if (p[key] !== undefined) updates[key] = p[key];
      }
      // quest_type is the flat-dispatch-safe alternate name for "type" —
      // see the comment on create_quest above.
      if (p.quest_type !== undefined && updates.type === undefined) updates.type = p.quest_type;
      if (p.deadline !== undefined) updates.deadline = parseDeadline(p.deadline); // null clears it
      // create_quest has always accepted this; update_quest never did, so an
      // existing quest could never be (re)linked to a skill — including a
      // Beyonder pathway/sequence — after creation.
      let questDroppedRefs: string[] = [];
      let questLinkNotes = "";
      let limbProposalU = "";
      if (p.linked_skill_ids !== undefined || p.linked_skill_names !== undefined) {
        const refs = [...asStringArray(p.linked_skill_ids), ...asStringArray(p.linked_skill_names)];
        const resolved = await resolveSkillRefs(sb, userId, refs);
        if (refs.length > 0 && resolved.valid.length === 0) {
          throw new Error(`linked skills: none of (${refs.join(", ")}) match this operator's skills. Use the exact skill name from the skill list; do not invent ids.`);
        }
        questDroppedRefs = resolved.dropped;
        if (questDroppedRefs.length > 0) {
          await logActivity(sb, userId, "skill_link_rejected", `Dropped ${questDroppedRefs.length} unknown skill reference(s) from a quest update — not in your skills: ${questDroppedRefs.join(", ")}`, 0);
        }
        // Linking replaces the list, so a reference the model got wrong used to wipe the quest's good links (live
        // 2026-11-20: Financial Intelligence and Tolerance Mastery were lost that way). Merge with the existing links
        // when the call is an add, or when any reference was rejected; replace_links:true forces a replace.
        let linkIds = resolved.valid;
        const merge = p.replace_links !== true && (p.link_mode === "add" || p.add_skills === true || questDroppedRefs.length > 0);
        if (merge) {
          const { data: cur } = await sb.from("quests").select("linked_skill_ids").eq("id", questId).eq("user_id", userId).maybeSingle();
          linkIds = Array.from(new Set([...(Array.isArray(cur?.linked_skill_ids) ? cur!.linked_skill_ids as string[] : []), ...linkIds]));
        }
        const planU0 = await planSefirot(sb, userId, linkIds);
        const splitU = splitLimbLinks(swapRootsForFrontier(linkIds, planU0).ids, planU0, (p.limb_confirmed === true || !LIMB_CONFIRMATION_REQUIRED));
        // Limbs already saved on the quest are not proposals; only newly requested ones wait for confirmation.
        const existingIds = new Set(linkIds.filter((id) => !resolved.valid.includes(id)));
        const proposedU: LimbProposal[] = splitU.proposed.filter((l) => !existingIds.has(l.skill_id));
        const keptU = [...splitU.keep, ...splitU.proposed.filter((l) => existingIds.has(l.skill_id)).map((l) => l.skill_id)];
        // Editing an acting quest's skills must not attach the Black Sun either.
        const { data: qcat } = await sb.from("quests").select("category, title, description").eq("id", questId).eq("user_id", userId).maybeSingle();
        const anchoredU = isActingQuest({ category: updates.category ?? qcat?.category, title: updates.title ?? qcat?.title, description: updates.description ?? qcat?.description })
          ? { ids: keptU, added: null as string | null, swapped: [] as Array<{ from: string; to: string }> }
          : await withPrimaryAxis(sb, userId, keptU, rebuildPlan(planU0, keptU));
        updates.linked_skill_ids = anchoredU.ids;
        limbProposalU = limbProposalNote(proposedU, planU0 && planU0.trunk ? (activeTrunkSequence(planU0.trunk.id, planU0.all)?.name ?? null) : null) ?? "";
        questLinkNotes = [
          questDroppedRefs.length > 0 ? `These references do not exist and were not saved: ${questDroppedRefs.join(", ")}. Existing links were kept. Pass skills by exact NAME in linked_skill_names; never type ids yourself.` : "",
          anchoredU.swapped.length > 0 ? `Pathway names were resolved to the current sequence: ${anchoredU.swapped.map((x) => `${x.from} -> ${x.to}`).join(", ")}.` : "",
          anchoredU.added ? `Added the Black Sun's current sequence (${anchoredU.added}) as the primary axis.` : "",
        ].filter(Boolean).join(" ");
        const autoLabels = limbLabels(anchoredU.ids.filter((id) => resolved.valid.includes(id)), planU0);
        if (autoLabels.length > 0) questLinkNotes = `${questLinkNotes} Limb linked: ${autoLabels.join(", ")}. The operator can change it any time.`.trim();
      }
      // Completing goes through complete_quest, the one place that pays XP, skills and rewards.
      const completing = String(updates.status ?? "").toLowerCase() === "completed";
      if (completing) delete updates.status;
      updates.updated_at = new Date().toISOString();
      await keepForUndo(sb, userId, "quests", questId, updates);
      const { data: updated, error } = await sb.from("quests").update(updates).eq("id", questId).eq("user_id", userId).select("id");
      if (error) throw error;
      if (!updated || updated.length === 0) throw new Error(`quests: update matched no row for id "${questId}"`);
      reembedRow(sb, "quests", questId, userId);
      if (completing) return await executeAction(sb, userId, { type: "complete_quest", params: { quest_id: questId, evidence: p.evidence } } as MavisAction);
      if (updates.linked_skill_ids !== undefined) {
        const ids = updates.linked_skill_ids as string[];
        const { data: named } = ids.length ? await sb.from("skills").select("id, name").eq("user_id", userId).in("id", ids) : { data: [] };
        return { quest_id: questId, linked_skills: named || [], dropped_skill_refs: questDroppedRefs, note: [questLinkNotes, limbProposalU].filter(Boolean).join(" ") || undefined, sefirot_warning: (await dilutionWarning(sb, userId, ids)) ?? undefined };
      }
      return;
    }

    case "complete_quest": {
      const questId = await resolveId(sb, userId, "quests", (p.quest_id || p.id) as string, (p.quest_name || p.title) as string, "title");
      const { data: quest, error: findErr } = await sb.from("quests").select("xp_reward, title, description, category, linked_skill_ids, difficulty, real_world_mapping, codex_points_reward, buff_effects, debuff_effects, loot_rewards, progress_current, progress_target, completion_criteria, criteria_done, created_at, decisions_log, status").eq("id", questId).eq("user_id", userId).maybeSingle();
      if (findErr) throw findErr;
      if (!quest) throw new Error(`quests: no quest found for id "${questId}"`);
      const alreadyPaid = { quest_id: questId, xp_paid: 0, note: "That quest was already completed, so no XP was paid again." };
      if ((quest as any).status === "completed") return alreadyPaid;
      // States (Momentum, Comeback, Overextended) from how you have actually been doing scale the payout. Read BEFORE
      // the quest is marked completed: afterwards today always counts as active and Comeback could never pay.
      const st = await loadPlayerState(sb, userId).catch(() => ({ states: [] as Array<{ name: string }>, xp_multiplier: 1 }));
      const { data: updated, error: updErr } = await sb.from("quests").update({ status: "completed", updated_at: new Date().toISOString() }).eq("id", questId).eq("user_id", userId).neq("status", "completed").select("id");
      if (updErr) throw updErr;
      if (!updated || updated.length === 0) return alreadyPaid; // another caller finished it first
      // These four touch different rows/columns (profile xp, activity log, skills, rewards), so they run together;
      // they used to run one after another, which made completing a quest the slowest action (~8s average).
      // Weighted payout: the stated xp_reward held to the difficulty ceiling and scaled for partial multi-step progress.
      let effXp = weightedXp(Number(quest.xp_reward || 0), String(quest.difficulty || "Normal"), (quest as any).progress_current, (quest as any).progress_target,
        (quest as any).criteria_done, Array.isArray((quest as any).completion_criteria) ? (quest as any).completion_criteria.length : 0);
      // Proof the System can check pays a bonus (never a penalty for self-reporting).
      const evItems = (Array.isArray(p.evidence) ? p.evidence : []).filter((e): e is EvidenceItem => !!e && typeof e === "object" && ["journal", "vault", "note", "url"].includes(String((e as EvidenceItem).type)));
      const ev = await collectEvidence(sb, userId, quest as { title: string; description?: string | null; created_at?: string | null }, evItems).catch(() => ({ verified: [], attached: [], matched: [] }));
      const proofCount = ev.verified.length + ev.matched.length;
      const baseXp = effXp;
      effXp = applyEvidenceBonus(effXp, proofCount);
      if (ev.verified.length + ev.matched.length + ev.attached.length > 0) {
        const log = Array.isArray((quest as any).decisions_log) ? (quest as any).decisions_log : [];
        await sb.from("quests").update({ decisions_log: [...log, { date: new Date().toISOString().slice(0, 10), note: `Evidence — ${describeEvidence(ev)}` }] }).eq("id", questId).eq("user_id", userId);
      }
      const afterEvidence = effXp;
      if (st.xp_multiplier !== 1) effXp = Math.round(effXp * st.xp_multiplier);
      const titles = await loadTitles(sb, userId).catch(() => ({ earned: [] as ReadonlyArray<{ name: string }>, pct: 0 }));
      if (titles.pct) effXp = Math.round(effXp * (1 + titles.pct / 100));
      // Acting-quest taper (8 full, 8 at half, then a quarter, per rolling 24 hours). Soft cap: it never blocks a completion.
      let taper: string | null = null;
      if (isActingQuest(quest as { category?: unknown; title?: unknown; description?: unknown })) {
        try {
          const since = new Date(Date.now() - ACTING_TAPER_WINDOW_HOURS * 3_600_000).toISOString();
          const { count } = await sb.from("quests").select("id", { count: "exact", head: true }).eq("user_id", userId).eq("category", ACTING_CATEGORY).eq("status", "completed").gte("updated_at", since).neq("id", questId);
          const done = Number(count ?? 0);
          const m = taperMultiplier(done);
          if (m !== 1) { effXp = Math.round(effXp * m); taper = taperNote(done); }
        } catch { /* a failed count must never block or cut a completion */ }
      }
      const [, , sefirot] = await Promise.all([
        awardXP(sb, userId, effXp),
        logActivity(sb, userId, "quest_completed", `Quest completed: ${quest.title}${effXp !== Number(quest.xp_reward || 0) ? ` (xp weighted ${quest.xp_reward} -> ${baseXp})` : ""}${proofCount > 0 ? ` +${afterEvidence - baseXp} XP evidence bonus` : ""}${st.states.length ? ` [${st.states.map((x) => x.name).join(", ")} x${st.xp_multiplier}]` : ""}${titles.pct ? ` [titles +${titles.pct}%]` : ""}`, effXp),
        bumpLinkedSkillProficiency(sb, userId, asStringArray(quest.linked_skill_ids), effXp, String(quest.difficulty || "Normal"), { category: (quest as any).category, title: quest.title, description: (quest as any).description }),
        applyQuestCompletionRewards(sb, userId, quest),
      ]);
      const evOut = proofCount + ev.attached.length > 0 ? { evidence: { verified: ev.verified, matched: ev.matched, attached: ev.attached, bonus_xp: afterEvidence - baseXp }, ...(st.states.length ? { states: st.states.map((x) => x.name), xp_multiplier: st.xp_multiplier } : {}) } : (st.states.length ? { states: st.states.map((x) => x.name), xp_multiplier: st.xp_multiplier } : {});
      // A plain sentence the voice and chat surfaces can read out, so "done" is never all the operator hears.
      const rOpened = (sefirot as any)?.ritual_opened as string[] | undefined;
      const rNothing = (sefirot as any)?.ritual_opened_nothing as string[] | undefined;
      const note = rNothing?.length
        ? `The quest is complete, but the ritual did NOT open the next sequence after ${rNothing.join(", ")}: it is not linked. Tell the operator that plainly.`
        : rOpened?.length ? `The ritual opened ${rOpened.join(", ")}.` : undefined;
      const fullNote = [note, taper].filter(Boolean).join(" ") || undefined;
      return { xp_paid: effXp, ...(sefirot ? { sefirot } : {}), ...(fullNote ? { note: fullNote } : {}), ...evOut };
    }

    case "delete_quest": {
      // delete_task aliases here too — its documented id field is task_id.
      const questId = await resolveId(sb, userId, "quests", (p.quest_id || p.task_id || p.id) as string, (p.quest_name || p.title) as string, "title");
      const { data: quest } = await sb.from("quests").select("title").eq("id", questId).eq("user_id", userId).maybeSingle();
      const { data: deleted, error: delErr } = await sb.from("quests").delete().eq("id", questId).eq("user_id", userId).select("id");
      if (delErr) throw delErr;
      if (!deleted || deleted.length === 0) throw new Error(`quests: delete matched no row for id "${questId}"`);
      await logActivity(sb, userId, "quest_deleted", `Quest deleted: ${quest?.title || "Unknown"}`, 0);
      return;
    }

    // ── TASKS (legacy — all task actions redirect to quests) ─────────────
    // NOTE: create_task / complete_task / update_task / delete_task are
    // handled via ACTION_ALIASES above (→ create_quest / complete_quest /
    // update_quest / delete_quest). These cases are kept as a safety net
    // in case an alias lookup is bypassed (e.g. direct switch fall-through).
    case "create_task": {
      // Redirect: insert as a quest (type "side") instead of the tasks table
      const { data: newTaskQuest, error } = await sb.from("quests").insert({
        user_id: userId,
        title: String(p.title || "New Quest"),
        description: p.description ? String(p.description) : null,
        type: String(p.type && p.type !== "task" && p.type !== "habit" ? p.type : "side"),
        status: "active",
        difficulty: String(p.difficulty || "Normal"),
        xp_reward: Number(p.xp_reward || 25),
        codex_points_reward: 0,
        progress_current: 0,
        progress_target: 1,
        parent_quest_id: p.parent_quest_id ? String(p.parent_quest_id) : null,
      }).select("id").single();
      if (error) throw error;
      if (newTaskQuest?.id) reembedRow(sb, "quests", String(newTaskQuest.id), userId);
      await logActivity(sb, userId, "quest_created", `Quest created (via create_task): ${String(p.title || "New Quest")}`, 0);
      return;
    }

    // ── SKILLS ───────────────────────────────────────────
    case "create_skill":
    case "create_subskill": {
      const insertData: Record<string, unknown> = {
        user_id: userId,
        name: String(p.name || "New Skill"),
        description: String(p.description || ""),
        category: String(p.category || "General"),
        energy_type: String(p.energy_type || "Emerald Flames"),
        tier: Number(p.tier || 1),
        unlocked: true,
        cost: Number(p.cost || 0),
        proficiency: Number(p.proficiency || 0),
        prerequisites: asStringArray(p.prerequisites),
      };
      if (p.parent_skill_id) insertData.parent_skill_id = String(p.parent_skill_id);
      // If parent_skill_name provided but no ID, resolve it
      if (!p.parent_skill_id && p.parent_skill_name) {
        const parentId = await resolveId(sb, userId, "skills", undefined, p.parent_skill_name as string);
        if (parentId) insertData.parent_skill_id = parentId;
      }
      // Beyonder rows must follow the pathway conventions (see createBeyonderPathway). Whatever tier /
      // energy_type / unlocked the model guessed is overridden so a hand-built sequence or ability lands
      // consistently with the rest of the system.
      if (String(insertData.category).toLowerCase() === "beyonder") {
        const seq = parseSeqName(String(insertData.name));
        if (seq) {
          insertData.name = seq.name; insertData.tier = 10 - seq.n;
          insertData.energy_type = `Sequence ${seq.n}`; insertData.unlocked = seq.n === 9;
        } else if (insertData.parent_skill_id) {
          const { data: par } = await sb.from("skills").select("tier, energy_type").eq("id", insertData.parent_skill_id).eq("user_id", userId).maybeSingle();
          if (par && /^sequence \d$/i.test(String(par.energy_type))) {
            insertData.tier = par.tier; insertData.energy_type = "Sub-ability"; insertData.unlocked = false;
          }
        } else {
          insertData.tier = 0;
          insertData.name = String(insertData.name).replace(/\s+pathway$/i, "").trim();
          if (!/^pathway/i.test(String(insertData.description))) insertData.description = `Pathway: ${insertData.description}`.trim();
        }
      }
      const { data: newSkill, error } = await sb.from("skills").insert(insertData).select("id").single();
      if (error) throw error;
      // So the new skill is immediately findable by the quest auto-linker
      // rather than waiting for the next embed-backfill run.
      if (newSkill?.id) reembedRow(sb, "skills", String(newSkill.id), userId);
      const label = insertData.parent_skill_id ? "Subskill" : "Skill";
      await logActivity(sb, userId, "skill_created", `${label} unlocked: ${String(p.name || "New Skill")}`, 0);
      return;
    }

    // One action builds a whole pathway in the standard shape (root + 10 sequences + 30 abilities), all or nothing.
    case "create_beyonder_pathway": {
      const out = await createBeyonderPathway(sb, userId, p);
      await logActivity(sb, userId, "skill_created", `Beyonder pathway created: ${String(p.name ?? "").trim()}`, 0);
      return out;
    }

    case "update_skill": {
      const skillId = await resolveId(sb, userId, "skills", (p.skill_id || p.id) as string, (p.skill_name || p.name) as string);
      const updates: Record<string, unknown> = {};
      for (const key of ["name", "description", "category", "energy_type", "tier", "unlocked", "proficiency"]) {
        if (p[key] !== undefined) updates[key] = p[key];
      }
      updates.updated_at = new Date().toISOString();
      await keepForUndo(sb, userId, "skills", skillId, updates);
      const { data: updated, error } = await sb.from("skills").update(updates).eq("id", skillId).eq("user_id", userId).select("id");
      if (error) throw error;
      if (!updated || updated.length === 0) throw new Error(`skills: update matched no row for id "${skillId}"`);
      if (updates.name !== undefined || updates.description !== undefined) reembedRow(sb, "skills", skillId, userId);
      return;
    }

    case "delete_skill": {
      const skillId = await resolveId(sb, userId, "skills", (p.skill_id || p.id) as string, (p.skill_name || p.name) as string);
      const { data: deleted, error } = await sb.from("skills").delete().eq("id", skillId).eq("user_id", userId).select("id");
      if (error) throw error;
      if (!deleted || deleted.length === 0) throw new Error(`skills: delete matched no row for id "${skillId}"`);
      return;
    }

    // ── JOURNAL ──────────────────────────────────────────
    case "create_journal": {
      const xp = Math.min(50, Math.max(0, Math.round(Number(p.xp_earned) || 10))); // a journal entry is not a quest
      const { data: newEntry, error } = await sb.from("journal_entries").insert({
        user_id: userId,
        title: String(p.title || "New Entry"),
        content: String(p.content || ""),
        tags: asStringArray(p.tags),
        category: String(p.category || "personal"),
        importance: String(p.importance || "medium"),
        mood: p.mood ? String(p.mood) : null,
        xp_earned: xp,
      }).select("id").single();
      if (error) throw error;
      await awardXP(sb, userId, xp);
      await logActivity(sb, userId, "journal_created", `Journal: ${String(p.title || "New Entry")}`, xp);
      if (newEntry?.id) reembedRow(sb, "journal_entries", String(newEntry.id), userId);

      // After successful journal entry insert, tag emotions asynchronously
      if (newEntry?.id) {
        (async () => {
          try {
            await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/mavis-emotion-tag`, {
              method: "POST",
              headers: { "Content-Type": "application/json", Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}` },
              body: JSON.stringify({ journal_entry_id: newEntry.id, content: p.content ?? p.title ?? "", user_id: userId }),
            });
          } catch { /* non-critical */ }
        })();
      }

      return;
    }

    case "update_journal": {
      const entryId = await resolveId(sb, userId, "journal_entries", (p.entry_id || p.id) as string, (p.entry_title || p.title) as string, "title");
      const updates: Record<string, unknown> = {};
      for (const key of ["title", "content", "tags", "category", "importance", "mood"]) {
        if (p[key] !== undefined) updates[key] = key === "tags" ? asStringArray(p[key]) : p[key];
      }
      updates.updated_at = new Date().toISOString();
      await keepForUndo(sb, userId, "journal_entries", entryId, updates);
      const { data: updated, error } = await sb.from("journal_entries").update(updates).eq("id", entryId).eq("user_id", userId).select("id");
      if (error) throw error;
      if (!updated || updated.length === 0) throw new Error(`journal_entries: update matched no row for id "${entryId}"`);
      reembedRow(sb, "journal_entries", entryId, userId);
      return;
    }

    case "delete_journal": {
      const entryId = await resolveId(sb, userId, "journal_entries", (p.entry_id || p.id) as string, (p.entry_title || p.title) as string, "title");
      const { data: deleted, error } = await sb.from("journal_entries").delete().eq("id", entryId).eq("user_id", userId).select("id");
      if (error) throw error;
      if (!deleted || deleted.length === 0) throw new Error(`journal_entries: delete matched no row for id "${entryId}"`);
      return;
    }

    // ── VAULT ────────────────────────────────────────────
    case "create_vault": {
      const { data: vd, error } = await sb.from("vault_entries").insert({
        user_id: userId,
        title: String(p.title || "New Entry"),
        content: String(p.content || ""),
        category: String(p.category || "personal"),
        importance: String(p.importance || "medium"),
        attachments: asStringArray(p.attachments),
      }).select("id").maybeSingle();
      if (error) throw error;
      await logActivity(sb, userId, "vault_created", `Vault: ${String(p.title || "New Entry")}`, 0);
      if (vd?.id) reembedRow(sb, "vault_entries", String(vd.id), userId);
      return { entryId: vd?.id ?? null };
    }

    case "update_vault": {
      // resolveId can still return an unverified id when the caller passed
      // entry_id directly (e.g. a stale/wrong id copied from context) — it
      // only DB-verifies the name-lookup path. .select() + a row-count check
      // catches that case too: an update matching zero rows must be an error,
      // not a silent success.
      const entryId = await resolveId(sb, userId, "vault_entries", (p.entry_id || p.id) as string, (p.entry_title || p.title) as string, "title");
      const updates: Record<string, unknown> = {};
      for (const key of ["title", "content", "category", "importance"]) {
        if (p[key] !== undefined) updates[key] = p[key];
      }
      updates.updated_at = new Date().toISOString();
      await keepForUndo(sb, userId, "vault_entries", entryId, updates);
      const { data: updated, error: updErr } = await sb.from("vault_entries").update(updates).eq("id", entryId).eq("user_id", userId).select("id");
      if (updErr) throw updErr;
      if (!updated || updated.length === 0) throw new Error(`vault_entries: update matched no row for id "${entryId}"`);
      reembedRow(sb, "vault_entries", entryId, userId);
      return;
    }

    case "delete_vault": {
      const entryId = await resolveId(sb, userId, "vault_entries", (p.entry_id || p.id) as string, (p.entry_title || p.title) as string, "title");
      const { data: deleted, error: delErr } = await sb.from("vault_entries").delete().eq("id", entryId).eq("user_id", userId).select("id");
      if (delErr) throw delErr;
      if (!deleted || deleted.length === 0) throw new Error(`vault_entries: delete matched no row for id "${entryId}"`);
      return;
    }

    // ── COUNCILS ─────────────────────────────────────────
    case "create_council_member": {
      const { error } = await sb.from("councils").insert({
        user_id: userId,
        name: String(p.name || "New Member"),
        role: String(p.role || "Member"),
        specialty: p.specialty ? String(p.specialty) : null,
        class: String(p.class || "advisory"),
        notes: String(p.notes || ""),
        avatar: p.avatar ? String(p.avatar) : null,
      });
      if (error) throw error;
      await logActivity(sb, userId, "council_added", `Council member: ${String(p.name || "New Member")}`, 0);
      return;
    }

    case "update_council_member": {
      const memberId = await resolveId(sb, userId, "councils", (p.member_id || p.id) as string, (p.member_name || p.name) as string);
      const updates: Record<string, unknown> = {};
      for (const key of ["name", "role", "specialty", "class", "notes"]) {
        if (p[key] !== undefined) updates[key] = p[key];
      }
      updates.updated_at = new Date().toISOString();
      await keepForUndo(sb, userId, "councils", memberId, updates);
      const { data: updated, error } = await sb.from("councils").update(updates).eq("id", memberId).eq("user_id", userId).select("id");
      if (error) throw error;
      if (!updated || updated.length === 0) throw new Error(`councils: update matched no row for id "${memberId}"`);
      return;
    }

    case "delete_council_member": {
      const memberId = await resolveId(sb, userId, "councils", (p.member_id || p.id) as string, (p.member_name || p.name) as string);
      const { data: deleted, error } = await sb.from("councils").delete().eq("id", memberId).eq("user_id", userId).select("id");
      if (error) throw error;
      if (!deleted || deleted.length === 0) throw new Error(`councils: delete matched no row for id "${memberId}"`);
      return;
    }

    // ── INVENTORY ────────────────────────────────────────
    case "create_inventory_item": {
      // item_type is the flat-dispatch-safe alternate name for "type" — see
      // the identical comment on create_quest for why this is needed.
      const { error } = await sb.from("inventory").insert({
        user_id: userId,
        name: String(p.name || "New Item"),
        description: String(p.description || ""),
        type: String(p.type || p.item_type || "equipment"),
        rarity: String(p.rarity || "common"),
        quantity: Number(p.quantity || 1),
        effect: p.effect ? String(p.effect) : null,
        slot: p.slot ? String(p.slot) : null,
        tier: p.tier ? String(p.tier) : null,
        stat_effects: p.stat_effects || [],
        is_equipped: Boolean(p.is_equipped || false),
      });
      if (error) throw error;
      await logActivity(sb, userId, "item_created", `Item: ${String(p.name || "New Item")}`, 0);
      return;
    }

    case "update_inventory_item": {
      const itemId = await resolveId(sb, userId, "inventory", (p.item_id || p.id) as string, (p.item_name || p.name) as string);
      const updates: Record<string, unknown> = {};
      for (const key of ["name", "description", "type", "rarity", "quantity", "effect", "slot", "tier", "is_equipped", "stat_effects"]) {
        if (p[key] !== undefined) updates[key] = p[key];
      }
      if (p.item_type !== undefined && updates.type === undefined) updates.type = p.item_type;
      await keepForUndo(sb, userId, "inventory", itemId, updates);
      const { data: updated, error } = await sb.from("inventory").update(updates).eq("id", itemId).eq("user_id", userId).select("id");
      if (error) throw error;
      if (!updated || updated.length === 0) throw new Error(`inventory: update matched no row for id "${itemId}"`);
      await logActivity(sb, userId, "item_updated", `Item updated: ${String(p.name || itemId)}`, 0);
      return;
    }

    case "delete_inventory_item": {
      const itemId = await resolveId(sb, userId, "inventory", (p.item_id || p.id) as string, (p.item_name || p.name) as string);
      const { data: deleted, error } = await sb.from("inventory").delete().eq("id", itemId).eq("user_id", userId).select("id");
      if (error) throw error;
      if (!deleted || deleted.length === 0) throw new Error(`inventory: delete matched no row for id "${itemId}"`);
      await logActivity(sb, userId, "item_deleted", "Item removed", 0);
      return;
    }

    // ── ENERGY ───────────────────────────────────────────
    case "update_energy": {
      const energyId = await resolveId(sb, userId, "energy_systems", (p.energy_id || p.id) as string, (p.energy_name || p.energy_type || p.type || p.name) as string, "type");
      const updates: Record<string, unknown> = {};
      for (const key of ["current_value", "max_value", "status", "description", "color", "type"]) {
        if (p[key] !== undefined) updates[key] = p[key];
      }
      // energy_type is the flat-dispatch-safe alternate name for "type".
      if (p.energy_type !== undefined && updates.type === undefined) updates.type = p.energy_type;
      updates.updated_at = new Date().toISOString();
      await keepForUndo(sb, userId, "energy_systems", energyId, updates);
      const { data: updated, error } = await sb.from("energy_systems").update(updates).eq("id", energyId).eq("user_id", userId).select("id");
      if (error) throw error;
      if (!updated || updated.length === 0) throw new Error(`energy_systems: update matched no row for id "${energyId}"`);
      return;
    }

    case "create_energy_system": {
      const { error } = await sb.from("energy_systems").insert({
        user_id: userId,
        type: String(p.type || p.name || "New Energy"),
        current_value: Number(p.current_value ?? 100),
        max_value: Number(p.max_value ?? 100),
        color: String(p.color || "#08C284"),
        description: String(p.description || ""),
        status: String(p.status || "developing"),
      });
      if (error) throw error;
      await logActivity(sb, userId, "energy_created", `Energy system: ${String(p.type || p.name || "New Energy")}`, 0);
      return;
    }

    case "delete_energy": {
      const energyId = await resolveId(sb, userId, "energy_systems", (p.energy_id || p.id) as string, (p.energy_name || p.type || p.name) as string, "type");
      const { data: deleted, error } = await sb.from("energy_systems").delete().eq("id", energyId).eq("user_id", userId).select("id");
      if (error) throw error;
      if (!deleted || deleted.length === 0) throw new Error(`energy_systems: delete matched no row for id "${energyId}"`);
      return;
    }

    // ── ALLIES ───────────────────────────────────────────
    case "create_ally": {
      const { error } = await sb.from("allies").insert({
        user_id: userId,
        name: String(p.name || "New Ally"),
        relationship: String(p.relationship || "ally"),
        level: Number(p.level || 1),
        specialty: String(p.specialty || "General"),
        affinity: Number(p.affinity || 50),
        notes: String(p.notes || ""),
      });
      if (error) throw error;
      await logActivity(sb, userId, "ally_added", `Ally: ${String(p.name || "New Ally")}`, 0);
      return;
    }

    case "update_ally": {
      const allyId = await resolveId(sb, userId, "allies", (p.ally_id || p.id) as string, (p.ally_name || p.name) as string);
      const updates: Record<string, unknown> = {};
      for (const key of ["name", "relationship", "level", "specialty", "affinity", "notes"]) {
        if (p[key] !== undefined) updates[key] = p[key];
      }
      await keepForUndo(sb, userId, "allies", allyId, updates);
      const { data: updated, error } = await sb.from("allies").update(updates).eq("id", allyId).eq("user_id", userId).select("id");
      if (error) throw error;
      if (!updated || updated.length === 0) throw new Error(`allies: update matched no row for id "${allyId}"`);
      return;
    }

    case "delete_ally": {
      const allyId = await resolveId(sb, userId, "allies", (p.ally_id || p.id) as string, (p.ally_name || p.name) as string);
      const { data: deleted, error } = await sb.from("allies").delete().eq("id", allyId).eq("user_id", userId).select("id");
      if (error) throw error;
      if (!deleted || deleted.length === 0) throw new Error(`allies: delete matched no row for id "${allyId}"`);
      await logActivity(sb, userId, "ally_deleted", "Ally removed", 0);
      return;
    }

    // ── RITUALS ──────────────────────────────────────────
    // create_ritual/update_ritual/delete_ritual had NO handler here at all
    // despite promptBuilder.ts, mavis-persona-router, and telegram-webhook
    // all documenting them as real action types — every real call has always
    // returned "unknown action type". complete_ritual already works, but via
    // an entirely different mechanism (toolDispatch.ts's native Claude
    // tool-calling, not this :::ACTION{}::: + mavis-actions pipeline).
    // Found via vantara-crud-update-fix-brief.md follow-up ("fix all
    // problems" sweep, out-of-scope items).
    case "create_ritual": {
      const { error } = await sb.from("rituals").insert({
        user_id: userId,
        name: String(p.name || "New Ritual"),
        description: p.description ? String(p.description) : "",
        // ritual_type is the flat-dispatch-safe alternate name for "type" —
        // see the comment on create_quest above for why "type" itself
        // can't be used as a params key.
        type: String(p.ritual_type || p.type || "other"),
        category: p.category ? String(p.category) : null,
        xp_reward: Number(p.xp_reward ?? 25),
      });
      if (error) throw error;
      await logActivity(sb, userId, "ritual_created", `Ritual created: ${String(p.name || "New Ritual")}`, 0);
      return;
    }

    case "update_ritual": {
      const ritualId = await resolveId(sb, userId, "rituals", (p.ritual_id || p.id) as string, (p.ritual_name || p.name) as string, "name");
      const updates: Record<string, unknown> = {};
      for (const key of ["name", "description", "type", "category", "xp_reward"]) {
        if (p[key] !== undefined) updates[key] = p[key];
      }
      if (p.ritual_type !== undefined && updates.type === undefined) updates.type = p.ritual_type;
      await keepForUndo(sb, userId, "rituals", ritualId, updates);
      const { data: updated, error } = await sb.from("rituals").update(updates).eq("id", ritualId).eq("user_id", userId).select("id");
      if (error) throw error;
      if (!updated || updated.length === 0) throw new Error(`rituals: update matched no row for id "${ritualId}"`);
      return;
    }

    case "delete_ritual": {
      const ritualId = await resolveId(sb, userId, "rituals", (p.ritual_id || p.id) as string, (p.ritual_name || p.name) as string, "name");
      const { data: deleted, error } = await sb.from("rituals").delete().eq("id", ritualId).eq("user_id", userId).select("id");
      if (error) throw error;
      if (!deleted || deleted.length === 0) throw new Error(`rituals: delete matched no row for id "${ritualId}"`);
      await logActivity(sb, userId, "ritual_deleted", "Ritual removed", 0);
      return;
    }

    // ── PROFILE ──────────────────────────────────────────
    case "update_profile": {
      const updates: Record<string, unknown> = {};
      for (const key of PROFILE_ALLOWED) {
        if (p[key] !== undefined) updates[key] = p[key];
      }
      if (Object.keys(updates).length === 0) return;
      const { error } = await sb.from("profiles").update(updates).eq("id", userId);
      if (error) throw error;
      await logActivity(sb, userId, "profile_updated", `Profile updated: ${Object.keys(updates).join(", ")}`, 0);
      return;
    }

    // Saves a health entry when values are given, then pays that date's health XP once.
    case "log_health_metric":
    case "claim_health_xp": {
      const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
      const date = /^\d{4}-\d{2}-\d{2}$/.test(String(p.date)) ? String(p.date) : today;
      if (actionType === "log_health_metric") {
        // Chat says "workout"; the XP, essence and review code read "workout_minutes".
        const metric = String(p.metric_type ?? "").toLowerCase().replace(/^(workout|training)$/, "workout_minutes");
        const value = Number(p.value);
        const { data: row } = await sb.from("health_metrics").select("raw_data").eq("user_id", userId).eq("date", date).eq("source", "chat").maybeSingle();
        const entry: Record<string, unknown> = { user_id: userId, date, source: "chat", raw_data: { ...(row?.raw_data ?? {}), [metric || "note"]: p.value ?? p.notes ?? true } };
        if (metric === "sleep" && value > 0) entry.sleep_duration_minutes = Math.round(value * 60);
        if (metric === "hrv" && value > 0) entry.hrv_avg = value;
        const { error } = await sb.from("health_metrics").upsert(entry, { onConflict: "user_id,date,source" });
        if (error) throw error;
      }
      const { data: rows, error: readErr } = await sb.from("health_metrics").select("sleep_duration_minutes, raw_data").eq("user_id", userId).eq("date", date);
      if (readErr) throw readErr;
      if (!rows?.length) throw new Error(`No health entry for ${date}.`);
      const marker = `Health log ${date}`;
      const { data: paid } = await sb.from("activity_log").select("xp_amount").eq("user_id", userId).eq("event_type", "health_xp").like("description", `${marker}%`);
      const already = (paid ?? []).reduce((sum: number, r: any) => sum + Number(r.xp_amount || 0), 0);
      // A later entry with more sleep tops the day up to the higher amount.
      const due = Math.max(0, healthXp(Math.max(...rows.map((r: any) => Number(r.sleep_duration_minutes) || 0)))
        + workoutXp(Math.max(...rows.map((r: any) => Number(r.raw_data?.workout_minutes) || 0))) - already);
      if (due > 0) {
        await awardXP(sb, userId, due);
        await logActivity(sb, userId, "health_xp", `${marker}: +${due} XP`, due);
      }
      return { date, xp_paid: due, note: due > 0 ? `+${due} XP for your ${date} health entry.` : undefined };
    }

    case "add_competitor": {
      const { error } = await sb.from("mavis_competitors").insert({ user_id: userId, name: String(p.name ?? "Competitor"), url: String(p.url ?? ""), notes: p.notes ? String(p.notes) : null });
      if (error) throw error;
      return { note: `Now tracking ${p.name}.` };
    }
    case "update_competitor": {
      const { data, error } = await sb.from("mavis_competitors").update({ notes: String(p.notes ?? ""), updated_at: new Date().toISOString() }).eq("id", String(p.competitor_id)).eq("user_id", userId).select("id");
      if (error) throw error;
      if (!data?.length) throw new Error("No competitor with that id.");
      return;
    }
    case "create_mavis_goal": {
      const { error } = await sb.from("mavis_goals").insert({ user_id: userId, objective: String(p.objective ?? ""), context: p.context ? String(p.context) : null, status: String(p.status || "active") });
      if (error) throw error;
      return { note: `Goal saved: ${p.objective}` };
    }
    case "update_mavis_goal": {
      const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };
      for (const key of ["objective", "context", "status"]) if (p[key] !== undefined) updates[key] = p[key];
      await keepForUndo(sb, userId, "mavis_goals", String(p.goal_id), updates);
      const { data, error } = await sb.from("mavis_goals").update(updates).eq("id", String(p.goal_id)).eq("user_id", userId).select("id");
      if (error) throw error;
      if (!data?.length) throw new Error("No goal with that id.");
      return;
    }
    case "log_time": {
      const { error } = await sb.from("time_logs").insert({ user_id: userId, description: String(p.description ?? "Work"), project: p.project ? String(p.project) : null, started_at: String(p.started_at || new Date().toISOString()), ended_at: p.ended_at ? String(p.ended_at) : null, duration_seconds: Number(p.duration_seconds) || null });
      if (error) throw error;
      return;
    }
    case "complete_ritual": {
      const id = await resolveId(sb, userId, "rituals", p.ritual_id as string, (p.ritual_name || p.name) as string);
      const { data: ritual, error } = await sb.from("rituals").select("streak, last_completed, xp_reward, name").eq("id", id).eq("user_id", userId).maybeSingle();
      if (error) throw error;
      if (!ritual) throw new Error("No ritual with that id.");
      const day = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: "America/New_York" });
      const last = ritual.last_completed ? day(new Date(ritual.last_completed)) : "";
      if (last === day(new Date())) return { note: `${ritual.name} was already done today.`, xp_paid: 0 };
      const streak = last === day(new Date(Date.now() - 86_400_000)) ? Number(ritual.streak || 0) + 1 : 1;
      const xp = Math.min(60, Number(ritual.xp_reward) || 20);
      const { error: upErr } = await sb.from("rituals").update({ completed: true, streak, last_completed: new Date().toISOString() }).eq("id", id);
      if (upErr) throw upErr;
      await awardXP(sb, userId, xp);
      await logActivity(sb, userId, "ritual_completed", `Ritual: ${ritual.name} (streak ${streak})`, xp);
      return { note: `${ritual.name} done, +${xp} XP, streak ${streak}.`, xp_paid: xp };
    }

    // ── XP ───────────────────────────────────────────────
    case "award_xp": {
      const amount = Number(p.amount || 0);
      await awardXP(sb, userId, amount);
      await logActivity(sb, userId, "xp_awarded", `MAVIS awarded ${amount} XP`, amount);
      return;
    }

    // ── TRANSFORMATIONS ─────────────────────────────────
    case "create_transformation": {
      const { error } = await sb.from("transformations").insert({
        user_id: userId,
        name: String(p.name || "New Form"),
        tier: String(p.tier || "Base"),
        form_order: Number(p.form_order || 0),
        bpm_range: String(p.bpm_range || "65–75"),
        energy: String(p.energy || "Ki"),
        jjk_grade: String(p.jjk_grade || "Special Grade"),
        op_tier: String(p.op_tier || "God Tier"),
        description: p.description ? String(p.description) : null,
        category: p.category ? String(p.category) : null,
        unlocked: Boolean(p.unlocked ?? false),
        active_buffs: p.active_buffs || [],
        passive_buffs: p.passive_buffs || [],
        abilities: p.abilities || [],
      });
      if (error) throw error;
      await logActivity(sb, userId, "transformation_created", `Form created: ${String(p.name || "New Form")}`, 0);
      return;
    }

    case "update_transformation": {
      const transformId = await resolveId(sb, userId, "transformations", (p.transformation_id || p.id) as string, (p.transformation_name || p.name) as string);
      const updates: Record<string, unknown> = {};
      for (const key of ["name", "tier", "form_order", "bpm_range", "energy", "jjk_grade", "op_tier", "description", "category", "unlocked", "active_buffs", "passive_buffs", "abilities"]) {
        if (p[key] !== undefined) updates[key] = p[key];
      }
      await keepForUndo(sb, userId, "transformations", transformId, updates);
      const { data: updated, error } = await sb.from("transformations").update(updates).eq("id", transformId).eq("user_id", userId).select("id");
      if (error) throw error;
      if (!updated || updated.length === 0) throw new Error(`transformations: update matched no row for id "${transformId}"`);
      await logActivity(sb, userId, "transformation_updated", `Form updated: ${String(p.name || transformId)}`, 0);
      return;
    }

    case "delete_transformation": {
      const transformId = await resolveId(sb, userId, "transformations", (p.transformation_id || p.id) as string, (p.transformation_name || p.name) as string);
      const { data: deleted, error } = await sb.from("transformations").delete().eq("id", transformId).eq("user_id", userId).select("id");
      if (error) throw error;
      if (!deleted || deleted.length === 0) throw new Error(`transformations: delete matched no row for id "${transformId}"`);
      await logActivity(sb, userId, "transformation_deleted", "Form deleted", 0);
      return;
    }

    // ── STORE ITEMS ──────────────────────────────────────
    case "create_store_item": {
      const { error } = await sb.from("store_items").insert({
        user_id: userId,
        name: String(p.name || "New Item"),
        description: String(p.description || ""),
        price: Number(p.price || 100),
        currency: String(p.currency || "Codex Points"),
        rarity: String(p.rarity || "common"),
        category: String(p.category || "consumable"),
        effect: p.effect ? String(p.effect) : null,
        req_level: p.req_level ? Number(p.req_level) : null,
        req_rank: p.req_rank ? String(p.req_rank) : null,
      });
      if (error) throw error;
      await logActivity(sb, userId, "store_item_created", `Store item: ${String(p.name || "New Item")}`, 0);
      return;
    }

    case "update_store_item": {
      // promptBuilder.ts documents "store_item_id" (not "item_id") for this
      // action — was missing here, so real update_store_item calls fell
      // back to (usually failing) name matching. Found via
      // vantara-crud-update-fix-brief.md follow-up.
      const itemId = await resolveId(sb, userId, "store_items", (p.item_id || p.store_item_id || p.id) as string, (p.item_name || p.name) as string);
      const updates: Record<string, unknown> = {};
      for (const key of ["name", "description", "price", "currency", "rarity", "category", "effect", "req_level", "req_rank"]) {
        if (p[key] !== undefined) updates[key] = p[key];
      }
      updates.updated_at = new Date().toISOString();
      await keepForUndo(sb, userId, "store_items", itemId, updates);
      const { data: updated, error } = await sb.from("store_items").update(updates).eq("id", itemId).eq("user_id", userId).select("id");
      if (error) throw error;
      if (!updated || updated.length === 0) throw new Error(`store_items: update matched no row for id "${itemId}"`);
      return;
    }

    case "delete_store_item": {
      const itemId = await resolveId(sb, userId, "store_items", (p.item_id || p.store_item_id || p.id) as string, (p.item_name || p.name) as string);
      const { data: deleted, error } = await sb.from("store_items").delete().eq("id", itemId).eq("user_id", userId).select("id");
      if (error) throw error;
      if (!deleted || deleted.length === 0) throw new Error(`store_items: delete matched no row for id "${itemId}"`);
      return;
    }

    // ── RANKINGS PROFILES ────────────────────────────────
    case "create_ranking":
    case "create_ranking_profile":
    case "add_ranking":
    case "add_to_rankings": {
      const { error } = await sb.from("rankings_profiles").insert({
        user_id: userId,
        display_name: String(p.display_name || p.name || "Unknown"),
        role: String(p.role || "npc"),
        rank: String(p.rank || "D"),
        level: Number(p.level || 1),
        jjk_grade: String(p.jjk_grade || "G4"),
        op_tier: String(p.op_tier || "Local"),
        gpr: Number(p.gpr || 1000),
        pvp: Number(p.pvp || 5000),
        influence: String(p.influence || "Local"),
        notes: String(p.notes || ""),
        is_self: Boolean(p.is_self || false),
      });
      if (error) throw error;
      await logActivity(sb, userId, "ranking_created", `Ranking: ${String(p.display_name || p.name || "Unknown")}`, 0);
      return;
    }

    case "update_ranking":
    case "update_ranking_profile": {
      const rankingId = await resolveId(sb, userId, "rankings_profiles", (p.ranking_id || p.profile_id || p.id) as string, (p.ranking_name || p.display_name || p.name) as string, "display_name");
      const updates: Record<string, unknown> = {};
      for (const key of ["display_name", "role", "rank", "level", "jjk_grade", "op_tier", "gpr", "pvp", "influence", "notes", "is_self"]) {
        if (p[key] !== undefined) updates[key] = p[key];
      }
      if (p.name !== undefined && !updates.display_name) updates.display_name = p.name;
      updates.updated_at = new Date().toISOString();
      await keepForUndo(sb, userId, "rankings_profiles", rankingId, updates);
      const { data: updated, error } = await sb.from("rankings_profiles").update(updates).eq("id", rankingId).eq("user_id", userId).select("id");
      if (error) throw error;
      if (!updated || updated.length === 0) throw new Error(`rankings_profiles: update matched no row for id "${rankingId}"`);
      await logActivity(sb, userId, "ranking_updated", `Ranking updated: ${String(p.display_name || p.name || rankingId)}`, 0);
      return;
    }

    case "delete_ranking":
    case "delete_ranking_profile": {
      const rankingId = await resolveId(sb, userId, "rankings_profiles", (p.ranking_id || p.profile_id || p.id) as string, (p.ranking_name || p.display_name || p.name) as string, "display_name");
      const { data: deleted, error } = await sb.from("rankings_profiles").delete().eq("id", rankingId).eq("user_id", userId).select("id");
      if (error) throw error;
      if (!deleted || deleted.length === 0) throw new Error(`rankings_profiles: delete matched no row for id "${rankingId}"`);
      await logActivity(sb, userId, "ranking_deleted", "Ranking removed", 0);
      return;
    }

    // ── PERSONA FORGE ────────────────────────────────────
    case "forge_persona":
    case "create_persona":
    case "new_persona":
    case "add_persona": {
      const description = String(p.description || p.prompt || p.spec || p.name || "").trim();
      if (!description) throw new Error("forge_persona requires a 'description' parameter");
      const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
      const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
      const res = await fetch(`${supabaseUrl}/functions/v1/mavis-persona-forge`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${serviceRoleKey}`,
          "apikey": serviceRoleKey,
        },
        body: JSON.stringify({ user_id: userId, description }),
        signal: AbortSignal.timeout(90_000),
      });
      if (!res.ok) {
        const txt = await res.text();
        throw new Error(`persona-forge failed (${res.status}): ${txt}`);
      }
      const data = await res.json();
      if (data?.error) throw new Error(typeof data.error === "string" ? data.error : JSON.stringify(data.error));
      const personaName = data?.persona?.name || "New Persona";
      await logActivity(sb, userId, "persona_forged", `Persona forged via MAVIS: ${personaName}`, 0);
      return;
    }

    case "delete_persona": {
      const personaId = await resolveId(sb, userId, "personas", (p.persona_id || p.id) as string, (p.persona_name || p.name) as string);
      const { data: updated, error } = await sb.from("personas").update({ is_active: false }).eq("id", personaId).eq("user_id", userId).select("id");
      if (error) throw error;
      if (!updated || updated.length === 0) throw new Error(`personas: archive matched no row for id "${personaId}"`);
      await logActivity(sb, userId, "persona_deleted", `Persona archived: ${String(p.persona_name || p.name || personaId)}`, 0);
      return;
    }

    // ── BPM SESSION ──────────────────────────────────────
    case "log_bpm_session": {
      const { error } = await sb.from("bpm_sessions").insert({
        user_id: userId,
        bpm: Number(p.bpm || 72),
        duration: Number(p.duration || 0),
        form: String(p.form || "Base"),
        mood: p.mood ? String(p.mood) : null,
        notes: p.notes ? String(p.notes) : null,
      });
      if (error) throw error;
      await logActivity(sb, userId, "bpm_logged", `BPM session: ${p.bpm}bpm`, 0);
      return;
    }

    // ── GOAL — autonomous multi-step agentic execution ────────────────
    // MAVIS queues a goal task. The task executor runs it every 15 min:
    // plan → act → observe → re-plan until objective is achieved.
    case "goal":
    case "set_goal":
    case "autonomous_goal":
    case "run_goal": {
      const objective = String(p.objective ?? p.goal ?? p.description ?? (action as any).objective ?? "").trim();
      if (!objective) throw new Error("goal requires an 'objective' parameter");
      const context = String(p.context ?? (action as any).context ?? "").trim();
      const { error } = await sb.from("mavis_tasks").insert({
        user_id: userId,
        type: "goal",
        description: `GOAL: ${objective.slice(0, 120)}`,
        payload: { objective, context, created_from: "mavis-actions" },
        status: "pending",
      });
      if (error) throw error;

      // Insert into mavis_goals for tracking + fire decomposition engine
      const { data: goalRecord } = await sb.from("mavis_goals").insert({
        user_id:   userId,
        objective: objective.slice(0, 500),
        context:   context.slice(0, 500),
        status:    "active",
      }).select("id").single();

      // Fire goal decomposition engine asynchronously (non-blocking)
      if (goalRecord?.id) {
        const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
        const serviceKey  = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
        fetch(`${supabaseUrl}/functions/v1/mavis-goal-engine`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${serviceKey}` },
          body: JSON.stringify({ goal_id: goalRecord.id, objective, context, user_id: userId }),
        }).catch(() => {});
      }

      await logActivity(sb, userId, "goal_queued", `Autonomous goal: ${objective.slice(0, 80)}`, 0);
      return;
    }

    // ── COUNCIL NOTIFY — direct Telegram from a council member ──────────
    case "council_notify": {
      const msg = String(p.message ?? (action as any).message ?? "").slice(0, 1000);
      if (!msg) break;
      const botToken = Deno.env.get("TELEGRAM_BOT_TOKEN");
      const chatId   = Deno.env.get("TELEGRAM_OPERATOR_CHAT_ID");
      if (botToken && chatId) {
        await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ chat_id: chatId, text: msg }),
          signal: AbortSignal.timeout(15_000),
        });
        await logActivity(sb, userId, "council_notify", `Council alert: ${msg.slice(0, 80)}`, 1);
      }
      break;
    }

    // ── NORA TWEET — queue for confirmation then fire via task executor ──
    case "nora_tweet": {
      const content = String(p.content ?? (action as any).content ?? "").slice(0, 280);
      if (!content) throw new Error("nora_tweet requires content");
      const { error } = await sb.from("mavis_tasks").insert({
        user_id: userId,
        type: "nora_tweet",
        description: `Nora tweet: "${content.slice(0, 60)}${content.length > 60 ? "…" : ""}"`,
        payload: { content, reply_to_tweet_id: p.replyToTweetId ?? (action as any).replyToTweetId ?? null },
        status: "requires_confirmation",
      });
      if (error) throw error;
      await logActivity(sb, userId, "nora_tweet_queued", `Tweet queued: ${content.slice(0, 60)}`, 0);
      return;
    }

    // ── PROPOSE PRODUCT — queue for operator approval ──────────────────
    case "propose_product": {
      const title       = String(p.title ?? (action as any).title ?? "New Product");
      const description = String(p.description ?? (action as any).description ?? "");
      const priceCents  = Number(p.price_cents ?? (action as any).price_cents ?? 2900);
      const payload = { ...p, ...(action as any), type: "propose_product", title, description, price_cents: priceCents };
      const { error } = await sb.from("mavis_tasks").insert({
        user_id: userId,
        type: "create_product",
        description: `Product proposal: "${title}" — $${(priceCents / 100).toFixed(2)}`,
        payload,
        status: "requires_confirmation",
      });
      if (error) throw error;
      await logActivity(sb, userId, "product_proposed", `Product proposed: ${title}`, 0);
      return;
    }

    // ── THE OASIS ────────────────────────────────────────
    case "oasis_propose": {
      const pitch = toPitch(p.name ?? p.title, p.kind, p.about ?? p.description, "MAVIS");
      if (!pitch) throw new Error("A name is required");
      if (!(await savePitches(sb, userId, [pitch])).length) throw new Error("That place is already in the plans, or too many ideas are waiting");
      return;
    }

    // ── KNOWLEDGE GRAPH ──────────────────────────────────
    case "create_note":
    case "new_note":
    case "add_note": {
      const now = new Date().toISOString();
      const { data: noteData, error } = await sb.from("mavis_notes").insert({
        user_id: userId,
        title: String(p.title || "Untitled Note"),
        content: String(p.content || ""),
        tags: asStringArray(p.tags),
        aliases: asStringArray(p.aliases),
        properties: (p.properties && typeof p.properties === "object") ? p.properties : {},
        created_at: now,
        updated_at: now,
      }).select("id").single();
      if (error) throw error;
      await logActivity(sb, userId, "note_created", `Note created: ${String(p.title || "Untitled Note")}`, 0);
      return;
    }

    case "update_note":
    case "edit_note": {
      const noteId = await resolveId(sb, userId, "mavis_notes", (p.note_id || p.id) as string, (p.note_title || p.title) as string, "title");
      // Snapshot current version before updating — also serves as existence check.
      const { data: current, error: findErr } = await sb.from("mavis_notes").select("title,content").eq("id", noteId).eq("user_id", userId).maybeSingle();
      if (findErr) throw findErr;
      if (!current) throw new Error(`mavis_notes: no note found for id "${noteId}"`);
      const { data: lastVer } = await sb.from("mavis_note_versions").select("version_number").eq("note_id", noteId).order("version_number", { ascending: false }).limit(1).maybeSingle();
      const nextVer = ((lastVer?.version_number as number) ?? 0) + 1;
      await sb.from("mavis_note_versions").insert({
        note_id: noteId,
        title: current.title,
        content: current.content,
        version_number: nextVer,
      });
      const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };
      if (p.title !== undefined) updates.title = String(p.title);
      if (p.content !== undefined) updates.content = String(p.content);
      if (p.tags !== undefined) updates.tags = asStringArray(p.tags);
      if (p.aliases !== undefined) updates.aliases = asStringArray(p.aliases);
      if (p.properties !== undefined && typeof p.properties === "object") updates.properties = p.properties;
      await keepForUndo(sb, userId, "mavis_notes", noteId, updates);
      const { data: updated, error: updErr } = await sb.from("mavis_notes").update(updates).eq("id", noteId).eq("user_id", userId).select("id");
      if (updErr) throw updErr;
      if (!updated || updated.length === 0) throw new Error(`mavis_notes: update matched no row for id "${noteId}"`);
      await logActivity(sb, userId, "note_updated", `Note updated: ${String(p.title || noteId)}`, 0);
      return;
    }

    case "delete_note":
    case "remove_note": {
      const noteId = await resolveId(sb, userId, "mavis_notes", (p.note_id || p.id) as string, (p.note_title || p.title) as string, "title");
      await sb.from("mavis_note_links").delete().or(`source_note_id.eq.${noteId},target_note_id.eq.${noteId}`);
      await sb.from("mavis_note_versions").delete().eq("note_id", noteId);
      const { data: deleted, error } = await sb.from("mavis_notes").delete().eq("id", noteId).eq("user_id", userId).select("id");
      if (error) throw error;
      if (!deleted || deleted.length === 0) throw new Error(`mavis_notes: delete matched no row for id "${noteId}"`);
      await logActivity(sb, userId, "note_deleted", `Note deleted: ${String(p.title || noteId)}`, 0);
      return;
    }

    case "link_notes":
    case "add_note_link": {
      const sourceId = await resolveId(sb, userId, "mavis_notes", p.source_note_id as string, p.source_note as string, "title");
      const targetId = await resolveId(sb, userId, "mavis_notes", p.target_note_id as string, p.target_note as string, "title");
      if (!sourceId || !targetId) throw new Error("link_notes: could not resolve source or target note");
      const { error } = await sb.from("mavis_note_links").insert({
        source_note_id: sourceId,
        target_note_id: targetId,
        type: String(p.type || "relates_to"),
        description: p.description ? String(p.description) : null,
      });
      if (error) throw error;
      return;
    }

    case "unlink_notes":
    case "remove_note_link": {
      const linkId = p.link_id ? String(p.link_id) : null;
      let deleted: unknown[] | null;
      let delErr: unknown;
      if (linkId) {
        ({ data: deleted, error: delErr } = await sb.from("mavis_note_links").delete().eq("id", linkId).select("id"));
      } else {
        const sourceId = await resolveId(sb, userId, "mavis_notes", p.source_note_id as string, p.source_note as string, "title");
        const targetId = await resolveId(sb, userId, "mavis_notes", p.target_note_id as string, p.target_note as string, "title");
        ({ data: deleted, error: delErr } = await sb.from("mavis_note_links").delete().eq("source_note_id", sourceId).eq("target_note_id", targetId).select("id"));
      }
      if (delErr) throw delErr;
      if (!deleted || deleted.length === 0) throw new Error("mavis_note_links: no matching link found to remove");
      return;
    }

    // ── CONTACTS ─────────────────────────────────────────────────────────
    // The contacts table (20260517200000_new_features.sql) has no email/
    // phone/company/role columns, but promptBuilder.ts's create_contact
    // example documents all four — they used to validate but silently drop
    // on the floor. Rather than a migration (off-limits without explicit
    // instruction — see CLAUDE.md), they're folded into the existing
    // "profile" jsonb column instead, which the UI can already read.
    case "create_contact":
    case "add_contact":
    case "new_contact": {
      const suppliedProfile = (p.profile && typeof p.profile === "object") ? p.profile as Record<string, unknown> : {};
      const profile: Record<string, unknown> = { ...suppliedProfile };
      if (p.email !== undefined) profile.email = p.email;
      if (p.phone !== undefined) profile.phone = p.phone;
      if (p.company !== undefined) profile.company = p.company;
      if (p.role !== undefined) profile.role = p.role;
      const { error } = await sb.from("contacts").insert({
        user_id: userId,
        name: String(p.name || "New Contact"),
        relationship_type: String(p.relationship_type || p.relationship || "personal"),
        last_contact_at: p.last_contact_at ? String(p.last_contact_at) : null,
        follow_up_date: p.follow_up_date ? String(p.follow_up_date) : null,
        notes: String(p.notes || ""),
        tags: asStringArray(p.tags),
        profile,
      });
      if (error) throw error;
      await logActivity(sb, userId, "contact_created", `Contact added: ${String(p.name || "New Contact")}`, 0);
      return;
    }

    case "update_contact":
    case "edit_contact": {
      const contactId = await resolveId(sb, userId, "contacts", (p.contact_id || p.id) as string, (p.contact_name || p.name) as string);
      if (p.email !== undefined || p.phone !== undefined || p.company !== undefined || p.role !== undefined) {
        const { data: existing } = await sb.from("contacts").select("profile").eq("id", contactId).eq("user_id", userId).maybeSingle();
        const mergedProfile: Record<string, unknown> = { ...((existing?.profile && typeof existing.profile === "object") ? existing.profile : {}) };
        if (p.email !== undefined) mergedProfile.email = p.email;
        if (p.phone !== undefined) mergedProfile.phone = p.phone;
        if (p.company !== undefined) mergedProfile.company = p.company;
        if (p.role !== undefined) mergedProfile.role = p.role;
        p.profile = mergedProfile;
      }
      const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };
      for (const key of ["name", "relationship_type", "last_contact_at", "follow_up_date", "notes", "tags", "profile"]) {
        if (p[key] !== undefined) updates[key] = key === "tags" ? asStringArray(p[key]) : p[key];
      }
      await keepForUndo(sb, userId, "contacts", contactId, updates);
      const { data: updated, error } = await sb.from("contacts").update(updates).eq("id", contactId).eq("user_id", userId).select("id");
      if (error) throw error;
      if (!updated || updated.length === 0) throw new Error(`contacts: update matched no row for id "${contactId}"`);
      return;
    }

    case "log_contact":
    case "log_interaction":
    case "contact_interaction": {
      const contactId = await resolveId(sb, userId, "contacts", (p.contact_id || p.id) as string, (p.contact_name || p.name) as string);
      if (!contactId) return;
      await sb.from("contact_interactions").insert({
        user_id: userId,
        contact_id: contactId,
        interaction_type: String(p.interaction_type || p.type || "note"),
        notes: String(p.notes || p.content || ""),
        sentiment: String(p.sentiment || "neutral"),
      });
      // Bump last_contact_at and interaction_count
      const { data: contact } = await sb.from("contacts").select("interaction_count").eq("id", contactId).eq("user_id", userId).single();
      await sb.from("contacts").update({
        last_contact_at: new Date().toISOString(),
        interaction_count: Number(contact?.interaction_count ?? 0) + 1,
        updated_at: new Date().toISOString(),
      }).eq("id", contactId).eq("user_id", userId);
      return;
    }

    // ── LOG EXPENSE ──────────────────────────────────────────────────────
    case "log_expense":
    case "expense": {
      const description = String(p.description ?? p.title ?? (action as any).description ?? "").trim();
      const amount      = Number(p.amount ?? (action as any).amount ?? 0);
      if (!description || amount <= 0) throw new Error("expense requires description and amount > 0");
      const { error } = await sb.from("mavis_expenses").insert({
        user_id:      userId,
        description:  description.slice(0, 200),
        amount,
        currency:     String(p.currency ?? "USD"),
        category:     String(p.category ?? "general"),
        source:       String(p.source ?? ""),
        expense_date: p.date ? String(p.date) : new Date().toISOString().slice(0, 10),
      });
      if (error) throw error;
      await logActivity(sb, userId, "expense_logged", `Expense: $${amount.toFixed(2)} — ${description.slice(0, 60)}`, 0);
      return;
    }

    case "run_code":
    case "execute_code": {
      const code = String(p.code ?? "").trim();
      if (!code) throw new Error("run_code requires a 'code' parameter");

      const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
      const serviceKey  = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

      const res = await fetch(`${supabaseUrl}/functions/v1/mavis-code-exec`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${serviceKey}` },
        body: JSON.stringify({ code }),
      });
      if (!res.ok) throw new Error(`Code exec service error (${res.status})`);

      const data = await res.json();
      if (data.error) throw new Error(`Runtime error: ${data.error}`);

      // Persist result as a knowledge note so MAVIS can reference it in context
      const timestamp = new Date().toISOString().slice(0, 16).replace("T", " ");
      const resultNote = [
        "```javascript",
        code.slice(0, 2000),
        "```",
        "",
        "**Output:**",
        "```",
        ...(data.output ?? []),
        data.result !== undefined ? `\nReturn: ${data.result}` : "",
        "```",
      ].join("\n");

      await sb.from("mavis_notes").insert({
        user_id:    userId,
        title:      `[CODE] ${timestamp}`,
        content:    resultNote.slice(0, 8000),
        tags:       ["code-execution", "auto"],
        aliases:    [],
        properties: { skip_sr: true, source: "code_exec" },
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }).catch(() => {});

      return;
    }

    case "generate_image":
    case "image_gen":
    case "create_image": {
      const prompt = String(p.prompt ?? p.description ?? "").trim();
      if (!prompt) throw new Error("generate_image requires a 'prompt' parameter");
      const aspectRatio = String(p.aspect_ratio ?? "1:1");
      const saveToVault = p.save_to_vault !== false;

      const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
      const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
      const wantsNsfw = p.nsfw === true || p.provider === "promptchan";

      let imageUrl = "";
      let imageb64 = "";
      let note = "";

      // Delegates actual pixel generation to mavis-image-gen, which has a
      // full multi-provider cascade (Lovable/Imagen4/FluxPro/ModelsLab/
      // OpenAI/StableDiffusion/Pollinations, plus PromptChan when
      // explicitly selected via provider:"promptchan" or the nsfw:true
      // shorthand) — Pollinations is always available with zero keys
      // configured, so the automatic cascade practically always succeeds.
      // This used to call Gemini Imagen directly and inline, which meant
      // this action never benefited from any of mavis-image-gen's other
      // providers and degraded to "just save the prompt as text" whenever
      // GEMINI_API_KEY wasn't set.
      try {
        const genRes = await fetch(`${supabaseUrl}/functions/v1/mavis-image-gen`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${serviceKey}` },
          body: JSON.stringify({ prompt, aspect_ratio: aspectRatio, provider: p.provider, nsfw: wantsNsfw, userId }),
          signal: AbortSignal.timeout(120_000),
        });
        if (genRes.ok) {
          const genData = await genRes.json();
          const url = String(genData?.url ?? "");
          if (url.startsWith("data:image/")) {
            imageb64 = url.split(",")[1] ?? "";
            imageUrl = url;
          } else if (url) {
            imageUrl = url;
          }
        }
      } catch {
        // fall through to vault fallback
      }

      // Fallback: save prompt to vault for manual creation
      if (!imageUrl) {
        note = wantsNsfw
          ? "PromptChan is unavailable (check PROMPTCHAN_API_KEY in Supabase secrets). Prompt saved to vault."
          : "Image generation is currently unavailable. Prompt saved to vault.";
        if (saveToVault) {
          await sb.from("vault_entries").insert({
            user_id: userId,
            title: `[Image Prompt] ${prompt.slice(0, 60)}`,
            content: `**Prompt:** ${prompt}\n\n**Aspect Ratio:** ${aspectRatio}\n\n*Awaiting manual image generation.*`,
            category: "image-prompt",
          }).catch(() => {});
        }
        return { note, prompt, aspect_ratio: aspectRatio };
      }

      // Upload image to vault-media storage if we have base64
      if (saveToVault && imageb64) {
        try {
          const bytes = Uint8Array.from(atob(imageb64), c => c.charCodeAt(0));
          const fileName = `mavis-gen-${Date.now()}.png`;
          const storagePath = `${userId}/${fileName}`;
          await sb.storage.from("vault-media").upload(storagePath, bytes.buffer, { contentType: "image/png" });
          // vault-media is private — a public URL 400s. Sign it.
          const { data: signedData } = await sb.storage
            .from("vault-media")
            .createSignedUrl(storagePath, 60 * 60 * 24 * 365);
          if (signedData?.signedUrl) imageUrl = signedData.signedUrl;
          await sb.from("vault_media").insert({
            user_id: userId,
            file_name: fileName,
            file_url: imageUrl,
            file_type: "image/png",
            file_size: bytes.length,
            description: `AI-generated: ${prompt.slice(0, 120)}`,
            tags: ["ai-generated", "mavis-gen"],
          }).catch(() => {});
        } catch {
          // Keep base64 URL as fallback
        }
      }

      await logActivity(sb, userId, "image_generated", `Generated image: ${prompt.slice(0, 60)}`, 5);
      return { imageUrl, prompt, note };
    }

    case "generate_video": {
      // Was {...action, user_id} — spreading the RAW dispatcher object
      // (MavisAction: {type, params}), not the normalized flat field set
      // (p). Only happened to work for flat-dispatched calls (the
      // :::ACTION{}::: text-tag path, where action already IS flat) —
      // for nested {type, params} calls (native tool-calling, e.g.
      // toolDispatch.ts), params would land as a nested sub-object
      // instead of top-level fields, and mavis-video-gen's own
      // destructuring (`const { prompt, ... } = body`) would find nothing
      // there, always 400ing "prompt is required". Same bug class as
      // generate_image (already fixed to use p) and video_status below.
      const videoUrl = `${Deno.env.get("SUPABASE_URL")}/functions/v1/mavis-video-gen`;
      const videoRes = await fetch(videoUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}` },
        body: JSON.stringify({ ...p, user_id: userId }),
        signal: AbortSignal.timeout(120_000),
      });
      if (!videoRes.ok) throw new Error(`mavis-video-gen error: ${videoRes.status}`);
      return await videoRes.json();
    }

    case "video_status": {
      // Was action: "status" — mavis-video-gen only recognizes
      // action === "poll" (its only other branch is the "Generate path",
      // which requires a "prompt" field that video_status calls never
      // send). Every video_status call has always 400'd with "prompt is
      // required" instead of returning job status — found while wiring
      // PromptChan video generation through this same path. Also fixed
      // the same {...action} → {...p} bug as generate_video above, for
      // the same reason (nested-dispatch callers would otherwise 400).
      const vsUrl = `${Deno.env.get("SUPABASE_URL")}/functions/v1/mavis-video-gen`;
      const vsRes = await fetch(vsUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}` },
        body: JSON.stringify({ action: "poll", ...p, user_id: userId }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!vsRes.ok) throw new Error(`mavis-video-gen status error: ${vsRes.status}`);
      return await vsRes.json();
    }

    case "create_website": {
      const wbUrl = `${Deno.env.get("SUPABASE_URL")}/functions/v1/mavis-web-builder`;
      const wbRes = await fetch(wbUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}` },
        body: JSON.stringify({ ...action, user_id: userId }),
        signal: AbortSignal.timeout(60_000),
      });
      if (!wbRes.ok) throw new Error(`mavis-web-builder error: ${wbRes.status}`);
      return await wbRes.json();
    }

    // One page, written from a brief (or passed as html) and put online. See docs/HOSTING.md.
    case "deploy_page": {
      const title = String(p.title || "").trim() || "MAVIS page";
      const brief = String(p.brief || p.description || "").trim();
      let html = typeof p.html === "string" ? p.html : "";
      if (!html) {
        if (!brief) throw new Error("deploy_page needs a brief describing the page");
        const keys = {
          openai: Deno.env.get("OPENAI_API") ?? Deno.env.get("OPENAI_API_KEY") ?? "", claude: Deno.env.get("ANTHROPIC_API_KEY") ?? "",
          grok: Deno.env.get("GROK_API_KEY") ?? Deno.env.get("XAI_API_KEY") ?? "", gemini: Deno.env.get("GEMINI_API_KEY") ?? "",
          groq: Deno.env.get("GROQ_API_KEY") ?? "",
        };
        html = (await callWithFallback("gemini", [{ role: "user", content: `Title: ${title}\nBrief: ${brief}` }], PAGE_PROMPT, keys)).content;
      }
      const project = micrositeProject();
      const site = await deployMicrosite(pagesDeps(), manifestStore(project), project, title, { "index.html": extractHtml(html) }, `v${Date.now()}`);
      // No deploy_project_id: the shared project must never be reused by the Website Builder as this site's own.
      const { error: logError } = await sb.from("website_projects").insert({
        user_id: userId, project_name: title, status: "published", preview_url: site.url, deploy_url: site.url, pages_count: 1,
      });
      if (logError) console.warn("[deploy_page] could not log the page:", logError.message);
      return { url: site.url, note: `Published: ${site.url}` };
    }

    case "publish_webpage": {
      const pwUrl = `${Deno.env.get("SUPABASE_URL")}/functions/v1/mavis-wordpress`;
      const pwRes = await fetch(pwUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}` },
        body: JSON.stringify({ action: "create_page", ...action, user_id: userId }),
        signal: AbortSignal.timeout(60_000),
      });
      if (!pwRes.ok) throw new Error(`mavis-wordpress error: ${pwRes.status}`);
      return await pwRes.json();
    }

    case "create_widget": {
      const wgUrl = `${Deno.env.get("SUPABASE_URL")}/functions/v1/mavis-widget-gen`;
      const wgRes = await fetch(wgUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}` },
        body: JSON.stringify({ action: "generate", ...action, user_id: userId }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!wgRes.ok) throw new Error(`mavis-widget-gen error: ${wgRes.status}`);
      return await wgRes.json();
    }

    case "plan_execute": {
      const planUrl = `${Deno.env.get("SUPABASE_URL")}/functions/v1/mavis-planner`;
      const planRes = await fetch(planUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}` },
        body: JSON.stringify({ user_id: userId, params: (action as any).params }),
        signal: AbortSignal.timeout(60_000),
      });
      if (!planRes.ok) throw new Error(`mavis-planner error: ${planRes.status}`);
      return await planRes.json();
    }

    case "analyze_video": {
      const avUrl = `${Deno.env.get("SUPABASE_URL")}/functions/v1/mavis-video-editor`;
      const avRes = await fetch(avUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}` },
        body: JSON.stringify({ action: "analyze", user_id: userId, ...action }),
        signal: AbortSignal.timeout(60_000),
      });
      if (!avRes.ok) throw new Error(`mavis-video-editor error: ${avRes.status}`);
      return await avRes.json();
    }

    case "generate_clips": {
      const gcUrl = `${Deno.env.get("SUPABASE_URL")}/functions/v1/mavis-video-editor`;
      const gcRes = await fetch(gcUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}` },
        body: JSON.stringify({ action: "generate_clips", user_id: userId, ...action }),
        signal: AbortSignal.timeout(90_000),
      });
      if (!gcRes.ok) throw new Error(`mavis-video-editor generate_clips error: ${gcRes.status}`);
      return await gcRes.json();
    }

    case "render_clip": {
      const rcUrl = `${Deno.env.get("SUPABASE_URL")}/functions/v1/mavis-video-render`;
      const rcRes = await fetch(rcUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}` },
        body: JSON.stringify({ action: "render", user_id: userId, ...action }),
        signal: AbortSignal.timeout(120_000),
      });
      if (!rcRes.ok) throw new Error(`mavis-video-render error: ${rcRes.status}`);
      return await rcRes.json();
    }

    // ── Social Persona Agent ───────────────────────────────────────────────
    // Multi-persona social media posting (Nora Vale, BioneerX, etc.).
    // Personas are configured in mavis_social_personas. Credentials are
    // env vars keyed by each persona's cred_prefix.
    case "social_upsert_persona":
    case "social_get_persona":
    case "social_list_personas":
    case "social_generate_post":
    case "social_schedule_post":
    case "social_post_now":
    case "social_list_posts":
    case "social_process_scheduled": {
      const socialActionMap: Record<string, string> = {
        social_upsert_persona:    "upsert_persona",
        social_get_persona:       "get_persona",
        social_list_personas:     "list_personas",
        social_generate_post:     "generate_post",
        social_schedule_post:     "schedule_post",
        social_post_now:          "post_now",
        social_list_posts:        "list_posts",
        social_process_scheduled: "process_scheduled",
      };
      const socialRes = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/mavis-persona-social`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}` },
        body: JSON.stringify({ action: socialActionMap[action.type], userId, ...p }),
        signal: AbortSignal.timeout(30_000),
      });
      const socialData = await socialRes.json().catch(() => ({}));
      if (!socialRes.ok) throw new Error((socialData as any).error ?? `persona-social returned ${socialRes.status}`);
      return socialData;
    }

    // ── Salesforce CRM ────────────────────────────────────────────────────
    // Proxies to mavis-salesforce. action.sf_action selects the sub-action.
    case "salesforce_query":
    case "salesforce_search":
    case "salesforce_get_record":
    case "salesforce_create_record":
    case "salesforce_update_record":
    case "salesforce_log_activity":
    case "salesforce_get_crm_context": {
      const sfAction = action.type.replace("salesforce_", "");
      const sfRes = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/mavis-salesforce`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}` },
        body: JSON.stringify({ action: sfAction, userId, ...p }),
        signal: AbortSignal.timeout(25_000),
      });
      const sfData = await sfRes.json().catch(() => ({}));
      if (!sfRes.ok) throw new Error((sfData as any).error ?? `Salesforce returned ${sfRes.status}`);
      return sfData;
    }

    // ── Booking system ────────────────────────────────────────────────────
    // Venue search (OSM), calendar-backed reservations, booking management.
    case "booking_find_venue":
    case "booking_create":
    case "booking_list":
    case "booking_cancel":
    case "booking_update": {
      const bookingActionMap: Record<string, string> = {
        booking_find_venue: "find_venue",
        booking_create:     "create_booking",
        booking_list:       "list_bookings",
        booking_cancel:     "cancel_booking",
        booking_update:     "update_booking",
      };
      const bookRes = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/mavis-booking`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}` },
        body: JSON.stringify({ action: bookingActionMap[action.type], userId, ...p }),
        signal: AbortSignal.timeout(25_000),
      });
      const bookData = await bookRes.json().catch(() => ({}));
      if (!bookRes.ok) throw new Error((bookData as any).error ?? `Booking returned ${bookRes.status}`);
      return bookData;
    }

    // ── Device Command — queue a command for the MAVIS bridge ────────────
    // Sends the command to mavis-device-bridge and optionally polls for result.
    case "device_command": {
      const SB_URL = Deno.env.get("SUPABASE_URL")!;
      const SRK    = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

      // Queue the command
      const queueRes = await fetch(`${SB_URL}/functions/v1/mavis-device-bridge`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": `Bearer ${SRK}` },
        body: JSON.stringify({
          action: "queue_command",
          userId,
          device_id: p.device_id,
          command_type: p.command_type,
          params: p.params ?? {},
        }),
        signal: AbortSignal.timeout(10_000),
      });
      const queueData = await queueRes.json().catch(() => ({}));
      if (!queueRes.ok) throw new Error((queueData as any).error ?? `mavis-device-bridge returned ${queueRes.status}`);

      const commandId = (queueData as any).command_id;
      if (!commandId) throw new Error("device_command: no command_id returned");

      // Optionally poll for result (up to 30s, 1s intervals)
      if (p.wait_for_result) {
        for (let i = 0; i < 30; i++) {
          await new Promise((resolve) => setTimeout(resolve, 1_000));
          const pollRes = await fetch(`${SB_URL}/functions/v1/mavis-device-bridge`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "Authorization": `Bearer ${SRK}` },
            body: JSON.stringify({ action: "get_command", userId, command_id: commandId }),
            signal: AbortSignal.timeout(5_000),
          });
          const pollData = await pollRes.json().catch(() => ({}));
          const cmd = (pollData as any).command;
          if (cmd?.status === "done" || cmd?.status === "failed") {
            return { command_id: commandId, status: cmd.status, result: cmd.result, error: cmd.error };
          }
        }
        return { command_id: commandId, status: "timeout", note: "Command did not complete within 30s" };
      }

      return { command_id: commandId, status: "queued" };
    }

    // ── HeyGen AI Avatar Video ────────────────────────────────────────────────
    // generate_video | get_video_status | list_avatars | list_voices
    case "heygen_agent": {
      const hgRes = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/mavis-heygen-agent`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}` },
        body: JSON.stringify({ userId, action: p.action ?? (action as any).params?.action, ...p }),
        signal: AbortSignal.timeout(150_000), // 2.5 min — polling can take ~120 s
      });
      const hgData = await hgRes.json().catch(() => ({}));
      if (!hgRes.ok) throw new Error((hgData as any).error ?? `mavis-heygen-agent returned ${hgRes.status}`);
      return hgData;
    }

    // ── Avatar Video (Photo → Lip-Sync via fal.ai SadTalker) ─────────────────
    // generate (source_image_url + text/audio_url + voice_id) | poll (request_id)
    case "avatar_video": {
      const avRes = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/mavis-avatar-video`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}` },
        body: JSON.stringify({ action: p.action ?? "generate", user_id: userId, userId, ...p }),
        signal: AbortSignal.timeout(120_000),
      });
      const avData = await avRes.json().catch(() => ({}));
      if (!avRes.ok) throw new Error((avData as any).error ?? `mavis-avatar-video returned ${avRes.status}`);
      return avData;
    }

    // ── Avatar Social Post — script → HeyGen avatar video → TikTok/YouTube ───
    // generate_and_post (script) | post_existing (video_url)
    case "avatar_social_post": {
      // A public post must not go out on MAVIS's say-so. Unless you have explicitly set this action to auto, it waits in your
      // approval queue; the executor publishes it only when you approve there (it calls mavis-avatar-publish itself).
      const { data: tierRows } = await sb.from("mavis_autonomy_config").select("action_type, tier").eq("user_id", userId).in("action_type", ["avatar_social_post", "post_social"]);
      if (avatarPostNeedsApproval((tierRows ?? []) as Array<{ action_type: string; tier: string }>)) {
        const platforms = Array.isArray((p as any).platforms) ? (p as any).platforms.join(", ") : String((p as any).platform ?? "your channels");
        const summary = `Publish an avatar video to ${platforms}${(p as any).script ? `: "${String((p as any).script).slice(0, 80)}"` : ""}`;
        const { data: row, error: qErr } = await sb.from("mavis_action_queue").insert({
          user_id: userId, action_type: "avatar_social_post", action_payload: p, source_context: summary,
          source_system: "mavis-actions", autonomy_tier: "approve", status: "pending", priority: 5,
        }).select("id").single();
        if (qErr) throw qErr;
        await logActivity(sb, userId, "approval_requested", `Waiting for your approval: ${summary}`, 0);
        return { queued: true, action_id: row?.id, note: "A public post waits for your approval. Approve it in the Approvals list and it will publish." };
      }
      const asRes = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/mavis-avatar-publish`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}` },
        body: JSON.stringify({ userId, ...p }),
        signal: AbortSignal.timeout(280_000), // HeyGen poll budget (180s) + TikTok/YouTube publish
      });
      const asData = await asRes.json().catch(() => ({}));
      if (!asRes.ok) throw new Error((asData as any).error ?? `mavis-avatar-publish returned ${asRes.status}`);
      return asData;
    }

    // ── Higgsfield Cinematic Video ────────────────────────────────────────────
    // generate_video | get_video_status | list_models
    // Specialties: image animation, camera motion, character consistency
    case "higgsfield_agent": {
      const hfRes = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/mavis-higgsfield`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}` },
        body: JSON.stringify({ userId, action: p.action ?? (action as any).params?.action, ...p }),
        signal: AbortSignal.timeout(150_000),
      });
      const hfData = await hfRes.json().catch(() => ({}));
      if (!hfRes.ok) throw new Error((hfData as any).error ?? `mavis-higgsfield returned ${hfRes.status}`);
      return hfData;
    }

    case "get_biometric_state": {
      const [{ data: camData }, { data: wifiData }] = await Promise.all([
        sb.from("mavis_biometric_state").select("*").eq("user_id", userId)
          .order("updated_at", { ascending: false }).limit(1).maybeSingle(),
        sb.from("mavis_ruview_state").select("*").eq("user_id", userId).maybeSingle(),
      ]);
      if (!camData && !wifiData) {
        return { message: "No biometric state recorded yet. Start MediaPipe vision tracking or configure a RuView WiFi sensor." };
      }
      return {
        camera: camData ?? null,
        wifi_sensing: wifiData ?? null,
        summary: {
          present: wifiData?.present ?? null,
          n_persons: wifiData?.n_persons ?? null,
          heart_rate_bpm: wifiData?.heart_rate_bpm ?? null,
          breathing_rate_bpm: wifiData?.breathing_rate_bpm ?? null,
          stress_score: wifiData?.stress_score ?? null,
          sleep_stage: wifiData?.sleep_stage ?? null,
          fall_detected: wifiData?.fall_detected ?? false,
          pose_confidence: wifiData?.pose_confidence ?? camData?.pose_confidence ?? null,
          room_id: wifiData?.room_id ?? null,
          updated_at: wifiData?.updated_at ?? camData?.updated_at ?? null,
        },
      };
    }

    case "list_gestures": {
      const { data } = await sb
        .from("mavis_gesture_commands")
        .select("gesture, action, action_payload, enabled, hold_ms")
        .eq("user_id", userId)
        .order("gesture", { ascending: true });
      return { gestures: data ?? [] };
    }

    case "map_gesture": {
      if (!p.gesture || !p.action_type) throw new Error("map_gesture requires gesture and action_type");
      const { data, error } = await sb
        .from("mavis_gesture_commands")
        .upsert(
          { user_id: userId, gesture: p.gesture, action: p.action_type, action_payload: p.action_payload ?? {}, hold_ms: p.hold_ms ?? 500, enabled: true },
          { onConflict: "user_id,gesture" }
        )
        .select("gesture, action, hold_ms")
        .single();
      if (error) throw error;
      return { ok: true, mapping: data };
    }

    case "ruview_get_presence": {
      const { data } = await sb
        .from("mavis_ruview_state")
        .select("present, n_persons, presence_confidence, room_id, node_id, updated_at")
        .eq("user_id", userId)
        .maybeSingle();
      return data ?? { message: "No RuView presence data yet. Configure a RuView WiFi sensor node." };
    }

    case "ruview_get_vitals": {
      const { data } = await sb
        .from("mavis_ruview_state")
        .select("heart_rate_bpm, breathing_rate_bpm, hrv_ms, stress_score, sleep_stage, apnea_events, updated_at")
        .eq("user_id", userId)
        .maybeSingle();
      return data ?? { message: "No RuView vitals data yet. Configure a RuView WiFi sensor node." };
    }

    case "ruview_get_all": {
      const { data } = await sb
        .from("mavis_ruview_state")
        .select("*")
        .eq("user_id", userId)
        .maybeSingle();
      return data ?? { message: "No RuView data yet. Configure a RuView WiFi sensor node and point it at the mavis-ruview-bridge webhook." };
    }

    case "notion_agent": {
      const notionUrl = `${Deno.env.get("SUPABASE_URL")}/functions/v1/mavis-notion-agent`;
      const notionRes = await fetch(notionUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`,
        },
        body: JSON.stringify({ ...p, user_id: userId }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!notionRes.ok) throw new Error(`mavis-notion-agent error: ${notionRes.status}`);
      return await notionRes.json();
    }

    case "brain_consolidate": {
      const bcUrl = `${Deno.env.get("SUPABASE_URL")}/functions/v1/mavis-brain-consolidate`;
      const bcRes = await fetch(bcUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`,
        },
        body: JSON.stringify({ user_id: userId }),
        signal: AbortSignal.timeout(45_000),
      });
      if (!bcRes.ok) throw new Error(`mavis-brain-consolidate error: ${bcRes.status}`);
      return await bcRes.json();
    }

    case "notion_sync": {
      const syncUrl = `${Deno.env.get("SUPABASE_URL")}/functions/v1/mavis-notion-sync`;
      const syncRes = await fetch(syncUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`,
        },
        body: JSON.stringify({ user_id: userId, ...p }),
        signal: AbortSignal.timeout(45_000),
      });
      if (!syncRes.ok) throw new Error(`mavis-notion-sync error: ${syncRes.status}`);
      return await syncRes.json();
    }

    case "agent_reach": {
      const arUrl = `${Deno.env.get("SUPABASE_URL")}/functions/v1/mavis-agent-reach`;
      const arRes = await fetch(arUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`,
        },
        body: JSON.stringify({ ...p }),
        signal: AbortSignal.timeout(30000),
      });
      if (!arRes.ok) throw new Error(`mavis-agent-reach error: ${arRes.status}`);
      return await arRes.json();
    }

    case "voicebox": {
      const vbProxyUrl = `${Deno.env.get("SUPABASE_URL")}/functions/v1/mavis-voicebox`;
      const vbRes = await fetch(vbProxyUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`,
        },
        body: JSON.stringify({ ...p }),
        signal: AbortSignal.timeout(60000),
      });
      if (!vbRes.ok) throw new Error(`mavis-voicebox error: ${vbRes.status}`);
      // If response is audio, return audio info rather than binary
      const ct = vbRes.headers.get("content-type") ?? "";
      if (ct.includes("audio")) return { audio_ready: true, content_type: ct };
      return await vbRes.json();
    }

    case "worldmonitor": {
      const wmUrl = `${Deno.env.get("SUPABASE_URL")}/functions/v1/mavis-worldmonitor`;
      const wmRes = await fetch(wmUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`,
        },
        body: JSON.stringify({ ...p }),
        signal: AbortSignal.timeout(30000),
      });
      if (!wmRes.ok) throw new Error(`mavis-worldmonitor error: ${wmRes.status}`);
      return await wmRes.json();
    }

    case "prompt_vault": {
      const pvUrl = `${Deno.env.get("SUPABASE_URL")}/functions/v1/mavis-prompt-vault`;
      const pvRes = await fetch(pvUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`,
        },
        body: JSON.stringify({ ...p }),
        signal: AbortSignal.timeout(30000),
      });
      if (!pvRes.ok) throw new Error(`mavis-prompt-vault error: ${pvRes.status}`);
      return await pvRes.json();
    }

    case "stock_analysis": {
      const saUrl = `${Deno.env.get("SUPABASE_URL")}/functions/v1/mavis-stock-analysis`;
      const saRes = await fetch(saUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`,
        },
        body: JSON.stringify({ ...p }),
        signal: AbortSignal.timeout(180000),
      });
      if (!saRes.ok) throw new Error(`mavis-stock-analysis error: ${saRes.status}`);
      return await saRes.json();
    }

    case "get_standing_orders": {
      const { data } = await sb
        .from("mavis_standing_orders")
        .select("id, order_text, enabled, created_at")
        .eq("user_id", userId)
        .eq("enabled", true)
        .order("created_at", { ascending: true });
      return { standing_orders: data ?? [] };
    }

    case "add_standing_order": {
      if (!p.order_text) throw new Error("add_standing_order requires order_text");
      const { data, error } = await sb
        .from("mavis_standing_orders")
        .upsert(
          { user_id: userId, order_text: p.order_text, enabled: true },
          { onConflict: "user_id,order_text" }
        )
        .select("id, order_text")
        .single();
      if (error) throw error;
      return { ok: true, added: data };
    }

    case "remove_standing_order": {
      if (!p.order_text && !p.order_id) throw new Error("remove_standing_order requires order_text or order_id");
      const q = sb.from("mavis_standing_orders").update({ enabled: false }).eq("user_id", userId);
      if (p.order_id) q.eq("id", p.order_id);
      else q.eq("order_text", p.order_text);
      const { data: updated, error } = await q.select("id");
      if (error) throw error;
      if (!updated || updated.length === 0) throw new Error(`mavis_standing_orders: no matching standing order found`);
      return { ok: true };
    }

    case "list_skills": {
      const { data } = await sb
        .from("mavis_skill_definitions")
        .select("name, description, keywords, is_active, created_at")
        .eq("user_id", userId)
        .eq("is_active", true)
        .order("name", { ascending: true });
      return { skills: data ?? [], count: (data ?? []).length };
    }

    case "get_pending_reviews": {
      const { data } = await sb
        .from("mavis_notes")
        .select("id, title, tags, next_review_at, review_interval_days")
        .eq("user_id", userId)
        .lte("next_review_at", new Date().toISOString())
        .not("tags", "cs", '["daily-log"]')
        .order("next_review_at", { ascending: true })
        .limit(p.limit ?? 10);
      return { pending_reviews: data ?? [], count: (data ?? []).length };
    }

    // ── JOURNAL / VAULT SEARCH ────────────────────────────────
    // The prompt only ever carries the 5 most recent of each. These are how
    // anything older gets reached — without them, a question about entry 40
    // of 97 was unanswerable and (before the truncation labels) answered
    // wrongly instead of declined.
    //
    // Full-text search on both title and content, run as two queries and
    // merged, because PostgREST's .textSearch() targets a single column and
    // building an .or() filter string from user text would mean hand-escaping
    // PostgREST filter syntax. Two safe queries beat one clever one.
    // ── Pages that had no write path at all ──────────────────────────────
    // /calendar, /meetings and /goals are real routes with real tables, and
    // every agent could search them but none could create, change or remove a
    // row. Column names are taken from the generated Supabase types, not
    // guessed: calendar_events and meeting_notes have no updated_at, so
    // stamping one would fail the whole write.

    case "create_calendar_event": {
      const title = String(p.title || p.summary || "New Event");
      const { error } = await sb.from("calendar_events").insert({
        user_id: userId,
        title,
        description: p.description ? String(p.description) : null,
        location: p.location ? String(p.location) : null,
        start_at: String(p.start_at || p.start || p.date || new Date().toISOString()),
        end_at: p.end_at || p.end ? String(p.end_at || p.end) : null,
      });
      if (error) throw error;
      await logActivity(sb, userId, "calendar_event_created", `Event: ${title}`, 0);
      return;
    }

    case "update_calendar_event": {
      const id = await resolveId(sb, userId, "calendar_events", (p.event_id || p.id) as string, (p.event_title || p.title) as string, "title");
      const updates: Record<string, unknown> = {};
      for (const key of ["title", "description", "location", "start_at", "end_at"]) {
        if (p[key] !== undefined) updates[key] = p[key];
      }
      await keepForUndo(sb, userId, "calendar_events", id, updates);
      const { data, error } = await sb.from("calendar_events").update(updates).eq("id", id).eq("user_id", userId).select("id");
      if (error) throw error;
      if (!data || data.length === 0) throw new Error(`calendar_events: update matched no row for id "${id}"`);
      return;
    }

    case "delete_calendar_event": {
      const id = await resolveId(sb, userId, "calendar_events", (p.event_id || p.id) as string, (p.event_title || p.title) as string, "title");
      const { error } = await sb.from("calendar_events").delete().eq("id", id).eq("user_id", userId);
      if (error) throw error;
      return;
    }

    case "create_meeting_note": {
      const title = String(p.title || "Meeting");
      const { data: newNote, error } = await sb.from("meeting_notes").insert({
        user_id: userId,
        title,
        summary: p.summary ? String(p.summary) : null,
        meeting_date: p.meeting_date ? String(p.meeting_date) : new Date().toISOString(),
        attendees: asStringArray(p.attendees),
        key_points: asStringArray(p.key_points),
        decisions: asStringArray(p.decisions),
        raw_transcript: p.raw_transcript ? String(p.raw_transcript) : null,
      }).select("id").single();
      if (error) throw error;
      await logActivity(sb, userId, "meeting_note_created", `Meeting: ${title}`, 0);
      if (newNote?.id) reembedRow(sb, "meeting_notes", String(newNote.id), userId);
      return;
    }

    case "update_meeting_note": {
      const id = await resolveId(sb, userId, "meeting_notes", (p.note_id || p.id) as string, (p.note_title || p.title) as string, "title");
      const updates: Record<string, unknown> = {};
      for (const key of ["title", "summary", "meeting_date", "raw_transcript"]) {
        if (p[key] !== undefined) updates[key] = p[key];
      }
      for (const key of ["attendees", "key_points", "decisions"]) {
        if (p[key] !== undefined) updates[key] = asStringArray(p[key]);
      }
      await keepForUndo(sb, userId, "meeting_notes", id, updates);
      const { data, error } = await sb.from("meeting_notes").update(updates).eq("id", id).eq("user_id", userId).select("id");
      if (error) throw error;
      if (!data || data.length === 0) throw new Error(`meeting_notes: update matched no row for id "${id}"`);
      if (updates.title !== undefined || updates.summary !== undefined) reembedRow(sb, "meeting_notes", id, userId);
      return;
    }

    case "delete_meeting_note": {
      const id = await resolveId(sb, userId, "meeting_notes", (p.note_id || p.id) as string, (p.note_title || p.title) as string, "title");
      const { error } = await sb.from("meeting_notes").delete().eq("id", id).eq("user_id", userId);
      if (error) throw error;
      return;
    }

    case "create_goal": {
      // mavis_goals, the /goals page. Distinct from set_goal, which writes an
      // autonomy objective to mavis_tasks — different table, different page.
      const objective = String(p.objective || p.title || p.goal || "New goal");
      const { error } = await sb.from("mavis_goals").insert({
        user_id: userId,
        objective,
        context: p.context ? String(p.context) : null,
        status: String(p.status || "active"),
      });
      if (error) throw error;
      await logActivity(sb, userId, "goal_created", `Goal: ${objective}`, 0);
      return;
    }

    case "update_goal": {
      const id = await resolveId(sb, userId, "mavis_goals", (p.goal_id || p.id) as string, (p.objective || p.title) as string, "objective");
      const updates: Record<string, unknown> = {};
      for (const key of ["objective", "context", "status"]) {
        if (p[key] !== undefined) updates[key] = p[key];
      }
      updates.updated_at = new Date().toISOString();
      await keepForUndo(sb, userId, "mavis_goals", id, updates);
      const { data, error } = await sb.from("mavis_goals").update(updates).eq("id", id).eq("user_id", userId).select("id");
      if (error) throw error;
      if (!data || data.length === 0) throw new Error(`mavis_goals: update matched no row for id "${id}"`);
      return;
    }

    case "delete_goal": {
      const id = await resolveId(sb, userId, "mavis_goals", (p.goal_id || p.id) as string, (p.objective || p.title) as string, "objective");
      const { error } = await sb.from("mavis_goals").delete().eq("id", id).eq("user_id", userId);
      if (error) throw error;
      return;
    }

    // Read ONE entry in full, a page at a time. Searching returns excerpts; a long story, protocol or journal entry (the
    // Paradox Engine files run to 28,000 characters) can only be answered from by reading it. Pass `id` (from a search hit)
    // or a `title`; `offset` continues where `next_offset` left off.
    case "read_vault":
    case "read_journal":
    case "read_note":
    case "read_entry": {
      const scopeWord = action.type === "read_journal" ? "journal" : action.type === "read_note" ? "note"
        : action.type === "read_vault" ? "vault" : String(p.scope ?? p.kind ?? "vault").toLowerCase();
      const T = scopeWord.startsWith("journal") ? { table: "journal_entries", cols: "id, title, content, category, created_at", kind: "journal" }
        : scopeWord.startsWith("note") ? { table: "mavis_notes", cols: "id, title, content, created_at", kind: "note" }
        : { table: "vault_entries", cols: "id, title, content, category, created_at", kind: "vault" };
      const entryId = String(p.id ?? p.entry_id ?? p.note_id ?? "").trim();
      const wantTitle = String(p.title ?? p.query ?? "").trim();
      if (!entryId && !wantTitle) throw new Error(`${action.type} needs an id (from a search result) or a title`);

      let row: any = null;
      let others: Array<{ id: string; title: string; chars: number }> = [];
      if (entryId) {
        const { data } = await sb.from(T.table).select(T.cols).eq("user_id", userId).eq("id", entryId).maybeSingle();
        row = data;
      } else {
        const { data } = await sb.from(T.table).select(T.cols).eq("user_id", userId)
          .ilike("title", `%${wantTitle.replace(/[%_\\]/g, (c) => `\\${c}`)}%`).order("created_at", { ascending: false }).limit(12);
        const rows = (data || []) as any[];
        // An exact title wins; otherwise the shortest title that contains the words (the most specific match).
        row = rows.find((r) => String(r.title).toLowerCase() === wantTitle.toLowerCase())
          ?? [...rows].sort((a, b) => String(a.title).length - String(b.title).length)[0] ?? null;
        others = rows.filter((r) => r !== row).slice(0, 8).map((r) => ({ id: r.id, title: String(r.title), chars: String(r.content ?? "").length }));
      }
      if (!row) throw new Error(`${T.kind}: no entry found for ${entryId ? `id ${entryId}` : `"${wantTitle}"`}`);

      const full = String(row.content ?? "");
      const offset = Math.max(0, Math.floor(Number(p.offset ?? 0)) || 0);
      const limit = Math.min(8000, Math.max(500, Math.floor(Number(p.limit ?? 6000)) || 6000));
      const piece = full.slice(offset, offset + limit);
      return {
        kind: T.kind, id: row.id, title: row.title, category: row.category ?? null, created_at: row.created_at ?? null,
        total_chars: full.length, offset, returned_chars: piece.length,
        next_offset: offset + limit < full.length ? offset + limit : null,
        content: piece,
        other_matches: others,
        note: offset + limit < full.length
          ? `This is part of a ${full.length.toLocaleString("en-US")}-character entry. Call again with offset=${offset + limit} to continue; do not guess what the rest says.`
          : undefined,
      };
    }

    // Fresh numbers for "where am I?" questions: pathways, tiers, quests, level. Read-only.
    case "get_progress_summary": {
      return await buildProgressSummary(sb, userId);
    }

    // Where the Black Sun's current sequence stands in its minimum stay, for the app to show. Read-only.
    case "get_digesting_status": {
      return { status: await loadDigestingStatus(sb, userId) };
    }

    // Acting quests: play a sequence's role in a real situation. For ANY pathway or sequence the operator names, or, with
    // no target, the sequences that have gone longest without one (trunk and focus limbs first). One open per sequence.
    case "propose_acting_quests": {
      const input = await loadActingPlanInput(sb, userId);
      const list = (v: unknown) => (Array.isArray(v) ? v : typeof v === "string" && v.trim() ? [v] : []).map((x) => String(x));
      // topup: fill the standing pool (the operator's acting_pool setting) up to its size, counting what is already open.
      let limit: number | undefined = p.count !== undefined ? Number(p.count) : undefined;
      if (p.topup === true) {
        const { data: prof } = await sb.from("profiles").select("notification_settings").eq("id", userId).maybeSingle();
        const pool = readSystemSettings(prof?.notification_settings).acting_pool;
        limit = topUpCount(pool, input.openTitles.size);
      }
      const plan = planActing({ ...input, limit, pathways: list(p.pathways ?? p.pathway), sequences: list(p.sequences ?? p.sequence) });
      if (p.dry_run === true) return { would_create: plan.drafts.map((d) => d.title), skipped: plan.skipped };
      if (plan.drafts.length === 0) return { created: [], skipped: plan.skipped, note: "Nothing to issue: every target already has an open acting quest, is not unlocked, or was not found." };
      const quests = plan.drafts.map(({ pathway: _p, sequence: _s, ...q }) => q);
      const r: any = await executeAction(sb, userId, { type: "create_quests_bulk", params: { quests } } as MavisAction);
      return { created: r?.created ?? [], deduped: r?.deduped ?? [], failed: r?.failed ?? [], skipped: plan.skipped };
    }

    // Turn the System's daily quests and penalty quests on or off. Stored in profiles.notification_settings.system.
    case "set_system_quest_settings": {
      const { data: prof } = await sb.from("profiles").select("notification_settings").eq("id", userId).maybeSingle();
      const cur = (prof?.notification_settings && typeof prof.notification_settings === "object" ? prof.notification_settings : {}) as Record<string, unknown>;
      const system = { ...readSystemSettings(cur) } as Record<string, unknown>;
      if (typeof p.daily === "boolean") system.daily = p.daily;
      if (typeof p.penalties === "boolean") system.penalties = p.penalties;
      if (p.acting_pool !== undefined && Number.isFinite(Number(p.acting_pool))) system.acting_pool = Math.max(0, Math.min(32, Math.floor(Number(p.acting_pool))));
      const { error } = await sb.from("profiles").update({ notification_settings: { ...cur, system } }).eq("id", userId);
      if (error) throw error;
      return { system_quests: system };
    }

    // Record a promise: what, by when, to whom. It becomes a quest with a real deadline (see _shared/commitments.ts).
    case "add_commitment": {
      const { data: prof } = await sb.from("profiles").select("timezone").eq("id", userId).maybeSingle();
      const built = commitmentQuest({ what: p.what ?? p.title, due: p.due ?? p.deadline, to: p.to, why: p.why, importance: p.importance }, prof?.timezone);
      if ("error" in built) throw new Error(built.error);
      const made: any = await executeAction(sb, userId, { type: "create_quest", params: { ...built.params, link_abilities: false } } as MavisAction);
      if (made?.deduped) return { deduped: true, note: "You already have this commitment open." };
      return { quest_id: made?.quest_id ?? null, due: built.params.deadline, title: built.params.title };
    }

    // Open commitments sorted into overdue, due soon and later, plus how many you kept in the last 30 days. Read-only.
    case "get_commitments": {
      const { data } = await sb.from("quests").select("id, title, status, category, deadline, description, updated_at").eq("user_id", userId).eq("category", COMMITMENT_CATEGORY).order("deadline", { ascending: true }).limit(300);
      return summarizeCommitments((data ?? []) as CommitmentQuest[]);
    }

    // What the game is paying and whether life is moving with it. Read-only.
    case "get_balance_report": {
      return await loadBalance(sb, userId);
    }

    // Record a real-world outcome reading (income, workouts per week, case milestones) so level is checked against life.
    case "set_outcome_metric": {
      const name = String(p.name ?? "").trim();
      const value = Number(p.value);
      if (!name || !Number.isFinite(value)) throw new Error("set_outcome_metric needs a name and a numeric value");
      const { data: noteRow } = await sb.from("mavis_notes").select("id, content").eq("user_id", userId).eq("title", METRICS_NOTE_TITLE).maybeSingle();
      const metrics = upsertReading(readMetrics(noteRow?.content), { name, value, unit: p.unit !== undefined ? String(p.unit) : undefined, target: p.target !== undefined && p.target !== null ? Number(p.target) : p.target === null ? null : undefined, date: p.date ? String(p.date).slice(0, 10) : undefined });
      const content = renderMetrics(metrics);
      const now = new Date().toISOString();
      if (noteRow?.id) await sb.from("mavis_notes").update({ content, updated_at: now }).eq("id", noteRow.id);
      else await sb.from("mavis_notes").insert({ user_id: userId, title: METRICS_NOTE_TITLE, content, tags: ["system", "outcomes"], updated_at: now });
      return { metric: metrics.find((m) => m.name.toLowerCase() === name.toLowerCase()) };
    }

    // Focus limbs: two or three Beyonder limb pathways to concentrate on, so limb points are not spread over 27 pathways.
    case "set_focus_limbs":
    case "get_focus_limbs": {
      const norm = (x: string) => x.toLowerCase().replace(/[_\s]+/g, " ").trim();
      const { data: roots } = await sb.from("skills").select("id, name, is_sovereign_trunk").eq("user_id", userId).eq("category", "Beyonder").is("parent_skill_id", null);
      const limbRoots = (roots || []).filter((r: any) => !r.is_sovereign_trunk);
      const { data: noteRow } = await sb.from("mavis_notes").select("id, content").eq("user_id", userId).eq("title", FOCUS_NOTE_TITLE).maybeSingle();
      let focus = readFocus(noteRow?.content);
      if (action.type === "set_focus_limbs") {
        const wanted = cleanFocusRequest(p.pathways);
        const matched = wanted.map((w) => limbRoots.find((r: any) => norm(r.name) === norm(w)));
        const bad = wanted.filter((_, i) => !matched[i]);
        if (bad.length) throw new Error(`Not a limb pathway: ${bad.join(", ")}. The Black Sun trunk is not a limb. Limb pathways: ${limbRoots.map((r: any) => r.name).join(", ")}.`);
        focus = { pathways: matched.map((r: any) => r.name), set_on: new Date().toISOString().slice(0, 10) };
        const content = renderFocus(focus);
        const now = new Date().toISOString();
        if (noteRow?.id) await sb.from("mavis_notes").update({ content, updated_at: now }).eq("id", noteRow.id);
        else await sb.from("mavis_notes").insert({ user_id: userId, title: FOCUS_NOTE_TITLE, content, tags: ["system", "focus"], updated_at: now });
      }
      if (!focus) return { focus: [], note: "No focus limbs set. Suggest two or three limb pathways the operator is already doing real work in, then call set_focus_limbs." };
      const rootByName = new Map<string, any>(limbRoots.map((r: any) => [norm(r.name), r]));
      const out: Array<Record<string, unknown>> = [];
      for (const name of focus.pathways) {
        const root = rootByName.get(norm(name));
        if (!root) { out.push({ pathway: name, note: "no longer a limb pathway" }); continue; }
        const { data: seqs } = await sb.from("skills").select("name, tier, proficiency, unlocked").eq("user_id", userId).eq("parent_skill_id", root.id).eq("unlocked", true).order("tier", { ascending: false }).limit(1);
        const cur = seqs?.[0];
        out.push({ pathway: root.name, current_sequence: cur?.name ?? null, proficiency: cur?.proficiency ?? null });
      }
      return { focus: out, set_on: focus.set_on, how_to_use: "When a quest could honestly train one of these, link it to that sequence. Never force a link that is not true." };
    }

    // Skills nothing is training: no open quest and idle for a while. Read-only; MAVIS offers quests for them.
    case "get_skill_coverage": {
      return await loadNeglected(sb, userId, Math.max(7, Math.min(180, Number(p.idle_days ?? 21) || 21)));
    }

    // Run the capability checkup now (the Run now button). Read-only probes; saves the checkup note. Rate limited so it
    // cannot be hammered: a run in the last 90 seconds is reused.
    case "run_capability_checkup": {
      const { data: prev } = await sb.from("mavis_notes").select("updated_at").eq("user_id", userId).eq("title", "MAVIS Capability Checkup").maybeSingle();
      if (prev?.updated_at && Date.now() - new Date(prev.updated_at).getTime() < 90_000) {
        return { reused: true, note: "A checkup ran less than 90 seconds ago, so its results were reused.", at: prev.updated_at };
      }
      const res = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/mavis-capability-checkup`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}` },
        body: JSON.stringify({ userId }),
        signal: AbortSignal.timeout(100_000),
      });
      const out = await res.json().catch(() => ({}));
      if (!res.ok || !out?.ok) throw new Error(`Checkup failed: ${out?.error ?? `HTTP ${res.status}`}`);
      return { reused: false, at: out.at, counts: out.counts, regressions: out.regressions };
    }

    // What MAVIS can verifiably do right now, from the weekly capability checkup note. Read-only.
    case "get_capabilities": {
      const { data: note } = await sb.from("mavis_notes").select("content, updated_at").eq("user_id", userId).eq("title", "MAVIS Capability Checkup").maybeSingle();
      if (!note) throw new Error("No capability checkup has run yet. Tell the operator you have not verified your tools.");
      const m = String(note.content ?? "").match(/```json\n([\s\S]*?)\n```/);
      let results: Array<{ label: string; category: string; status: string; detail: string }> = [];
      try { results = JSON.parse(m?.[1] ?? "{}").results ?? []; } catch { /* fall through to the text */ }
      const by = (st: string) => results.filter((r) => r.status === st).map((r) => `${r.label}: ${r.detail}`);
      return {
        checked_at: note.updated_at,
        rule: "Only 'verified' items are known to work. Never claim a broken or not_set_up item. For 'unproven', say a key exists but you have not tested it.",
        verified: by("verified"), broken: by("broken"), not_set_up: by("unconfigured"), unproven: by("unproven"),
      };
    }

    case "search_app":
    case "search_journal":
    case "search_vault": {
      // search_journal/search_vault are the same search pinned to one scope —
      // they predate search_app and stay because MAVIS's tool defs and the
      // persona action catalog already name them.
      const scope = action.type === "search_journal" ? "journal"
        : action.type === "search_vault" ? "vault"
        : String(p.scope ?? p.in ?? p.where ?? "").trim();
      const query = String(p.query ?? p.q ?? p.search ?? "").trim();
      if (!query) throw new Error(`${action.type} requires a query string`);

      const terms = extractTerms(query);
      const tsQuery = buildTsQuery(query);
      if (!tsQuery) {
        // Every token was filler or too short. Say so rather than running a
        // match-everything query and passing the newest rows off as hits.
        return {
          query,
          results: [],
          note: "No searchable terms in that query — name a specific word or phrase.",
        };
      }

      const limit = Math.min(Math.max(Number(p.limit ?? 5), 1), 25);
      const hits = await searchAppData(sb, userId, query, { scope, limit, embed: embedText });

      return {
        query,
        terms,
        searched: resolveScope(scope).map((t) => t.key),
        available_scopes: SEARCHABLE_KEYS,
        matched: hits.length,
        results: hits,
      };
    }

    case "recall_memory": {
      if (!p.query) throw new Error("recall_memory requires query string");
      const queryLower = (p.query as string).toLowerCase();
      const limit = typeof p.limit === "number" ? p.limit : 8;

      const [memoriesRes, sessionRes, tacitRes] = await Promise.all([
        sb.from("mavis_agent_memories")
          .select("content, summary, importance, tags, created_at")
          .eq("user_id", userId)
          .eq("status", "active")
          .ilike("content", `%${p.query}%`)
          .order("importance", { ascending: false })
          .limit(Math.ceil(limit / 2)),
        sb.from("mavis_memory")
          .select("content, role, importance_score, created_at")
          .eq("user_id", userId)
          .ilike("content", `%${p.query}%`)
          .gte("importance_score", 5)
          .order("created_at", { ascending: false })
          .limit(Math.floor(limit / 3)),
        sb.from("mavis_tacit")
          .select("key, value, category, created_at")
          .eq("user_id", userId)
          .ilike("value", `%${queryLower}%`)
          .limit(3),
      ]);

      const results = [
        ...(memoriesRes.data ?? []).map((r: any) => ({ source: "agent_memory", content: r.content, summary: r.summary, importance: r.importance, tags: r.tags, createdAt: r.created_at })),
        ...(sessionRes.data ?? []).map((r: any) => ({ source: "session_log", content: `[${r.role}] ${r.content}`, importance: r.importance_score ?? 5, createdAt: r.created_at })),
        ...(tacitRes.data ?? []).map((r: any) => ({ source: "tacit", content: `${r.key}: ${r.value}`, importance: 8, tags: [r.category] })),
      ].sort((a, b) => (b.importance ?? 0) - (a.importance ?? 0)).slice(0, limit);

      return { query: p.query, results, count: results.length };
    }

    // ── Sandbox: multi-language code execution ────────────────
    case "execute_in_sandbox": {
      const code = String(p.code ?? "").trim();
      if (!code) throw new Error("execute_in_sandbox requires a 'code' parameter");

      const language = String(p.language ?? "python");
      const sessionId = p.session_id ? String(p.session_id) : undefined;
      const timeout = typeof p.timeout === "number" ? p.timeout : 30;

      const sandboxUrl = Deno.env.get("PYTHON_SANDBOX_URL");
      if (!sandboxUrl) {
        // Fall back to mavis-code-exec which handles Python
        const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
        const serviceKey  = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
        const res = await fetch(`${supabaseUrl}/functions/v1/mavis-code-exec`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${serviceKey}` },
          body: JSON.stringify({ code }),
        });
        if (!res.ok) throw new Error(`Code exec error (${res.status})`);
        return await res.json();
      }

      const res = await fetch(`${sandboxUrl}/execute`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, language, session_id: sessionId, timeout }),
        signal: AbortSignal.timeout(60000),
      });
      if (!res.ok) throw new Error(`Sandbox error (${res.status}): ${await res.text()}`);
      const data = await res.json();

      // Persist result as a note
      const ts = new Date().toISOString().slice(0, 16).replace("T", " ");
      await sb.from("mavis_notes").insert({
        user_id: userId,
        title: `[${language.toUpperCase()}] ${ts}`,
        content: `\`\`\`${language}\n${code.slice(0, 2000)}\n\`\`\`\n\n**Output:**\n\`\`\`\n${data.stdout ?? ""}${data.error ? `\nError: ${data.error}` : ""}\n\`\`\``,
        tags: ["code-execution", language, "auto"],
        aliases: [],
        properties: { skip_sr: true, source: "sandbox", language, session_id: data.session_id },
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }).catch(() => {});

      return data;
    }

    // ── Edit file: queue for confirmation, never auto-execute ─
    case "edit_file": {
      const path = String(p.path ?? "").trim();
      const description = String(p.description ?? "").trim();
      const newContent = String(p.new_content ?? "").trim();
      if (!path || !newContent) throw new Error("edit_file requires 'path' and 'new_content'");

      await sb.from("mavis_tasks").insert({
        user_id: userId,
        type: "edit_file",
        description: `Edit: ${path}${description ? " — " + description : ""}`,
        status: "pending",
        payload: { title: `Edit: ${path}`, requires_confirmation: true, params: { path, description, old_content: p.old_content ?? "", new_content: newContent } },
        created_at: new Date().toISOString(),
      }).catch(() => {});

      await logActivity(sb, userId, "edit_file_proposed", `Proposed edit to ${path}`, 5);
      return { queued: true, path, message: "Edit queued for confirmation in Inbox" };
    }

    // ── Git operation: read-only auto; write ops queued ───────
    case "git_operation": {
      const operation = String(p.operation ?? "status");
      const readOnly = ["status", "diff", "log"].includes(operation);

      if (!readOnly) {
        // Commit/push: queue for confirmation
        await sb.from("mavis_tasks").insert({
          user_id: userId,
          type: "git_operation",
          description: p.message ? `Commit: ${p.message}` : `Git ${operation}`,
          status: "pending",
          payload: { title: `Git ${operation}`, requires_confirmation: true, params: p },
          created_at: new Date().toISOString(),
        }).catch(() => {});
        return { queued: true, operation, message: `Git ${operation} queued for confirmation` };
      }

      // Read-only: run via sandbox bash if available
      const sandboxUrl = Deno.env.get("PYTHON_SANDBOX_URL");
      if (!sandboxUrl) return { operation, message: "Sandbox not configured — cannot run git commands" };
      const cmd = operation === "diff" ? "git diff HEAD --stat" :
                  operation === "log"  ? "git log --oneline -10" : "git status";
      const res = await fetch(`${sandboxUrl}/execute`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: cmd, language: "bash", timeout: 15 }),
        signal: AbortSignal.timeout(20000),
      });
      if (!res.ok) return { operation, error: `Sandbox error (${res.status})` };
      return await res.json();
    }

    // ── Browse page: delegate to internet agent ───────────────
    case "browse_page": {
      const url = String(p.url ?? "").trim();
      if (!url) throw new Error("browse_page requires a 'url' parameter");
      const task = String(p.task ?? "Extract the main content and key information from this page.");

      const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
      const serviceKey  = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
      const res = await fetch(`${supabaseUrl}/functions/v1/mavis-agent-reach`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${serviceKey}` },
        body: JSON.stringify({ task: `${task}\n\nURL: ${url}`, userId }),
        signal: AbortSignal.timeout(60000),
      });
      if (!res.ok) throw new Error(`Agent reach error (${res.status}): ${await res.text()}`);
      const data = await res.json();
      return { url, content: data.content ?? data.result ?? data, task };
    }

    // ── WEB SEARCH ──────────────────────────────────────────────────────────
    case "search_web": {
      const query = String(p.query ?? p.q ?? "").trim();
      if (!query) return { error: "query required" };
      const maxResults = Number(p.max_results ?? p.num ?? 5);
      const tavilyKey = getTavilyKey();
      if (tavilyKey) {
        const res = await fetch("https://api.tavily.com/search", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ api_key: tavilyKey, query, max_results: maxResults, include_answer: true }),
          signal: AbortSignal.timeout(20_000),
        });
        if (res.ok) {
          const data = await res.json();
          return { results: data.results ?? [], answer: data.answer ?? null, query };
        }
      }
      const providerKeys = {
        openai: Deno.env.get("OPENAI_API") ?? Deno.env.get("OPENAI_API_KEY") ?? "",
        claude: Deno.env.get("ANTHROPIC_API_KEY") ?? "",
        grok:   Deno.env.get("GROK_API_KEY") ?? Deno.env.get("XAI_API_KEY") ?? "",
        gemini: Deno.env.get("GEMINI_API_KEY") ?? "",
        groq:   Deno.env.get("GROQ_API_KEY") ?? "",
      };
      const hasAnyKey = providerKeys.gemini || providerKeys.groq || providerKeys.grok || providerKeys.claude || providerKeys.openai;
      if (hasAnyKey) {
        try {
          const answer = (await callWithFallback(
            "grok",
            [{ role: "user", content: `Search the web for: ${query}. Return a concise answer with sources.` }],
            "",
            providerKeys,
          )).content;
          if (answer) return { answer, query };
        } catch { /* fall through */ }
      }
      return { error: "Search unavailable — set TAVILY_API_KEY or an AI provider key in Supabase secrets", query };
    }

    // ── BROWSE URL ──────────────────────────────────────────────────────────
    case "browse_url": {
      const url = String(p.url ?? p.href ?? "").trim();
      if (!url) return { error: "url required" };
      const firecrawlKey = Deno.env.get("FIRECRAWL_API_KEY") ?? "";
      if (firecrawlKey) {
        const res = await fetch("https://api.firecrawl.dev/v1/scrape", {
          method: "POST",
          headers: { "Content-Type": "application/json", "Authorization": `Bearer ${firecrawlKey}` },
          body: JSON.stringify({ url, formats: ["markdown"], onlyMainContent: true }),
          signal: AbortSignal.timeout(25_000),
        });
        if (res.ok) {
          const data = await res.json();
          const content = data.data?.markdown ?? data.data?.content ?? "";
          return { url, content: content.slice(0, 10_000) };
        }
      }
      const jinaKey = Deno.env.get("JINA_API_KEY") ?? "";
      const jinaRes = await fetch(`https://r.jina.ai/${url}`, {
        headers: { ...(jinaKey ? { "Authorization": `Bearer ${jinaKey}` } : {}), "Accept": "text/plain" },
        signal: AbortSignal.timeout(20_000),
      });
      if (jinaRes.ok) {
        const text = await jinaRes.text();
        return { url, content: text.slice(0, 10_000) };
      }
      return { error: `Could not fetch ${url} — set FIRECRAWL_API_KEY or JINA_API_KEY in Supabase secrets` };
    }

    // ── DOMAIN / CURSE / TERRAIN / AURA / ZONE EFFECTS ─────────────────────
    case "create_domain_effect": {
      const { error } = await sb.from("mavis_domain_effects").insert({
        user_id: userId,
        name: String(p.name || "Unknown Effect"),
        description: p.description ? String(p.description) : null,
        effect_type: String(p.effect_type || "domain"),
        stat_modifiers: Array.isArray(p.stat_modifiers) ? p.stat_modifiers : [],
        area_effects: Array.isArray(p.area_effects) ? p.area_effects : [],
        is_active: p.is_active !== undefined ? Boolean(p.is_active) : true,
        expires_at: p.expires_at ? String(p.expires_at) : null,
        source: p.source ? String(p.source) : null,
      });
      if (error) throw error;
      await logActivity(sb, userId, "domain_effect_created", `Domain effect applied: ${String(p.name || "Unknown Effect")}`, 0);
      return;
    }

    case "update_domain_effect": {
      const effectId = await resolveId(sb, userId, "mavis_domain_effects", (p.effect_id || p.id) as string, (p.effect_name || p.name) as string);
      const updates: Record<string, unknown> = {};
      for (const key of ["name", "description", "effect_type", "stat_modifiers", "area_effects", "is_active", "expires_at", "source"]) {
        if (p[key] !== undefined) updates[key] = p[key];
      }
      await keepForUndo(sb, userId, "mavis_domain_effects", effectId, updates);
      const { data: updated, error } = await sb.from("mavis_domain_effects").update(updates).eq("id", effectId).eq("user_id", userId).select("id");
      if (error) throw error;
      if (!updated || updated.length === 0) throw new Error(`mavis_domain_effects: update matched no row for id "${effectId}"`);
      await logActivity(sb, userId, "domain_effect_updated", `Domain effect updated: ${String(p.name || effectId)}`, 0);
      return;
    }

    case "delete_domain_effect": {
      const effectId = await resolveId(sb, userId, "mavis_domain_effects", (p.effect_id || p.id) as string, (p.effect_name || p.name) as string);
      const { data: deleted, error } = await sb.from("mavis_domain_effects").delete().eq("id", effectId).eq("user_id", userId).select("id");
      if (error) throw error;
      if (!deleted || deleted.length === 0) throw new Error(`mavis_domain_effects: delete matched no row for id "${effectId}"`);
      await logActivity(sb, userId, "domain_effect_deleted", `Domain effect removed: ${String(p.name || effectId)}`, 0);
      return;
    }

    // ── AGENT IDENTITY (cryptographic action signing) ───
    // mavis-agent-identity was fully built (mavis_agent_identity table,
    // mavis_agent_traces.signature column) and the chat system prompt already
    // told the LLM it could call these — but nothing here ever handled them,
    // so every attempt returned "unknown action". Found via Execution
    // Blueprint Stage D triage.
    case "generate_keypair":
    case "sign_action":
    case "verify_action":
    case "get_identity": {
      const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
      const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
      const res = await fetch(`${supabaseUrl}/functions/v1/mavis-agent-identity`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": `Bearer ${serviceRoleKey}` },
        body: JSON.stringify({ ...p, action: actionType, userId }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) throw new Error(`mavis-agent-identity failed (${res.status}): ${await res.text()}`);
      return;
    }

    // ── SMART HOME (Home Assistant / Philips Hue) ───────
    // mavis-home is fully implemented and mavis_capabilities already lists
    // smart_home/iot_control as pointing here — but nothing dispatched to it.
    // The sub-action (get_states/call_service/turn_on/turn_off/toggle/
    // set_scene/get_hue_lights/set_hue_light/status) must be included in
    // params as `action`. Found via Execution Blueprint Stage D triage.
    case "smart_home":
    case "iot_control": {
      if (!p.action) throw new Error("smart_home requires an 'action' parameter (e.g. turn_on, get_states, set_scene)");
      const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
      const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
      const res = await fetch(`${supabaseUrl}/functions/v1/mavis-home`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": `Bearer ${serviceRoleKey}` },
        body: JSON.stringify({ ...p, userId }),
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) throw new Error(`mavis-home failed (${res.status}): ${await res.text()}`);
      return;
    }

    // ── MARKET DATA (stocks / crypto) ───────────────────
    // Same situation as smart_home above — fully built, listed in
    // mavis_capabilities, never dispatched. Found via Execution Blueprint
    // Stage D triage.
    case "get_market_data": {
      const symbols = p.symbols ?? (p.symbol ? [p.symbol] : undefined);
      if (!symbols) throw new Error("get_market_data requires a 'symbols' array (or a single 'symbol')");
      const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
      const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
      const res = await fetch(`${supabaseUrl}/functions/v1/mavis-market-data`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": `Bearer ${serviceRoleKey}` },
        body: JSON.stringify({ type: p.type ?? "stock", symbols, userId }),
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) throw new Error(`mavis-market-data failed (${res.status}): ${await res.text()}`);
      return;
    }

    // ── UNDO LAST DELETE(S) ──────────────────────────────
    // Restores the most recent not-yet-undone row(s) from action_undo_log,
    // populated by the trg_log_delete_for_undo DB trigger on every
    // user-owned table — catches deletions from chat AND the dashboard's
    // own trash-icon buttons, not just this action layer. This is a real
    // stack, not a single slot: each restore marks its log row undone, so
    // the NEXT call (or the next iteration of the loop below) naturally
    // pops the next-most-recent still-live deletion — repeated "undo"
    // walks arbitrarily far back. `count` just lets one call pop several
    // levels at once instead of requiring one round-trip per level.
    case "undo_last_action": {
      const requestedCount = Number(p.count ?? 1);
      const count = Math.min(Math.max(Number.isFinite(requestedCount) ? Math.trunc(requestedCount) : 1, 1), 20);

      const restored: Array<{ table: string; name: string }> = [];
      for (let i = 0; i < count; i++) {
        // Fetch a small window, not just the top row: deleting a quest with
        // sub-quests logs the parent and every cascaded child in the same
        // transaction, so they tie on deleted_at and sort by random id — a
        // child can come first, its insert then fails the parent FK, and the
        // un-undone entry wedges the whole stack. Pick the first candidate
        // whose parent is gone from the pending set (or already restored).
        const { data: candidates, error: findErr } = await sb.from("action_undo_log")
          .select("id, table_name, row_data")
          .eq("user_id", userId)
          .is("undone_at", null)
          .order("deleted_at", { ascending: false })
          .order("id", { ascending: false })
          .limit(20);
        if (findErr) throw findErr;
        if (!candidates?.length) break; // stack exhausted — stop silently, return what we got

        const pendingRowIds = new Set(
          (candidates as any[]).map((c) => (c.row_data as any)?.id).filter(Boolean),
        );
        let entry: any = null;
        for (const c of candidates as any[]) {
          const parentId = (c.row_data as any)?.parent_quest_id;
          if (!parentId || !pendingRowIds.has(parentId)) { entry = c; break; }
        }
        if (!entry) entry = (candidates as any[])[0]; // cycle or missing window — fall back to newest

        // embedding/fts are search-index artifacts, not part of the item itself —
        // vector/tsvector values don't round-trip reliably through jsonb, and
        // every write path in this codebase already treats re-embedding as a
        // separate async step rather than something inserts carry inline.
        const row = { ...(entry.row_data as Record<string, any>) };
        delete row.embedding;
        delete row.fts;

        // An edit puts the old values back; a delete puts the row back.
        const { error: insErr } = row.__edit
          ? await sb.from(entry.table_name as string).update(row.__edit).eq("id", row.row_id).eq("user_id", userId)
          : await sb.from(entry.table_name as string).insert(row);
        if (insErr) throw insErr;

        await sb.from("action_undo_log").update({ undone_at: new Date().toISOString() }).eq("id", entry.id);

        const label = String(row.name ?? row.title ?? row.type ?? row.display_name ?? row.objective ?? entry.id);
        await logActivity(sb, userId, "item_created", `Restored "${label}" (undo)`, 0);
        restored.push({ table: entry.table_name as string, name: label });
      }

      if (restored.length === 0) throw new Error("Nothing to undo — no recent edits or deletions found.");

      const { count: remaining } = await sb.from("action_undo_log")
        .select("id", { count: "exact", head: true })
        .eq("user_id", userId)
        .is("undone_at", null);

      // Back-compat: single-item undo keeps returning flat {table, name} —
      // the MavisPageControl undo button already reads those fields directly.
      return restored.length === 1
        ? { table: restored[0].table, name: restored[0].name, restored, remaining: remaining ?? 0 }
        : { restored, count: restored.length, remaining: remaining ?? 0 };
    }

    case "schedule_post": {
      if (!action.approved) throw new Error(`"schedule_post" publishes on your behalf, so it needs the operator's approval.`);
      const when = new Date(String(p.scheduled_at ?? ""));
      if (!p.content || Number.isNaN(when.getTime())) throw new Error("schedule_post needs content and scheduled_at.");
      const { data, error } = await sb.from("mavis_social_posts").insert({ user_id: userId, platform: String(p.platform ?? "twitter"), persona: String(p.persona ?? "nora_vale"), content: String(p.content), scheduled_at: when.toISOString(), status: "scheduled" }).select("id, platform, scheduled_at").single();
      if (error) throw error;
      return data;
    }

    case "create_webhook": {
      if (!action.approved) throw new Error(`"create_webhook" sends your data to an outside address, so it needs the operator's approval.`);
      const url = String(p.endpoint_url ?? "");
      if (!/^https:\/\//.test(url) || !Array.isArray(p.event_types) || !p.event_types.length) throw new Error("create_webhook needs an https endpoint_url and event_types.");
      const { data, error } = await sb.from("webhook_dispatch_config").insert({ user_id: userId, name: String(p.name ?? "Webhook"), endpoint_url: url, event_types: p.event_types, active: p.active !== false }).select("id, name").single();
      if (error) throw error;
      return data;
    }

    case "create_workflow": {
      if (!action.approved) throw new Error(`"create_workflow" can send messages when it runs, so it needs the operator's approval.`);
      if (!p.name || !Array.isArray(p.steps) || !p.steps.length) throw new Error("create_workflow needs a name and steps.");
      const { data, error } = await sb.from("workflows").insert({ user_id: userId, name: String(p.name), description: String(p.description ?? ""), trigger_type: String(p.trigger_type ?? "manual"), trigger_config: p.trigger_config ?? {}, steps: p.steps, is_active: true }).select("id, name").single();
      if (error) throw error;
      return data;
    }

    case "get_autonomy_settings": {
      const { data, error } = await sb.from("mavis_autonomy_config").select("action_type, tier").eq("user_id", userId);
      if (error) throw error;
      return { settings: data ?? [], defaults: DEFAULT_TIERS, note: "Tiers: auto (does it and tells you), queue (ready for your tap), approve (asks first). Anything unlisted asks first." };
    }

    case "set_autonomy": {
      if (!action.approved) throw new Error(`Changing what MAVIS may do on its own needs the operator's approval.`);
      const tier = p.permission_level === "always" ? "auto" : p.permission_level === "never" || p.permission_level === "ask" ? "approve" : String(p.tier ?? "");
      const actionName = String(p.action_category ?? p.action_type ?? "");
      if (!actionName || !isTier(tier)) throw new Error("set_autonomy needs action_category and permission_level (always or ask).");
      const { error } = await sb.from("mavis_autonomy_config").upsert({ user_id: userId, action_type: actionName, tier, updated_at: new Date().toISOString() }, { onConflict: "user_id,action_type" });
      if (error) throw error;
      return { action_type: actionName, tier };
    }

    default: {
      // Google reads (Drive, Docs, Sheets, Gmail, Calendar): chat advertises these tools but they had no handler here, so every
      // call died as "Unknown MAVIS action" and MAVIS reported Google as disconnected. The accounts are authorized through Composio.
      if (composioHandles(action.type)) {
        const cx = await viaComposio(sb, userId, action.type, p);
        if (cx !== undefined) return cx;
        throw new Error(`Google is not connected for "${action.type}". Connect the account in Settings > Integrations (Connect an app), then try again.`);
      }
      const routed = await runRouted(sb, userId, actionType, p, action);
      if (routed !== undefined) return routed;
      // Activepieces fallback — dispatch to a configured flow for any action type
      // not handled natively. Set ACTIVEPIECES_BASE_URL and ACTIVEPIECES_FLOWS (JSON
      // map of actionType → flow ID) in Supabase secrets to enable.
      const apBase    = Deno.env.get("ACTIVEPIECES_BASE_URL");
      const apFlowsRaw = Deno.env.get("ACTIVEPIECES_FLOWS");
      if (apBase && apFlowsRaw) {
        try {
          const flowMap: Record<string, string> = JSON.parse(apFlowsRaw);
          const flowId = flowMap[actionType];
          if (flowId) {
            const res = await fetch(`${apBase}/api/v1/webhooks/${flowId}/sync`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ actionType, params: p, userId }),
              signal: AbortSignal.timeout(30000),
            });
            if (!res.ok) throw new Error(`Activepieces returned ${res.status}: ${await res.text()}`);
            const data = await res.json();
            return { dispatched_to: "activepieces", flowId, result: data };
          }
        } catch (apErr) {
          throw new Error(
            `Activepieces dispatch failed for "${actionType}": ${apErr instanceof Error ? apErr.message : String(apErr)}`
          );
        }
      }
      throw new Error(`Unknown MAVIS action: ${action.type}`);
    }
  }
}

// ── Main handler ──────────────────────────────────────────
const serve = operatorServe();
serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const token = authHeader.replace("Bearer ", "");
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const anonKey = Deno.env.get("SUPABASE_PUBLISHABLE_KEY") ?? Deno.env.get("SUPABASE_ANON_KEY") ?? "";
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

    const adminClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });

    // Parse body early — needed for service-role userId pass-through
    const body = await req.json();
    const actions = Array.isArray(body?.actions) ? (body.actions as MavisAction[]) : [];

    let userId: string;

    if (token === serviceRoleKey && body.userId) {
      // Server-to-server call (telegram-webhook, task-executor, etc.)
      // Trust the userId from the body when the service role key is presented
      userId = String(body.userId);
    } else {
      // Normal frontend call — validate the user's JWT
      const userClient = createClient(supabaseUrl, anonKey, {
        global: { headers: { Authorization: authHeader } },
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      });
      const { data: userData, error: userError } = await userClient.auth.getUser(token);
      if (userError || !userData?.user?.id) {
        return new Response(JSON.stringify({ error: "Unauthorized" }), {
          status: 401,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      userId = userData.user.id;
    }

    const results: Array<{ type: string; success: boolean; error?: string; data?: Record<string, unknown> }> = [];
    for (const action of actions) {
      try {
        const isServer = token === serviceRoleKey;
        const actionData = await executeAction(adminClient, userId, { ...action, auth: authHeader, approved: !isServer || body.confirmed === true });
        results.push({ type: action.type, success: true, data: (actionData as Record<string, unknown>) ?? undefined });
      } catch (error) {
        console.error("mavis-actions failed:", action.type, serializeError(error));
        results.push({
          type: action.type,
          success: false,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    return new Response(JSON.stringify({ ok: true, results }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (error) {
    console.error("mavis-actions fatal:", serializeError(error));
    return new Response(JSON.stringify({ error: error instanceof Error ? error.message : "Unknown error" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
