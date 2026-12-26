import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import { computeStates, currentStreak } from "../../../supabase/functions/_shared/playerState";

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
  it("pays Comeback on the first completion back, not on the one after it", () => {
    // What the payout sees before the quest is marked done, and what it would see once today counts.
    expect(computeStates({ completionDays: days(5, 6), overdueActive: 0, today }).xp_multiplier).toBe(1.1);
    expect(computeStates({ completionDays: days(0, 5, 6), overdueActive: 0, today }).xp_multiplier).toBe(1);
    // So completing a quest must read the states before it writes the completed status.
    const src = readFileSync("supabase/functions/mavis-actions/index.ts", "utf8");
    const body = src.slice(src.indexOf('case "complete_quest": {'), src.indexOf('case "delete_quest": {'));
    expect(body.indexOf("loadPlayerState(")).toBeGreaterThan(-1);
    expect(body.indexOf("loadPlayerState(")).toBeLessThan(body.indexOf('update({ status: "completed"'));
  });
  it("applies a mild Overextended debuff only at eight overdue quests and clamps the total", () => {
    expect(computeStates({ completionDays: days(0), overdueActive: 7, today }).states).toEqual([]);
    const r = computeStates({ completionDays: days(0, 1, 2, 3, 4), overdueActive: 9, today });
    expect(r.states.map((s) => s.name)).toEqual(["Momentum", "Overextended"]);
    expect(r.xp_multiplier).toBeCloseTo(0.9975, 2); // 1.05 x 0.95
  });
});
