import { describe, expect, it } from "vitest";
import { buildRitual, buildWeek, debriefText, DEBRIEF_HEADER, isSunday, nyDayBounds, ritualText, weekText } from "../../../supabase/functions/_shared/system";

const now = new Date("2026-12-27T11:00:00Z"); // Sunday, 6 AM in New York
const q = (title: string, extra: Record<string, string> = {}) => ({ title, status: "active", type: "side", category: "side", deadline: null as string | null, updated_at: "2026-12-26T12:00:00Z", ...extra });
const done = (at: string, xp: number) => ({ event_type: "quest_completed", xp_amount: xp, created_at: at });

describe("the System", () => {
  it("lists due quests first, keeps gates apart and notices what is past due", () => {
    const r = buildRitual({
      now,
      quests: [q("later"), q("late", { deadline: "2026-12-25" }), q("main", { type: "main" }), q("Gate run", { category: "Gate", deadline: "2026-12-28T10:00:00Z" })],
      events: [], sleep: [{ date: "2026-12-27", sleep_duration_minutes: 450 }], calendar: [{ title: "Studio", start: "2026-12-27T15:00:00Z" }],
    });
    expect(r.quests.map((x) => x.title)).toEqual(["late", "main", "later"]);
    expect(r.gate?.title).toBe("Gate run");
    expect(r.sleepHours).toBe(7.5);
    expect(r.observation).toContain("past due");
    expect(ritualText(r)).toContain("10:00 AM Studio");
  });

  it("compares this week with the one before and names the next arc", () => {
    const w = buildWeek({
      now, quests: [q("Build", { type: "main" })], sleep: [],
      events: [done("2026-12-26T12:00:00Z", 100), done("2026-12-24T12:00:00Z", 50), done("2026-12-16T12:00:00Z", 30)],
    });
    expect([w.cleared, w.clearedBefore, w.xp, w.xpBefore]).toEqual([2, 1, 150, 30]);
    expect(w.arc.goal).toContain("Build");
    expect(weekText(w)).toContain("Sleep average: not logged");
    expect(isSunday(now)).toBe(true);
    expect(nyDayBounds(now)).toEqual(["2026-12-27T05:00:00.000Z", "2026-12-28T05:00:00.000Z"]);
  });

  it("asks about what is still open in the debrief", () => {
    const text = debriefText([q("Ship it")], 2);
    expect(text.startsWith(DEBRIEF_HEADER)).toBe(true);
    expect(text).toContain("2 quests already cleared");
    expect(text).toContain("• Ship it");
  });
});
