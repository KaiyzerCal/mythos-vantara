import { describe, expect, it } from "vitest";
import { ascension, mavisLevel, xpForLevel } from "../../../supabase/functions/_shared/ascension";
import { freeHours } from "../../../supabase/functions/_shared/daySlots";

describe("MAVIS ascension", () => {
  it("levels on a square curve", () => {
    expect(mavisLevel(xpForLevel(49))).toBe(49);
    expect(mavisLevel(xpForLevel(49) - 1)).toBe(48);
  });
  it("unlocks only when both MAVIS and the operator are high enough", () => {
    const counts = { interactions: 2478, memories: 2570, actions: 47, quests: 427 };
    expect(ascension(counts, 55).unlocked).toEqual(["gate_sense", "day_forge", "inbox_scout"]);
    expect(ascension(counts, 20).unlocked).toEqual(["gate_sense"]);
  });
});

describe("free hours", () => {
  it("skips busy time and spaces the blocks", () => {
    expect(freeHours([[7 * 60, 9 * 60 + 30], [600, 1200]], 2)).toEqual([20]);
    expect(freeHours([], 2)).toEqual([7, 10]);
  });
});
