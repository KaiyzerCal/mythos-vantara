import { describe, it, expect } from "vitest";
import { parseDeadline } from "../../../supabase/functions/_shared/questDeadline";

describe("parseDeadline", () => {
  it("normalises ISO strings, plain dates and epoch milliseconds to an ISO timestamp", () => {
    expect(parseDeadline("2026-12-19T10:35:00.000Z")).toBe("2026-12-19T10:35:00.000Z");
    expect(parseDeadline("2026-12-19")).toBe("2026-12-19T00:00:00.000Z");
    expect(parseDeadline(Date.parse("2026-12-19T10:35:00Z"))).toBe("2026-12-19T10:35:00.000Z");
  });
  it("returns null for empty, missing or garbage input instead of throwing", () => {
    expect(parseDeadline(null)).toBeNull();
    expect(parseDeadline(undefined)).toBeNull();
    expect(parseDeadline("")).toBeNull();
    expect(parseDeadline("next friday-ish")).toBeNull();
  });
});
