import { describe, it, expect } from "vitest";
import { parseCheckupNote, countByStatus, groupByCategory, daysSince } from "../capabilityCheckup";

const results = [
  { key: "a", label: "Anthropic", category: "AI providers", status: "verified", detail: "ok" },
  { key: "b", label: "xAI", category: "AI providers", status: "broken", detail: "403" },
  { key: "c", label: "Slack", category: "Communication", status: "unconfigured", detail: "no key" },
  { key: "d", label: "Resend", category: "Communication", status: "unproven", detail: "key present" },
];
const note = `# MAVIS Capability Checkup\nsome text\n\n\`\`\`json\n${JSON.stringify({ at: "2026-12-15T10:32:52Z", results })}\n\`\`\``;

describe("capability checkup note", () => {
  it("parses the JSON block", () => {
    const c = parseCheckupNote(note)!;
    expect(c.at).toBe("2026-12-15T10:32:52Z");
    expect(c.results).toHaveLength(4);
  });
  it("returns null for a missing, broken or empty block", () => {
    expect(parseCheckupNote(null)).toBeNull();
    expect(parseCheckupNote("no block here")).toBeNull();
    expect(parseCheckupNote("```json\n{not json}\n```")).toBeNull();
    expect(parseCheckupNote("```json\n" + JSON.stringify({ at: "x", results: [] }) + "\n```")).toBeNull();
  });
  it("drops rows with an unknown status", () => {
    const n = "```json\n" + JSON.stringify({ at: "x", results: [...results, { key: "z", label: "Z", category: "C", status: "weird", detail: "" }] }) + "\n```";
    expect(parseCheckupNote(n)!.results).toHaveLength(4);
  });
  it("counts by status", () => {
    expect(countByStatus(parseCheckupNote(note)!.results)).toEqual({ verified: 1, broken: 1, unconfigured: 1, unproven: 1 });
  });
  it("puts categories with broken items first and problems before working items", () => {
    const g = groupByCategory(parseCheckupNote(note)!.results);
    expect(g[0].category).toBe("AI providers");
    expect(g[0].items.map((r) => r.status)).toEqual(["broken", "verified"]);
  });
  it("counts whole days", () => {
    expect(daysSince("2026-12-01T00:00:00Z", Date.parse("2026-12-15T12:00:00Z"))).toBe(14);
  });
});
