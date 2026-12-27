import { describe, expect, it } from "vitest";
import { seasonFor, seasonLine } from "../../../supabase/functions/_shared/season";

describe("seasons", () => {
  it("runs on New York months, not UTC months", () => {
    const lateDec31 = seasonFor(new Date("2027-01-01T02:00:00Z"));
    expect(lateDec31.key).toBe("2026-12");
    expect(lateDec31.endsAt).toBe("2027-01-01T05:00:00.000Z");
    expect(lateDec31.daysLeft).toBe(1);
  });

  it("says when the boss can be summoned", () => {
    expect(seasonLine(new Date("2026-12-27T12:00:00Z"), 99)).toContain("99/100");
    expect(seasonLine(new Date("2026-12-27T12:00:00Z"), 100)).toContain("can be summoned");
  });
});
