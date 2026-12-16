import { describe, it, expect } from "vitest";
import { chunkRows, fileNames, pickId, backupAgeHours } from "../../../supabase/functions/_shared/backupPlan";

describe("backup plan", () => {
  it("keeps small tables in one chunk and splits large ones, never losing a row", () => {
    const rows = Array.from({ length: 50 }, (_, i) => ({ i, pad: "x".repeat(100) }));
    expect(chunkRows(rows, 1_000_000)).toHaveLength(1);
    const parts = chunkRows(rows, 1_000);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.flat()).toHaveLength(50);
    parts.forEach((p) => expect(JSON.stringify(p).length).toBeLessThanOrEqual(1_000 + 200));
  });
  it("gives an empty table one empty file and an oversized row its own chunk", () => {
    expect(chunkRows([])).toEqual([[]]);
    expect(chunkRows([{ big: "y".repeat(500) }], 100)).toHaveLength(1);
  });
  it("names files with part numbers only when split", () => {
    expect(fileNames("quests", 1)).toEqual(["quests.json"]);
    expect(fileNames("skills", 3)).toEqual(["skills.part1of3.json", "skills.part2of3.json", "skills.part3of3.json"]);
  });
  it("finds an id in the shapes Composio returns", () => {
    expect(pickId({ id: "a" })).toBe("a");
    expect(pickId({ data: { id: "b" } })).toBe("b");
    expect(pickId({ files: [{ id: "c", name: "x" }] })).toBe("c");
    expect(pickId({ response_data: { files: [{ id: "d" }] } })).toBe("d");
    expect(pickId([{ id: "e" }])).toBe("e");
    expect(pickId({ files: [] })).toBeNull();
    expect(pickId(null)).toBeNull();
  });
  it("reports the age of the last backup in whole hours", () => {
    const now = Date.parse("2026-12-16T12:00:00Z");
    expect(backupAgeHours("2026-12-16T08:30:00Z", now)).toBe(3);
    expect(backupAgeHours(null, now)).toBeNull();
    expect(backupAgeHours("garbage", now)).toBeNull();
  });
});
