import { describe, it, expect } from "vitest";
import { commitmentQuest, summarizeCommitments, endOfLocalDay, COMMITMENT_CATEGORY } from "../../../supabase/functions/_shared/commitments";

describe("commitments", () => {
  it("turns a promise into a quest with a real deadline, a person and a way to close it", () => {
    const r = commitmentQuest({ what: "Send Dana the signed lease", due: "2026-12-19T22:00:00Z", to: "Dana", why: "she is holding the unit", importance: "high" });
    expect("params" in r).toBe(true);
    const p = (r as { params: Record<string, unknown> }).params;
    expect(p).toMatchObject({ title: "Commitment: Send Dana the signed lease", category: COMMITMENT_CATEGORY, difficulty: "Hard", xp_reward: 120, deadline: "2026-12-19T22:00:00.000Z" });
    expect(p.description).toBe("Promised to Dana. Why it matters: she is holding the unit.");
    expect(p.completion_criteria).toEqual(["Do it", "Tell Dana it is done"]);
  });
  it("refuses a promise with no usable date or no content, instead of guessing", () => {
    expect(commitmentQuest({ what: "Call back" })).toEqual({ error: "A commitment needs a due date. Ask when it is promised for." });
    expect(commitmentQuest({ what: "Call back", due: "someday" })).toMatchObject({ error: expect.stringContaining("due date") });
    expect(commitmentQuest({ due: "2026-12-19" })).toMatchObject({ error: expect.stringContaining("what you will do") });
  });
  it("treats a bare date as the end of that day in your timezone", () => {
    expect(endOfLocalDay("2026-12-19", "America/New_York")).toBe("2026-12-20T04:59:00.000Z"); // 23:59 EST = 04:59 UTC next day
    expect(endOfLocalDay("2026-07-19", "America/New_York")).toBe("2026-07-20T03:59:00.000Z"); // daylight time
    expect(endOfLocalDay("2026-12-19", "UTC")).toBe("2026-12-19T23:59:00.000Z");
    expect(endOfLocalDay("not a date")).toBeNull();
    const r = commitmentQuest({ what: "File the motion", due: "2026-12-19" }, "America/New_York") as { params: Record<string, unknown> };
    expect(r.params.deadline).toBe("2026-12-20T04:59:00.000Z");
    expect(r.params.completion_criteria).toEqual(["Do it"]);
    expect(r.params.description).toBe("Promised to myself.");
  });
  it("sorts open commitments into overdue, due soon and later, and reports a keep rate", () => {
    const now = Date.parse("2026-12-18T12:00:00Z");
    const h = (n: number) => new Date(now + n * 3_600_000).toISOString();
    const q = (title: string, status: string, deadline: string | null, extra: object = {}) => ({ title: `Commitment: ${title}`, status, category: "Commitment", deadline, ...extra });
    const s = summarizeCommitments([
      q("late", "active", h(-5), { description: "Promised to Dana." }), q("soon", "active", h(20)), q("later", "active", h(100)),
      q("kept1", "completed", h(-50), { updated_at: h(-40) }), q("kept2", "completed", h(-60), { updated_at: h(-30) }), q("broke", "failed", h(-70), { updated_at: h(-20) }),
      { title: "Not a commitment", status: "active", category: "Daily", deadline: h(-1) },
    ], now);
    expect(s.overdue.map((r) => r.what)).toEqual(["late"]);
    expect(s.overdue[0].owed).toBe("Dana");
    expect(s.due_soon.map((r) => r.what)).toEqual(["soon"]);
    expect(s.later.map((r) => r.what)).toEqual(["later"]);
    expect(s).toMatchObject({ kept_30d: 2, broken_30d: 1, keep_rate_30d: 67 });
  });
});
