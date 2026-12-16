import { describe, it, expect } from "vitest";
import { compareCronJobs, EXPECTED_CRON_JOBS } from "../../../supabase/functions/_shared/expectedCron";

describe("compareCronJobs", () => {
  it("lists expected jobs that are missing and live jobs nobody listed", () => {
    const r = compareCronJobs(["a", "b", "z"], ["a", "b", "c"]);
    expect(r.missing).toEqual(["c"]);
    expect(r.untracked).toEqual(["z"]);
  });
  it("is clean when the lists match, in any order", () => {
    expect(compareCronJobs(["b", "a"], ["a", "b"])).toEqual({ missing: [], untracked: [] });
  });
  it("has no duplicate names in the expected list", () => {
    expect(new Set(EXPECTED_CRON_JOBS).size).toBe(EXPECTED_CRON_JOBS.length);
  });
});
