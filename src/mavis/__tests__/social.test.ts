import { describe, expect, it } from "vitest";
import { fadingAlly } from "../../../supabase/functions/_shared/allies";
import { titleBonus } from "../../../supabase/functions/_shared/titles";

describe("titles", () => {
  it("adds up what has been earned", () => {
    expect(titleBonus({ gatesAndBosses: 13, quests: 427, activeDays: 5 }).pct).toBe(5);
    expect(titleBonus({ gatesAndBosses: 25, quests: 427, activeDays: 7 }).pct).toBe(15);
  });
});

describe("fading ally", () => {
  const now = new Date("2026-12-28T12:00:00Z");
  const at = (d: string, name: string, affinity: number) => ({ name, affinity, updated_at: d });
  it("picks the strongest quiet bond and skips the operator", () => {
    const allies = [at("2026-11-01", "Calvin", 100), at("2026-11-01", "Chris", 90), at("2026-11-01", "Lilian", 50), at("2026-12-27", "Dawn", 95)];
    expect(fadingAlly(allies, now, ["Calvin Johnathon"])?.name).toBe("Chris");
    expect(fadingAlly([at("2026-12-20", "Chris", 90)], now, [])).toBeNull();
  });
});
