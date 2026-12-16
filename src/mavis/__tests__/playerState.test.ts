import { describe, it, expect } from "vitest";
import { computeStats, computeStates, currentStreak, skillPoints } from "../../../supabase/functions/_shared/playerState";

describe("stats", () => {
  it("values a tier at 100 points plus the percentage", () => {
    expect(skillPoints({ category: "Combat", tier: 1, proficiency: 40 })).toBe(40);
    expect(skillPoints({ category: "Combat", tier: 5, proficiency: 40 })).toBe(440);
  });
  it("counts nothing for locked skills, and only the percentage for a Beyonder sequence", () => {
    expect(skillPoints({ category: "Combat", tier: 6, proficiency: 50, unlocked: false })).toBe(0);
    expect(skillPoints({ category: "Beyonder", tier: 9, proficiency: 30, unlocked: true })).toBe(30);
    expect(skillPoints({ category: "Beyonder", tier: 9, proficiency: 0, unlocked: true })).toBe(0);
  });
  it("takes the square root of the grouped total and ignores unknown categories", () => {
    const s = computeStats([{ category: "Combat", tier: 3, proficiency: 0 }, { category: "Physical", tier: 1, proficiency: 100 }, { category: "Cooking", tier: 9, proficiency: 0 }]);
    expect(s.STR).toBe(Math.floor(Math.sqrt(300)));
    expect(s.INT).toBe(0);
  });
});

describe("states", () => {
  const today = "2026-12-15";
  const days = (...n: number[]) => n.map((k) => new Date(Date.parse(today) - k * 86_400_000).toISOString().slice(0, 10));
  it("counts the streak through yesterday when today is still open", () => {
    expect(currentStreak(days(1, 2, 3), today)).toBe(3);
    expect(currentStreak(days(0, 1, 2, 4), today)).toBe(3);
    expect(currentStreak([], today)).toBe(0);
  });
  it("gives Momentum at five days", () => {
    const r = computeStates({ completionDays: days(0, 1, 2, 3, 4), overdueActive: 0, today });
    expect(r.states.map((s) => s.name)).toEqual(["Momentum"]);
    expect(r.xp_multiplier).toBe(1.05);
  });
  it("gives Comeback after three quiet days, with no penalty", () => {
    const r = computeStates({ completionDays: days(5, 6), overdueActive: 0, today });
    expect(r.states.map((s) => s.name)).toEqual(["Comeback"]);
    expect(r.xp_multiplier).toBe(1.1);
  });
  it("applies a mild Overextended debuff only at eight overdue quests and clamps the total", () => {
    expect(computeStates({ completionDays: days(0), overdueActive: 7, today }).states).toEqual([]);
    const r = computeStates({ completionDays: days(0, 1, 2, 3, 4), overdueActive: 9, today });
    expect(r.states.map((s) => s.name)).toEqual(["Momentum", "Overextended"]);
    expect(r.xp_multiplier).toBeCloseTo(0.9975, 2); // 1.05 x 0.95
  });
});
