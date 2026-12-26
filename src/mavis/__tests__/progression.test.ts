import { describe, expect, it } from "vitest";
import { weightedXp, ascensionRitualQuest, healthXp } from "../../../supabase/functions/_shared/progression";
import { isAscensionRitual } from "../../../supabase/functions/_shared/sefirot";

describe("weightedXp", () => {
  it("pays the stated reward when it is within the difficulty ceiling", () => {
    expect(weightedXp(100, "Normal")).toBe(100);
    expect(weightedXp(200, "Hard")).toBe(200);
  });
  it("holds an inflated reward to the difficulty ceiling, with no per-day cap", () => {
    expect(weightedXp(5000, "Easy")).toBe(60);
    expect(weightedXp(5000, "Normal")).toBe(120);
    expect(weightedXp(5000, "Impossible")).toBe(1000);
  });
  it("scales partial multi-step progress but never below half", () => {
    expect(weightedXp(100, "Normal", 3, 4)).toBe(75);
    expect(weightedXp(100, "Normal", 1, 10)).toBe(50);
  });
  it("treats untracked (0) or complete progress as a full payout", () => {
    expect(weightedXp(100, "Normal", 0, 5)).toBe(100);
    expect(weightedXp(100, "Normal", 5, 5)).toBe(100);
    expect(weightedXp(100, "Normal", 0, 1)).toBe(100);
  });
  it("never goes negative or NaN", () => {
    expect(weightedXp(-5, "Normal")).toBe(0);
    expect(weightedXp(NaN, "Normal")).toBe(0);
  });
});

describe("ascensionRitualQuest", () => {
  it("is recognised as an Ascension Ritual and links the sequence", () => {
    const q = ascensionRitualQuest("seq-1", "Torchbearer");
    expect(isAscensionRitual(q)).toBe(true);
    expect(q.linked_skill_ids).toEqual(["seq-1"]);
    expect(q.completion_criteria.length).toBe(3);
  });
});

import { promoteSkill } from "../../../supabase/functions/_shared/progression";
describe("promoteSkill", () => {
  it("stays put below 100%", () => {
    expect(promoteSkill(90, 8, 4)).toBeNull();
  });
  it("moves up a tier and carries the overflow", () => {
    expect(promoteSkill(96, 8, 4)).toEqual({ tier: 5, proficiency: 4 });
  });
  it("promotes a skill that is already at 100% on its next gain", () => {
    expect(promoteSkill(100, 6, 5)).toEqual({ tier: 6, proficiency: 6 });
  });
  it("lands exactly on 100% as the new tier at 0%", () => {
    expect(promoteSkill(92, 8, 1)).toEqual({ tier: 2, proficiency: 0 });
  });
  it("never skips two tiers in one gain", () => {
    expect(promoteSkill(100, 150, 3)).toEqual({ tier: 4, proficiency: 99 });
    expect(promoteSkill(100, 500, 3)?.tier).toBe(4);
  });
});

import { criteriaFraction } from "../../../supabase/functions/_shared/progression";
describe("per-condition partial credit", () => {
  it("pays in full when nothing is ticked (not tracked) or everything is", () => {
    expect(weightedXp(100, "Normal", 0, 1, [false, false, false], 3)).toBe(100);
    expect(weightedXp(100, "Normal", 0, 1, [true, true, true], 3)).toBe(100);
    expect(weightedXp(100, "Normal", 0, 1, [], 3)).toBe(100);
  });
  it("pays the share ticked, never below half", () => {
    expect(weightedXp(100, "Normal", 0, 1, [true, true, false], 3)).toBe(67);
    expect(weightedXp(100, "Normal", 0, 1, [true, false, false], 3)).toBe(50);
    expect(weightedXp(100, "Normal", 0, 1, [true, false, false, false, false], 5)).toBe(50);
  });
  it("still applies the difficulty ceiling", () => {
    expect(weightedXp(5000, "Normal", 0, 1, [true, false], 2)).toBe(60);
  });
  it("criteriaFraction ignores ticks beyond the number of conditions", () => {
    expect(criteriaFraction([true, true, true, true], 2)).toBeNull();
    expect(criteriaFraction("nope", 3)).toBeNull();
  });
});

describe("ceilings for the top tiers", () => {
  it("pays Elite and legendary quests above the Normal ceiling", () => {
    expect(weightedXp(2500, "Elite")).toBe(750);
    expect(weightedXp(5000, "legendary")).toBe(2500);
  });
});

describe("healthXp", () => {
  it("pays more for a full night", () => {
    expect([healthXp(null), healthXp(360), healthXp(450)]).toEqual([10, 20, 40]);
  });
});
