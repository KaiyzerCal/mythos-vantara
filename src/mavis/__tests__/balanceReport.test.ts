import { describe, it, expect } from "vitest";
import { median, byDifficulty, xpSummary, skillMovement, systemDailies, evidenceShare, metricTrend, buildBalanceReport, type QRow } from "../../../supabase/functions/_shared/balanceReport";

const NOW = Date.parse("2026-12-18T12:00:00Z");
const ago = (d: number) => new Date(NOW - d * 86_400_000).toISOString();
const q = (o: Partial<QRow>): QRow => ({ status: "completed", difficulty: "Normal", category: null, created_at: ago(5), updated_at: ago(4), ...o });

describe("balance report rules", () => {
  it("takes the median of hours, including even counts", () => {
    expect(median([])).toBeNull();
    expect(median([5, 1, 3])).toBe(3);
    expect(median([2, 4])).toBe(3);
  });
  it("computes completion rate per difficulty, counting old open quests as not done and hiding tiny samples", () => {
    const qs = [q({ difficulty: "Hard", status: "completed" }), q({ difficulty: "Hard", status: "failed" }), q({ difficulty: "Hard", status: "active", created_at: ago(30), updated_at: ago(30) }),
      q({ difficulty: "Hard", status: "active", created_at: ago(2), updated_at: ago(2) }), // fresh open: not counted yet
      q({ difficulty: "Easy", status: "completed" })];
    const rows = byDifficulty(qs, NOW);
    const hard = rows.find((r) => r.difficulty === "Hard")!;
    expect(hard.completion_rate).toBe(33); // 1 of (1 + 1 failed + 1 stale open)
    expect(rows.find((r) => r.difficulty === "Easy")!.completion_rate).toBeNull(); // fewer than 3
  });
  it("sums XP and active days over the right windows", () => {
    const ev = [{ event_type: "quest_completed", xp_amount: 100, created_at: ago(1) }, { event_type: "quest_completed", xp_amount: 50, created_at: ago(1) },
      { event_type: "quest_completed", xp_amount: 70, created_at: ago(20) }, { event_type: "skill_up", xp_amount: 999, created_at: ago(1) }];
    const x = xpSummary(ev, NOW);
    expect(x).toMatchObject({ xp_7d: 150, xp_30d: 220, active_days_30d: 2, xp_per_active_day: 110 });
  });
  it("measures how many general skills moved in the last 21 days, the same window as the neglected-skills rule", () => {
    const s = skillMovement([{ category: "Combat", unlocked: true, parent_skill_id: null, last_trained_at: ago(3) }, { category: "Combat", unlocked: true, parent_skill_id: null, last_trained_at: ago(60) }, { category: "Beyonder", unlocked: true, parent_skill_id: null, last_trained_at: ago(1) }], NOW);
    expect(s).toEqual({ general_skills: 2, trained_recently: 1, window_days: 21, share_trained: 50 });
    // 25 days ago counts as moved in a 30-day window but not in the 21-day one
    expect(skillMovement([{ category: "Combat", unlocked: true, parent_skill_id: null, last_trained_at: ago(25) }], NOW).trained_recently).toBe(0);
  });
  it("reports System dailies and evidence use", () => {
    const qs = [q({ category: "System Daily", status: "completed" }), q({ category: "System Daily", status: "failed" }), q({ category: "Penalty", status: "active" }),
      q({ decisions_log: [{ date: "x", note: "Evidence — verified: journal" }] }), q({})];
    expect(systemDailies(qs, NOW)).toMatchObject({ issued: 2, completed: 1, failed: 1, penalties: 1, completion_rate: 50 });
    expect(evidenceShare(qs, NOW)).toMatchObject({ with_evidence: 1 });
  });
  it("tracks an outcome metric's change and flags it stale after 30 days", () => {
    const m = metricTrend({ name: "Workouts per week", unit: "/wk", target: 4, history: [{ date: "2026-10-01", value: 1 }, { date: "2026-11-01", value: 3 }] }, NOW);
    expect(m).toMatchObject({ latest: 3, change: 2, stale: true, target: 4 });
    expect(metricTrend({ name: "x", history: [{ date: "2026-12-10", value: 1 }] }, NOW).stale).toBe(false);
  });
  it("flags what needs attention: hard quests nobody finishes, a long stale list, no outcome metrics", () => {
    const qs = [...Array.from({ length: 6 }, () => q({ difficulty: "Extreme", status: "failed" })), ...Array.from({ length: 31 }, () => q({ status: "active", created_at: ago(40), updated_at: ago(40) }))];
    const r = buildBalanceReport({ quests: qs, events: [], skills: [], metrics: [], now: NOW });
    expect(r.flags.some((f) => f.startsWith("Extreme quests: only 0%"))).toBe(true);
    expect(r.flags.some((f) => f.includes("31 quests have been open"))).toBe(true);
    expect(r.flags.some((f) => f.includes("No outcome metrics"))).toBe(true);
  });
  it("says the level is moving but an outcome is not, when XP is flowing and a metric is stale", () => {
    const r = buildBalanceReport({ quests: [], events: [{ event_type: "quest_completed", xp_amount: 100, created_at: ago(1) }], skills: [], metrics: [{ name: "Income", history: [{ date: "2026-09-01", value: 1000 }] }], now: NOW });
    expect(r.flags.some((f) => f.includes("level is moving but Income has not been updated"))).toBe(true);
  });
});
