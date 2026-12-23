import { describe, it, expect } from "vitest";
import { formatPathwayStatus as server } from "../../../supabase/functions/_shared/pathwayStatus";
import { formatPathwayStatus as client } from "../pathwayStatus";
import { buildSystemPrompt } from "../buildSystemPrompt";

const sk = (o: any) => ({ category: "Beyonder", tier: 1, proficiency: 0, unlocked: true, parent_skill_id: null, is_sovereign_trunk: false, ...o });
const tree = [
  sk({ id: "bs", name: "Black Sun", is_sovereign_trunk: true }),
  sk({ id: "bs1", name: "Torchbearer", parent_skill_id: "bs", tier: 1, proficiency: 100 }),
  sk({ id: "bs2", name: "Architect of Boundaries", parent_skill_id: "bs", tier: 2, proficiency: 100 }),
  sk({ id: "bs3", name: "Mist Weaver", parent_skill_id: "bs", tier: 3, proficiency: 100 }),
  sk({ id: "bs4", name: "Eclipse Agent", parent_skill_id: "bs", tier: 4, proficiency: 1 }),
  sk({ id: "er", name: "Error" }),
  sk({ id: "er1", name: "Thief", parent_skill_id: "er", tier: 1, proficiency: 100 }),
  sk({ id: "er2", name: "Closer", parent_skill_id: "er", tier: 2, proficiency: 64 }),
  sk({ id: "er3", name: "Locked Seq", parent_skill_id: "er", tier: 3, unlocked: false }),
  sk({ id: "mo", name: "Moon" }),
  sk({ id: "mo1", name: "Apothecary", parent_skill_id: "mo", tier: 1, proficiency: 33 }),
  sk({ id: "ab", name: "Closer ability", parent_skill_id: "er2", tier: 1 }),
];

describe("pathway status block", () => {
  it("gives every pathway its current sequence and percent, trunk first", () => {
    const out = server(tree);
    expect(out.split("\n")[1]).toContain("Black Sun (trunk) — Seq.6 Eclipse Agent 1%");
    expect(out).toContain("Error — Seq.8 Closer 64%");
    expect(out).toContain("Moon — Seq.9 Apothecary 33%");
  });
  it("ignores a stray unlock above a gap and flags a full sequence", () => {
    const withStray = [...tree, sk({ id: "er9", name: "Stray", parent_skill_id: "er", tier: 9, unlocked: true })];
    expect(server(withStray)).toContain("Error — Seq.8 Closer 64%");
    const full = [sk({ id: "x", name: "Door" }), sk({ id: "x1", name: "Apprentice", parent_skill_id: "x", proficiency: 100 })];
    expect(server(full)).toContain("ready for its Ascension Ritual");
  });
  it("matches the client copy exactly", () => {
    expect(client(tree)).toBe(server(tree));
  });
  it("reaches the chat prompt even when the message names no pathway", () => {
    const prompt = buildSystemPrompt({ inscribed_name: "Op" }, "CHAT", { skills: tree } as any, undefined, undefined, "how am I doing today");
    expect(prompt).toContain("PATHWAY STATUS");
    expect(prompt).toContain("Error — Seq.8 Closer 64%");
  });
  it("is empty when there are no pathways", () => {
    expect(server([])).toBe("");
  });
});
