import { describe, expect, it } from "vitest";
import { DAILY_LIMIT, fingerprint, verdict } from "../../../supabase/functions/_shared/quietRules";

const noon = new Date("2026-12-28T17:00:00Z"); // noon in New York
const night = new Date("2026-12-28T08:00:00Z"); // 3 AM
const sent = (title: string) => ({ type: "telegram_sent", title, sent_at: "2026-12-28T15:00:00Z" });

describe("interruption filter", () => {
  it("drops a repeat even when the counts changed", () => {
    expect(verdict("5 quests stalled", [sent(fingerprint("3 quests stalled"))], noon)).toBe("drop");
  });
  it("holds during quiet hours and past the daily limit", () => {
    expect(verdict("hello", [], night)).toBe("hold");
    const full = Array.from({ length: DAILY_LIMIT }, (_, i) => sent(`m${i}`));
    expect(verdict("hello", full, noon)).toBe("hold");
    expect(verdict("hello", [], noon)).toBe("send");
  });
  it("lets an urgent message through at night", () => {
    expect(verdict("Meeting in 30 minutes", [], night, true)).toBe("send");
  });
});
