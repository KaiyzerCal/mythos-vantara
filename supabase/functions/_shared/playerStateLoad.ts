import { computeStates } from "./playerState.ts";

/** The operator's local calendar day (YYYY-MM-DD) in their profile timezone. */
export function localDay(timeZone: string | null | undefined, now = new Date()): string {
  try { return new Intl.DateTimeFormat("en-CA", { timeZone: timeZone || "UTC", year: "numeric", month: "2-digit", day: "2-digit" }).format(now); }
  catch { return now.toISOString().slice(0, 10); }
}

/** Current states and the XP multiplier they give. Two light queries; read-only. */
// deno-lint-ignore no-explicit-any
export async function loadPlayerState(sb: any, userId: string, now = new Date()) {
  const { data: profile } = await sb.from("profiles").select("timezone").eq("id", userId).maybeSingle();
  const tz = profile?.timezone as string | null | undefined;
  const since = new Date(now.getTime() - 12 * 86_400_000).toISOString();
  const [{ data: done }, { count: overdue }] = await Promise.all([
    sb.from("quests").select("updated_at").eq("user_id", userId).eq("status", "completed").gte("updated_at", since).order("updated_at", { ascending: false }).limit(300),
    sb.from("quests").select("*", { count: "exact", head: true }).eq("user_id", userId).eq("status", "active").lt("deadline", now.toISOString()),
  ]);
  const completionDays = [...new Set(((done ?? []) as Array<{ updated_at: string }>).map((q) => localDay(tz, new Date(q.updated_at))))];
  return computeStates({ completionDays, overdueActive: overdue ?? 0, today: localDay(tz, now) });
}
