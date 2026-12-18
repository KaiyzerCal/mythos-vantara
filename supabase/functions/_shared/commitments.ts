// Commitments: things you said you would do, by when, and to whom. A commitment is a quest with the category "Commitment" and
// a real deadline, so it appears in the Today window, gets the deadline nudges and pays XP like any quest. What makes it a
// commitment is that it is a promise: it needs a date, it may be owed to someone, and when it slips MAVIS asks you to keep it,
// renegotiate it or drop it instead of letting it sit.
import { parseDeadline } from "./questDeadline.ts";

export const COMMITMENT_CATEGORY = "Commitment";
const HOUR = 3_600_000;

/** The UTC instant of 23:59 on a calendar date in the given IANA timezone (UTC if the zone is unknown). */
export function endOfLocalDay(date: string, timeZone?: string | null): string | null {
  const m = date.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const guess = Date.UTC(y, mo - 1, d, 23, 59, 0);
  try {
    // Offset of the zone at that moment: what the clock there reads versus UTC.
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: timeZone || "UTC", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(new Date(guess));
    const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
    const asLocal = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"));
    return new Date(guess - (asLocal - guess)).toISOString();
  } catch {
    return new Date(guess).toISOString();
  }
}

export interface CommitmentInput { what?: unknown; due?: unknown; to?: unknown; why?: unknown; importance?: unknown }

/** The create_quest parameters for a commitment, or an error message when it is not a usable promise yet. */
export function commitmentQuest(i: CommitmentInput, timeZone?: string | null): { params: Record<string, unknown> } | { error: string } {
  const what = String(i.what ?? "").trim();
  if (!what) return { error: "A commitment needs to say what you will do." };
  const dueRaw = typeof i.due === "string" && /^\d{4}-\d{2}-\d{2}$/.test(i.due.trim()) ? endOfLocalDay(i.due.trim(), timeZone) : parseDeadline(i.due);
  if (!dueRaw) return { error: "A commitment needs a due date. Ask when it is promised for." };
  const to = String(i.to ?? "").trim();
  const why = String(i.why ?? "").trim();
  const importance = ["low", "high"].includes(String(i.importance)) ? String(i.importance) : "normal";
  const tier = importance === "low" ? { difficulty: "Easy", xp_reward: 30 } : importance === "high" ? { difficulty: "Hard", xp_reward: 120 } : { difficulty: "Normal", xp_reward: 60 };
  return {
    params: {
      title: `Commitment: ${what}`.slice(0, 110),
      description: `Promised ${to ? `to ${to}` : "to myself"}${why ? `. Why it matters: ${why}` : ""}.`,
      quest_type: "side",
      category: COMMITMENT_CATEGORY,
      ...tier,
      deadline: dueRaw,
      completion_criteria: to ? ["Do it", `Tell ${to} it is done`] : ["Do it"],
    },
  };
}

export interface CommitmentQuest { id?: string; title: string; status: string; category?: string | null; deadline?: string | null; description?: string | null; updated_at?: string | null }

export function summarizeCommitments(quests: CommitmentQuest[], now = Date.now()) {
  const mine = quests.filter((q) => q.category === COMMITMENT_CATEGORY);
  const open = mine.filter((q) => q.status === "active" && q.deadline && !Number.isNaN(Date.parse(q.deadline)));
  const row = (q: CommitmentQuest) => ({ id: q.id, what: q.title.replace(/^Commitment:\s*/, ""), hours_left: Math.round((Date.parse(q.deadline as string) - now) / HOUR), owed: (q.description ?? "").match(/^Promised to ([^.]+)/)?.[1] ?? null });
  const rows = open.map(row).sort((a, b) => a.hours_left - b.hours_left);
  const since = now - 30 * 24 * HOUR;
  const recent = mine.filter((q) => q.updated_at && Date.parse(q.updated_at) >= since);
  const kept = recent.filter((q) => q.status === "completed").length;
  const broken = recent.filter((q) => q.status === "failed").length;
  return {
    overdue: rows.filter((r) => r.hours_left < 0),
    due_soon: rows.filter((r) => r.hours_left >= 0 && r.hours_left <= 48),
    later: rows.filter((r) => r.hours_left > 48),
    kept_30d: kept, broken_30d: broken,
    keep_rate_30d: kept + broken > 0 ? Math.round((kept / (kept + broken)) * 100) : null,
  };
}
