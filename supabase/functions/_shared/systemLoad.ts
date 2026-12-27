import type { SysEvent, SysQuest, SysSleep } from "./system.ts";

/** Everything the ritual and review read. `sb` is either the server or the browser client. */
export async function loadSystem(sb: any, userId: string, now: Date): Promise<{ quests: SysQuest[]; events: SysEvent[]; sleep: SysSleep[] }> {
  const since = new Date(now.getTime() - 14 * 86_400_000).toISOString();
  const columns = "title,status,type,category,deadline,updated_at";
  const [live, closed, events, sleep] = await Promise.all([
    sb.from("quests").select(columns).eq("user_id", userId).eq("status", "active").limit(500),
    sb.from("quests").select(columns).eq("user_id", userId).eq("status", "completed").gte("updated_at", since).limit(500),
    sb.from("activity_log").select("event_type,xp_amount,description,created_at").eq("user_id", userId).gte("created_at", since)
      .order("created_at", { ascending: false }).limit(1000),
    sb.from("health_metrics").select("date,sleep_duration_minutes").eq("user_id", userId).gte("date", since.slice(0, 10)).limit(50),
  ]);
  const error = live.error ?? closed.error ?? events.error ?? sleep.error;
  if (error) throw new Error(error.message);
  return { quests: [...(live.data ?? []), ...(closed.data ?? [])], events: events.data ?? [], sleep: sleep.data ?? [] };
}
