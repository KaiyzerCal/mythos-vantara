import { describe, expect, it } from "vitest";
import { GATE_RANKS, isRankUp, shadowName } from "../../lib/gates";
import { weightedXp } from "../../../supabase/functions/_shared/progression";

describe("gates and shadows", () => {
  it("every gate pays what it says", () => {
    for (const g of GATE_RANKS) expect(weightedXp(g.xp, g.difficulty)).toBe(g.xp);
  });
  it("celebrates only a climb", () => {
    expect([isRankUp("B", "A"), isRankUp("A", "B"), isRankUp(null, "S")]).toEqual([true, false, false]);
  });
  it("names a shadow after what was beaten", () => {
    expect([shadowName("Boss: Onboarding Overload"), shadowName("C-Rank Gate: Deadlift")]).toEqual(["Onboarding Overload", "Deadlift"]);
  });
});
