import { describe, it, expect } from "vitest";
import { ioBudgetLevel, jobHistoryLevel, connectionLevel } from "./dbHealth";

const MB = 1024 * 1024;
describe("db health thresholds", () => {
  it("disk budget warns below 50% and is critical below 25%", () => {
    expect(ioBudgetLevel(60)).toBe("ok");
    expect(ioBudgetLevel(48)).toBe("warn");
    expect(ioBudgetLevel(24)).toBe("crit");
  });
  it("job history warns past 100 MB or entries older than 4 days", () => {
    const now = Date.parse("2026-12-14T00:00:00Z");
    expect(jobHistoryLevel(3 * MB, "2026-12-11T00:00:00Z", now)).toBe("ok");
    expect(jobHistoryLevel(120 * MB, "2026-12-13T00:00:00Z", now)).toBe("warn");
    expect(jobHistoryLevel(3 * MB, "2026-12-09T00:00:00Z", now)).toBe("warn");
    expect(jobHistoryLevel(346 * MB, "2026-12-13T00:00:00Z", now)).toBe("crit");
  });
  it("connections warn at 60% and are critical at 80%", () => {
    expect(connectionLevel(7, 60)).toBe("ok");
    expect(connectionLevel(36, 60)).toBe("warn");
    expect(connectionLevel(48, 60)).toBe("crit");
  });
});
