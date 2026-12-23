import { describe, it, expect } from "vitest";
import { realTrainedDay, describeLastAdvanced, parseAdvance } from "../../../supabase/functions/_shared/progressTimes";

describe("progress dates", () => {
  it("treats the baseline day as unknown, not as a training date", () => {
    expect(realTrainedDay("2026-11-23T07:00:00+00:00")).toBeNull();
    expect(realTrainedDay(null)).toBeNull();
    expect(realTrainedDay("2026-12-21T05:56:00+00:00")).toBe("2026-12-21");
  });
  it("reports the latest real date in a group", () => {
    expect(describeLastAdvanced(["2026-12-01T00:00:00Z", "2026-12-20T10:00:00Z", "2026-11-23T00:00:00Z"], true)).toBe("2026-12-20");
  });
  it("says why there is no date", () => {
    expect(describeLastAdvanced(["2026-11-23T00:00:00Z"], true)).toContain("date unknown");
    expect(describeLastAdvanced(["2026-11-23T00:00:00Z"], false)).toBe("never trained");
    expect(describeLastAdvanced([], false)).toBe("never trained");
  });
  it("parses activity-log advances and ignores other lines", () => {
    expect(parseAdvance("Lawyer proficiency: 48% -> 96% (includes its abilities)")).toEqual({ skill: "Lawyer", from: 48, to: 96 });
    expect(parseAdvance("Quest completed: x")).toBeNull();
    expect(parseAdvance(undefined)).toBeNull();
  });
});
