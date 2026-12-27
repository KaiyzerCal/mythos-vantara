// Earned titles that pay a real XP bonus on quest completion. Computed from records, never typed in.
export interface TitleCounts { gatesAndBosses: number; quests: number; activeDays: number /* of the last 7 */ }

export const EARNED_TITLES = [
  { name: "Gatebreaker", pct: 3, need: "clear 5 gates or bosses", has: (c: TitleCounts) => c.gatesAndBosses >= 5 },
  { name: "Relentless", pct: 5, need: "clear a quest on each of the last 7 days", has: (c: TitleCounts) => c.activeDays >= 7 },
  { name: "Centurion", pct: 2, need: "clear 300 quests", has: (c: TitleCounts) => c.quests >= 300 },
  { name: "Shadow Commander", pct: 5, need: "clear 25 gates or bosses", has: (c: TitleCounts) => c.gatesAndBosses >= 25 },
] as const;

export const titleBonus = (c: TitleCounts) => {
  const earned = EARNED_TITLES.filter((t) => t.has(c));
  return { earned, pct: earned.reduce((n, t) => n + t.pct, 0) };
};

/** `sb` is either the server or the browser client. */
export async function loadTitles(sb: any, userId: string, now = new Date()) {
  const done = () => sb.from("quests").select("id", { count: "exact", head: true }).eq("user_id", userId).eq("status", "completed");
  const [gates, quests, recent] = await Promise.all([
    done().in("category", ["Boss", "Gate"]),
    done(),
    sb.from("activity_log").select("created_at").eq("user_id", userId).eq("event_type", "quest_completed")
      .gte("created_at", new Date(now.getTime() - 7 * 86_400_000).toISOString()).limit(1000),
  ]);
  const error = gates.error ?? quests.error ?? recent.error;
  if (error) throw new Error(error.message);
  const day = (d: string) => new Date(d).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  const activeDays = new Set((recent.data ?? []).map((r: { created_at: string }) => day(r.created_at))).size;
  return titleBonus({ gatesAndBosses: gates.count ?? 0, quests: quests.count ?? 0, activeDays });
}
