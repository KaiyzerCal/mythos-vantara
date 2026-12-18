// The local calendar days (YYYY-MM-DD) on which at least one quest was completed in the last 12 days. Used by the XP states
// and the Today window, so both read the same streak.
export function localDay(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

export function completionDaysOf(quests: Array<{ status: string; updated_at?: string | null }>, now = new Date()): string[] {
  const since = now.getTime() - 12 * 86_400_000;
  return [...new Set(quests.filter((q) => q.status === "completed" && q.updated_at && new Date(q.updated_at).getTime() >= since).map((q) => localDay(new Date(q.updated_at as string))))];
}
