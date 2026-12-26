// Acting quests. In this system a sequence is digested by living it, not by points: you play the role in a real situation
// on purpose, and notice what changes. An acting quest turns a sequence's own lore (its role and its three real-world
// abilities) into that assignment. Built from the skill rows, no model call, so every quest is specific to its sequence.
//
// MAVIS can issue one for ANY pathway or sequence on request, and the daily System run issues a handful on its own, choosing
// the limb sequences that have gone longest without one. The Black Sun trunk is NOT chosen automatically: it already moves
// fastest, and acting quests are meant to bring the limbs up. (Ask for it by name and you get one.) At most one acting quest
// is open per sequence, so the board cannot flood.
import { frontierSequence } from "./sefirot.ts";

export const ACTING_CATEGORY = "Acting";
export const DEFAULT_ACTING_POOL = 10;
export const MAX_ACTING_POOL = 32;
export const ACTING_BASE_XP = 100;
/** A sequence this many places behind the Black Sun's earns a catch-up bonus; the bonus stops growing at +50%. */
export const CATCH_UP_FROM_GAP = 2;
/** A limb whose sequence is at least this far along is preferred, so sequences get finished rather than all left half-done. */
export const FINISHING_FROM = 60;

/**
 * Soft cap, never a block. In any rolling 24 hours the first ACTING_FULL_RATE acting quests pay in full, the next
 * ACTING_HALF_RATE pay half, and any after that pay a quarter. Full rate returns as old completions pass 24 hours.
 */
export const ACTING_FULL_RATE = 8;
export const ACTING_HALF_RATE = 8;
export const ACTING_TAPER_WINDOW_HOURS = 24;

/** `doneInWindow` = acting quests already completed in the last 24 hours, not counting the one being completed now. */
export const taperMultiplier = (doneInWindow: number): number =>
  doneInWindow < ACTING_FULL_RATE ? 1 : doneInWindow < ACTING_FULL_RATE + ACTING_HALF_RATE ? 0.5 : 0.25;

export function taperNote(doneInWindow: number): string | null {
  const m = taperMultiplier(doneInWindow);
  if (m === 1) return null;
  return `Acting-quest taper: this was acting quest number ${doneInWindow + 1} in 24 hours, so it paid ${Math.round(m * 100)}% XP. Full rate returns as completions older than ${ACTING_TAPER_WINDOW_HOURS} hours drop out. Tell the operator plainly.`;
}

/** XP multiplier for being `gap` sequences behind the trunk: 1 below the threshold, then +15% per sequence past the first, capped at +50%. */
export const catchUpMultiplier = (gap: number): number => (gap >= CATCH_UP_FROM_GAP ? 1 + Math.min(0.5, 0.15 * (gap - 1)) : 1);

// deno-lint-ignore no-explicit-any
type Row = any;

export interface ActingDraft {
  title: string;
  description: string;
  quest_type: "side";
  difficulty: "Normal";
  category: string;
  xp_reward: number;
  completion_criteria: string[];
  linked_skill_ids: string[];
  link_abilities: false;
  /** For reports only: which pathway and sequence this is about. */
  pathway: string;
  sequence: string;
}

/**
 * Is this an acting quest? Its category says so, or its title or description plainly calls it one. MAVIS writes quests in chat
 * too, and one described as a "retroactive acting quest" carried no category, so it was treated as an ordinary quest and the
 * Black Sun got attached. Anything caught here is filed under "Acting" and never feeds the trunk.
 */
export function isActingQuest(q: { category?: unknown; title?: unknown; description?: unknown }): boolean {
  if (String(q.category ?? "") === ACTING_CATEGORY) return true;
  const title = String(q.title ?? "");
  const desc = String(q.description ?? "").slice(0, 400);
  return /^act the role\b/i.test(title) || /\bacting quest\b/i.test(`${title} ${desc}`);
}

/** How many to issue to bring a standing pool of `pool` up to size when `open` are already out. */
export const topUpCount = (pool: number, open: number): number => Math.max(0, Math.floor(pool) - Math.max(0, Math.floor(open)));

export const actingTitle = (seqName: string) => `Act the role: ${seqName}`;

export function firstSentence(text: string | null | undefined, max = 240): string {
  const t = String(text ?? "").replace(/\s+/g, " ").trim();
  if (!t) return "";
  const first = t.split(/(?<=[.!?])\s/)[0] ?? t;
  return first.length > max ? `${first.slice(0, max - 1).trimEnd()}…` : first;
}

const STOP = new Set(["the", "and", "that", "this", "with", "from", "your", "into", "their", "have", "will", "can", "for", "are", "you", "but", "not", "who", "what", "when", "more", "than", "they", "them", "his", "her", "its", "one", "all", "any"]);
const words = (s: string): Set<string> => new Set(s.toLowerCase().match(/[a-z]{4,}/g)?.filter((w) => !STOP.has(w)) ?? []);

/** The general (non-Beyonder) skill that best fits this sequence's lore, or null when nothing fits well enough. */
export function pickGeneralSkill(lore: string, general: Row[]): Row | null {
  const lw = words(lore);
  let best: Row | null = null;
  let bestScore = 0;
  for (const g of general) {
    const gw = words(`${g.name} ${g.description ?? ""}`);
    let score = 0;
    for (const w of gw) if (lw.has(w)) score += 1;
    if (score > bestScore) { best = g; bestScore = score; }
  }
  return bestScore >= 2 ? best : null;
}

export function actingDraft(root: Row, seq: Row, abilities: Row[], general: Row[], trunkTier = 0): ActingDraft {
  const role = firstSentence(seq.description) || `Play the part of ${seq.name} on purpose.`;
  const ordered = [...abilities].sort((a, b) => Number(a.proficiency ?? 0) - Number(b.proficiency ?? 0) || String(a.name).localeCompare(String(b.name)));
  const focusAbility = ordered[0] ?? null;
  const lines = ordered.map((a) => `- ${a.name}${firstSentence(a.description, 160) ? `: ${firstSentence(a.description, 160)}` : ""}`);
  const lore = `${seq.name} ${seq.description ?? ""} ${abilities.map((a) => `${a.name} ${a.description ?? ""}`).join(" ")}`;
  const gen = pickGeneralSkill(lore, general);
  const ids = [seq.id, focusAbility?.id, gen?.id].filter((x): x is string => !!x);
  const gap = root.is_sovereign_trunk ? 0 : Math.max(0, trunkTier - Number(seq.tier ?? 0));
  const mult = catchUpMultiplier(gap);
  const xp = Math.round(ACTING_BASE_XP * mult);
  return {
    title: actingTitle(seq.name),
    description: [
      `${root.name}, Sequence ${10 - Number(seq.tier ?? 0)}: ${seq.name}. ${role}`,
      "A sequence is digested by living it. Pick one real situation today or this week where you can play this role on purpose, then notice what changes in you and in the room.",
      lines.length ? `Ways to play it:\n${lines.join("\n")}` : "",
      mult > 1 ? `Catch-up bonus: +${Math.round((mult - 1) * 100)}% XP, because this pathway is ${gap} sequences behind the Black Sun.` : "",
    ].filter(Boolean).join("\n\n"),
    quest_type: "side",
    difficulty: "Normal",
    category: ACTING_CATEGORY,
    xp_reward: xp,
    completion_criteria: [
      "Name a real situation before you start",
      `Play ${seq.name} on purpose${focusAbility ? ` (${focusAbility.name} is a good one to use)` : ""}`,
      "Write two lines: what you did, and what changed",
    ],
    linked_skill_ids: ids,
    link_abilities: false,
    pathway: String(root.name),
    sequence: String(seq.name),
  };
}

export interface ActingPlanInput {
  rows: Row[];                       // the whole skills tree for the operator (Beyonder and general)
  openTitles: Set<string>;           // titles of acting quests that are open now
  lastActedAt: Map<string, number>;  // sequence name -> ms of its most recent acting quest (any status)
  focus?: string[];                  // focus limb pathway names
  limit?: number;                    // how many to draft when choosing automatically
  pathways?: string[];               // explicit: these pathways' current sequences
  sequences?: string[];              // explicit: these sequences by name
}
export interface Skipped { target: string; reason: string }

const norm = (s: string) => String(s ?? "").toLowerCase().replace(/[_\s]+/g, " ").trim();

export function planActing(input: ActingPlanInput): { drafts: ActingDraft[]; skipped: Skipped[] } {
  const bey = input.rows.filter((r) => r.category === "Beyonder");
  const general = input.rows.filter((r) => r.category !== "Beyonder" && !r.parent_skill_id);
  const roots = bey.filter((r) => !r.parent_skill_id);
  const seqsOf = (root: Row) => bey.filter((r) => r.parent_skill_id === root.id);
  const abilitiesOf = (seq: Row) => bey.filter((r) => r.parent_skill_id === seq.id);
  const skipped: Skipped[] = [];
  const drafts: ActingDraft[] = [];
  const taken = new Set<string>();
  const trunkRoot = roots.find((r) => r.is_sovereign_trunk);
  const trunkTier = Number((trunkRoot ? frontierSequence(seqsOf(trunkRoot)) : null)?.tier ?? 0);

  const add = (root: Row, seq: Row, label: string): boolean => {
    if (!seq || !seq.unlocked) { skipped.push({ target: label, reason: "that sequence is not unlocked yet" }); return false; }
    const title = actingTitle(seq.name);
    if (input.openTitles.has(title) || taken.has(title)) { skipped.push({ target: label, reason: "an acting quest for it is already open" }); return false; }
    taken.add(title);
    drafts.push(actingDraft(root, seq, abilitiesOf(seq), general, trunkTier));
    return true;
  };

  const explicit = (input.pathways?.length ?? 0) + (input.sequences?.length ?? 0) > 0;
  if (explicit) {
    for (const name of input.pathways ?? []) {
      const root = roots.find((r) => norm(r.name) === norm(name));
      if (!root) { skipped.push({ target: name, reason: "no pathway by that name" }); continue; }
      const cur = frontierSequence(seqsOf(root));
      if (!cur) { skipped.push({ target: name, reason: "no sequence is unlocked" }); continue; }
      add(root, cur, name);
    }
    for (const name of input.sequences ?? []) {
      const seq = bey.find((r) => r.parent_skill_id && roots.some((p) => p.id === r.parent_skill_id) && norm(r.name) === norm(name));
      if (!seq) { skipped.push({ target: name, reason: "no sequence by that name" }); continue; }
      add(roots.find((p) => p.id === seq.parent_skill_id)!, seq, name);
    }
    return { drafts, skipped };
  }

  // Automatic choice: limb pathways only. Focus limbs first, then sequences already well along (so they get finished and the
  // ritual opens), then whichever has gone longest without an acting quest. A sequence at 100% is waiting for its Ascension
  // Ritual, so it is left to that.
  const finishing = (seq: Row) => Number(seq.proficiency ?? 0) >= FINISHING_FROM;
  const focus = new Set((input.focus ?? []).map(norm));
  const candidates = roots.filter((root) => !root.is_sovereign_trunk).map((root) => ({ root, seq: frontierSequence(seqsOf(root)) }))
    .filter((c): c is { root: Row; seq: Row } => !!c.seq && Number(c.seq.proficiency ?? 0) < 100)
    .sort((a, b) =>
      Number(focus.has(norm(b.root.name))) - Number(focus.has(norm(a.root.name))) ||
      Number(finishing(b.seq)) - Number(finishing(a.seq)) ||
      (input.lastActedAt.get(a.seq.name) ?? 0) - (input.lastActedAt.get(b.seq.name) ?? 0) ||
      String(a.root.name).localeCompare(String(b.root.name)));
  const limit = Math.max(0, Math.min(MAX_ACTING_POOL, input.limit ?? DEFAULT_ACTING_POOL));
  for (const c of candidates) {
    if (drafts.length >= limit) break;
    if (input.openTitles.has(actingTitle(c.seq.name))) continue; // quiet skip: not worth reporting in an automatic run
    add(c.root, c.seq, c.root.name);
  }
  return { drafts, skipped };
}
