import { describe, it, expect } from "vitest";
import { readMetrics, renderMetrics, upsertReading } from "../../../supabase/functions/_shared/outcomeMetrics";

describe("outcome metrics note", () => {
  it("adds a new metric, then a later reading, and replaces a same-day reading", () => {
    let m = upsertReading([], { name: "Workouts per week", value: 2, unit: "/wk", target: 4, date: "2026-12-01" });
    m = upsertReading(m, { name: "workouts per week", value: 3, date: "2026-12-08" });
    m = upsertReading(m, { name: "Workouts per week", value: 4, date: "2026-12-08" });
    expect(m).toHaveLength(1);
    expect(m[0].history).toEqual([{ date: "2026-12-01", value: 2 }, { date: "2026-12-08", value: 4 }]);
    expect(m[0]).toMatchObject({ unit: "/wk", target: 4 });
  });
  it("round-trips through the note text and tolerates garbage", () => {
    const m = upsertReading([], { name: "Income", value: 5200, unit: "$", date: "2026-12-01" });
    const text = renderMetrics(m);
    expect(text).toContain("Income: 5200 $ on 2026-12-01");
    expect(readMetrics(text)).toEqual(m);
    expect(readMetrics("nothing here")).toEqual([]);
    expect(readMetrics("```json\n{bad\n```")).toEqual([]);
  });
});
