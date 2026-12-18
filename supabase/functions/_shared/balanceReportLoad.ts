import { buildBalanceReport, type QRow, type EventRow, type SRow } from "./balanceReport.ts";
import { METRICS_NOTE_TITLE, readMetrics } from "./outcomeMetrics.ts";

// deno-lint-ignore no-explicit-any
async function pageAll<T>(sb: any, table: string, cols: string, userId: string, extra?: (q: any) => any): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += 1000) {
    let q = sb.from(table).select(cols).eq("user_id", userId);
    if (extra) q = extra(q);
    const { data, error } = await q.order("id").range(from, from + 999);
    if (error) throw new Error(`${table}: ${error.message}`);
    rows.push(...((data ?? []) as T[]));
    if (!data || data.length < 1000) break;
  }
  return rows;
}

/** Reads quests, XP events, skills and your outcome metrics (no embedding columns) and builds the report. Read-only. */
// deno-lint-ignore no-explicit-any
export async function loadBalance(sb: any, userId: string) {
  const since = new Date(Date.now() - 35 * 86_400_000).toISOString();
  const [quests, events, skills, { data: note }] = await Promise.all([
    pageAll<QRow>(sb, "quests", "id, status, difficulty, category, created_at, updated_at, deadline, decisions_log", userId),
    pageAll<EventRow>(sb, "activity_log", "id, event_type, xp_amount, created_at", userId, (q) => q.eq("event_type", "quest_completed").gte("created_at", since)),
    pageAll<SRow>(sb, "skills", "id, category, unlocked, parent_skill_id, last_trained_at", userId),
    sb.from("mavis_notes").select("content").eq("user_id", userId).eq("title", METRICS_NOTE_TITLE).maybeSingle(),
  ]);
  return buildBalanceReport({ quests, events, skills, metrics: readMetrics(note?.content) });
}
