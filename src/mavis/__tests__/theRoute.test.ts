import { describe, expect, it } from "vitest";
import { dayShape, goalDaily, lighten } from "../../../supabase/functions/_shared/systemQuests";
import { trustRecord } from "../../../supabase/functions/_shared/autonomyTiers";

describe("the morning set adapts", () => {
  it("is light after a short night and smaller on a full day", () => {
    expect(dayShape(5, 0)).toMatchObject({ count: 1, easy: true });
    expect(dayShape(8, 6).count).toBe(2);
    expect(dayShape(null, 0)).toMatchObject({ count: 3, reason: "" });
    expect(lighten(goalDaily("Grow the business")).difficulty).toBe("Easy");
  });
});

describe("earned autonomy", () => {
  const rows = (type: string, n: number) => Array.from({ length: n }, (_, i) => ({ action_type: type, status: "executed", created_at: `2026-12-${10 + i}` }));
  it("offers only for things that do not reach other people", () => {
    const record = trustRecord([...rows("create_google_task", 5), ...rows("draft_email", 9)]);
    expect(record.find((r) => r.type === "create_google_task")?.offer).toBe(true);
    expect(record.find((r) => r.type === "draft_email")?.offer).toBe(false);
  });
  it("starts over after a rejection", () => {
    const [r] = trustRecord([...rows("create_google_task", 5), { action_type: "create_google_task", status: "rejected", created_at: "2026-12-30" }]);
    expect(r).toMatchObject({ streak: 0, offer: false });
  });
});
