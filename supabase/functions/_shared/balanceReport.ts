// Balance and outcomes report: what the game is actually paying, whether the numbers feel fair, and whether real life is moving.
// Pure functions over plain rows so every rule is tested; the loader and the weekly function only read and write.
// Outcome metrics are yours: a metric is a real-world number (income, weekly workouts, case milestones) you set, so the
// report can say "your level is climbing but this outcome has not moved" instead of rewarding activity for its own sake.

export interface QRow { status: string; difficulty: string | null; category: string | null; created_at: string; updated_at: string; deadline?: string | null; decisions_log?: unknown }
export interface EventRow { event_type: string; xp_amount: number | null; created_at: string }
export interface SRow { category: string | null; unlocked: boolean | null; parent_skill_id: string | null; last_trained_at: string | null }
export interface Metric { name: string; unit?: string; target?: number | null; history: Array<{ date: string; value: number }> }

const DAY = 86_400_000;
const DIFFS = ["Easy", "Normal", "Hard", "Extreme", "Impossible"];
export const STALE_OPEN_DAYS = 14;
/** Same window as the neglected-skills rule, so the two never disagree about whether a skill has moved. */
export const SKILL_MOVEMENT_DAYS = 21;

export function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}

export interface DifficultyRow { difficulty: string; completed: number; failed: number; stale_open: number; completion_rate: number | null; median_hours_to_complete: number | null }

export function byDifficulty(quests: QRow[], now = Date.now(), windowDays = 60): DifficultyRow[] {
  const since = now - windowDays * DAY;
  const cohort = quests.filter((q) => Date.parse(q.created_at) >= since);
  return DIFFS.map((d) => {
    const qs = cohort.filter((q) => (q.difficulty ?? "Normal") === d);
    const completed = qs.filter((q) => q.status === "completed");
    const failed = qs.filter((q) => q.status === "failed").length;
    const staleOpen = qs.filter((q) => q.status === "active" && now - Date.parse(q.created_at) > STALE_OPEN_DAYS * DAY).length;
    const denom = completed.length + failed + staleOpen;
    return {
      difficulty: d, completed: completed.length, failed, stale_open: staleOpen,
      completion_rate: denom >= 3 ? Math.round((completed.length / denom) * 100) : null,
      median_hours_to_complete: median(completed.map((q) => Math.max(0, Math.round((Date.parse(q.updated_at) - Date.parse(q.created_at)) / 3_600_000)))),
    };
  }).filter((r) => r.completed + r.failed + r.stale_open > 0);
}

export function xpSummary(events: EventRow[], now = Date.now()) {
  const done = events.filter((e) => e.event_type === "quest_completed");
  const within = (days: number) => done.filter((e) => now - Date.parse(e.created_at) <= days * DAY);
  const sum = (es: EventRow[]) => es.reduce((n, e) => n + Number(e.xp_amount ?? 0), 0);
  const d7 = within(7), d30 = within(30);
  const days30 = new Set(d30.map((e) => e.created_at.slice(0, 10)));
  const days14 = new Set(within(14).map((e) => e.created_at.slice(0, 10)));
  return { xp_7d: sum(d7), xp_30d: sum(d30), quests_7d: d7.length, quests_30d: d30.length, active_days_30d: days30.size, active_days_14d: days14.size, xp_per_active_day: days30.size ? Math.round(sum(d30) / days30.size) : 0 };
}

export function skillMovement(skills: SRow[], now = Date.now()) {
  const general = skills.filter((s) => s.category !== "Beyonder" && !s.parent_skill_id && s.unlocked !== false);
  const moved = general.filter((s) => s.last_trained_at && now - Date.parse(s.last_trained_at) <= SKILL_MOVEMENT_DAYS * DAY).length;
  return { general_skills: general.length, trained_recently: moved, window_days: SKILL_MOVEMENT_DAYS, share_trained: general.length ? Math.round((moved / general.length) * 100) : 0 };
}

export function systemDailies(quests: QRow[], now = Date.now()) {
  const since = now - 30 * DAY;
  const qs = quests.filter((q) => q.category === "System Daily" && Date.parse(q.created_at) >= since);
  const completed = qs.filter((q) => q.status === "completed").length;
  const failed = qs.filter((q) => q.status === "failed").length;
  const penalties = quests.filter((q) => q.category === "Penalty" && Date.parse(q.created_at) >= since).length;
  return { issued: qs.length, completed, failed, penalties, completion_rate: completed + failed > 0 ? Math.round((completed / (completed + failed)) * 100) : null };
}

export function evidenceShare(quests: QRow[], now = Date.now()) {
  const done = quests.filter((q) => q.status === "completed" && now - Date.parse(q.updated_at) <= 30 * DAY);
  const withEvidence = done.filter((q) => Array.isArray(q.decisions_log) && (q.decisions_log as Array<{ note?: string }>).some((e) => String(e?.note ?? "").startsWith("Evidence")));
  return { completed_30d: done.length, with_evidence: withEvidence.length, share: done.length ? Math.round((withEvidence.length / done.length) * 100) : 0 };
}

export function metricTrend(m: Metric, now = Date.now()) {
  const h = [...m.history].sort((a, b) => a.date.localeCompare(b.date));
  const latest = h[h.length - 1];
  const first = h[0];
  const ageDays = latest ? Math.floor((now - Date.parse(latest.date)) / DAY) : null;
  return {
    name: m.name, unit: m.unit ?? "", target: m.target ?? null,
    latest: latest?.value ?? null, as_of: latest?.date ?? null, days_since_update: ageDays,
    change: latest && first && h.length > 1 ? Math.round((latest.value - first.value) * 100) / 100 : null,
    stale: ageDays === null || ageDays > 30,
  };
}

export function buildFlags(r: { difficulty: DifficultyRow[]; xp: ReturnType<typeof xpSummary>; skills: ReturnType<typeof skillMovement>; open_quests: number; stale_open: number; metrics: ReturnType<typeof metricTrend>[] }): string[] {
  const f: string[] = [];
  for (const d of r.difficulty) {
    const n = d.completed + d.failed + d.stale_open;
    if (d.completion_rate !== null && n >= 5 && d.completion_rate < 35) f.push(`${d.difficulty} quests: only ${d.completion_rate}% get completed (${n} in 60 days). They may be too hard or too big; split them or lower the difficulty.`);
    if (d.completion_rate !== null && n >= 10 && d.completion_rate > 95) f.push(`${d.difficulty} quests: ${d.completion_rate}% are completed. They may be too easy; raise the difficulty or XP ceiling.`);
  }
  if (r.stale_open >= 30) f.push(`${r.stale_open} quests have been open over ${STALE_OPEN_DAYS} days. A long list hides what matters; fail or archive the ones you will not do.`);
  if (r.xp.active_days_14d < 5) f.push(`Only ${r.xp.active_days_14d} active days in the last 14. Fewer, smaller daily quests may fit better than a long list.`);
  if (r.skills.general_skills > 0 && r.skills.share_trained < 50) f.push(`Only ${r.skills.share_trained}% of your general skills moved in ${r.skills.window_days} days.`);
  const stale = r.metrics.filter((m) => m.stale);
  if (r.metrics.length === 0) f.push("No outcome metrics are set. Without them, level only measures activity. Pick two or three real numbers (income, workouts per week, case milestones).");
  else if (stale.length > 0 && r.xp.xp_30d > 0) f.push(`Your level is moving but ${stale.map((m) => m.name).join(", ")} ${stale.length > 1 ? "have" : "has"} not been updated in 30 days, so I cannot tell whether life is moving with it.`);
  return f;
}

export function buildBalanceReport(i: { quests: QRow[]; events: EventRow[]; skills: SRow[]; metrics: Metric[]; now?: number }) {
  const now = i.now ?? Date.now();
  const difficulty = byDifficulty(i.quests, now);
  const xp = xpSummary(i.events, now);
  const skills = skillMovement(i.skills, now);
  const open = i.quests.filter((q) => q.status === "active");
  const stale_open = open.filter((q) => now - Date.parse(q.created_at) > STALE_OPEN_DAYS * DAY).length;
  const metrics = i.metrics.map((m) => metricTrend(m, now));
  return { as_of: new Date(now).toISOString(), xp, difficulty, skills, system_dailies: systemDailies(i.quests, now), evidence: evidenceShare(i.quests, now), open_quests: open.length, stale_open, metrics, flags: buildFlags({ difficulty, xp, skills, open_quests: open.length, stale_open, metrics }) };
}
