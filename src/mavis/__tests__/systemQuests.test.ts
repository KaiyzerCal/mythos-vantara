import { describe, it, expect } from "vitest";
import { readSystemSettings, isQuietHour, localHour, asSystemDaily, penaltyQuest, resetQuest, missedDayStreak } from "../../../supabase/functions/_shared/systemQuests";
import { proposeQuest } from "../../../supabase/functions/_shared/neglectQuests";

const NOW = new Date("2026-12-15T13:00:00Z");

describe("system quest rules", () => {
  it("defaults both switches on and honours explicit opt-outs", () => {
    expect(readSystemSettings(null)).toEqual({ daily: true, penalties: true, acting_per_day: 5 });
    expect(readSystemSettings({ system: { penalties: false } })).toEqual({ daily: true, penalties: false, acting_per_day: 5 });
    expect(readSystemSettings({ system: { daily: false, penalties: "no" } })).toEqual({ daily: false, penalties: true, acting_per_day: 5 });
  });
  it("treats 22:00-05:00 local as quiet hours", () => {
    expect(localHour("America/Chicago", NOW)).toBe(7);
    expect(isQuietHour("America/Chicago", NOW)).toBe(false);
    expect(isQuietHour("America/Chicago", new Date("2026-12-15T05:00:00Z"))).toBe(true); // 23:00 local
    expect(isQuietHour("Not/AZone", new Date("2026-12-15T03:00:00Z"))).toBe(true);        // falls back to UTC
  });
  it("shapes a neglect draft as a System daily with a deadline and no internal id", () => {
    const q = asSystemDaily(proposeQuest({ id: "s", name: "Haki", group: "Combat", tier: 4, proficiency: 80, days_idle: 22, kind: "general", description: "x. Real-world training: a daily discipline.", pathway: null }), NOW);
    expect(q.category).toBe("System Daily");
    expect(q.quest_type).toBe("daily");
    expect(q.description.startsWith("[System] ")).toBe(true);
    expect((q as Record<string, unknown>).skill_id).toBeUndefined();
    expect(new Date(q.deadline).getTime() - NOW.getTime()).toBe(22 * 3_600_000);
  });
  it("makes the penalty a small reset quest that removes no XP", () => {
    const p = penaltyQuest(["A", "B", "C", "D"], NOW);
    expect(p.is_consequence).toBe(true);
    expect(p.xp_reward).toBe(20);
    expect(p.difficulty).toBe("Easy");
    expect(p.description).toContain("A, B, C");
    expect(p.description).not.toContain("D");
    expect(resetQuest(NOW).title).toMatch(/Reset/);
  });
  it("counts consecutive missed days back from yesterday", () => {
    expect(missedDayStreak([], NOW)).toBe(0);
    expect(missedDayStreak(["2026-12-14T10:00:00Z"], NOW)).toBe(1);
    expect(missedDayStreak(["2026-12-14T10:00:00Z", "2026-12-13T09:00:00Z", "2026-12-12T09:00:00Z"], NOW)).toBe(3);
    expect(missedDayStreak(["2026-12-14T10:00:00Z", "2026-12-12T09:00:00Z"], NOW)).toBe(1); // a gap breaks the streak
  });
});

describe("acting quests per day", () => {
  it("defaults to 5, clamps to 0..33, and ignores junk", () => {
    expect(readSystemSettings(null).acting_per_day).toBe(5);
    expect(readSystemSettings({ system: { acting_per_day: 0 } }).acting_per_day).toBe(0);
    expect(readSystemSettings({ system: { acting_per_day: 99 } }).acting_per_day).toBe(33);
    expect(readSystemSettings({ system: { acting_per_day: -4 } }).acting_per_day).toBe(0);
    expect(readSystemSettings({ system: { acting_per_day: "lots" } }).acting_per_day).toBe(5);
  });
});
