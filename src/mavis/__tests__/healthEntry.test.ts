import { describe, expect, it } from "vitest";
import { healthEntry } from "../../../supabase/functions/_shared/healthEntry";
import { workoutXp } from "../../../supabase/functions/_shared/progression";

describe("phone health posts", () => {
  const now = new Date("2026-12-27T02:00:00Z");

  it("keeps real readings and dates them in New York time", () => {
    expect(healthEntry({ sleep_hours: "7.5", workout_minutes: 50 }, now)).toEqual({
      date: "2026-12-26", sleep_duration_minutes: 450, raw_data: { workout_minutes: 50 },
    });
  });

  it("refuses an empty or nonsense post", () => {
    expect(healthEntry({ sleep_hours: 90, steps: -1 }, now)).toBeNull();
  });

  it("pays training only from 20 minutes", () => {
    expect([workoutXp(10), workoutXp(20), workoutXp(60)]).toEqual([0, 20, 40]);
  });
});
