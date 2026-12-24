import { describe, it, expect } from "vitest";
import { actingDraft, actingTitle, firstSentence, isActingQuest, pickGeneralSkill, planActing, topUpCount, ACTING_CATEGORY } from "../../../supabase/functions/_shared/actingQuests";

const sk = (o: any) => ({ category: "Beyonder", tier: 1, proficiency: 0, unlocked: true, parent_skill_id: null, is_sovereign_trunk: false, description: "", ...o });
const rows = [
  sk({ id: "bs", name: "Black Sun", is_sovereign_trunk: true }),
  sk({ id: "bs1", name: "Torchbearer", parent_skill_id: "bs", tier: 1, proficiency: 100 }),
  sk({ id: "bs2", name: "Eclipse Agent", parent_skill_id: "bs", tier: 2, proficiency: 40, description: "You step into rooms and read who holds the power. Then you decide." }),
  sk({ id: "a1", name: "Read the Room", parent_skill_id: "bs2", proficiency: 10, description: "Name who really decides before you speak." }),
  sk({ id: "a2", name: "Quiet Lever", parent_skill_id: "bs2", proficiency: 0, description: "Apply one small push at the right moment." }),
  sk({ id: "er", name: "Error" }),
  sk({ id: "er1", name: "Closer", parent_skill_id: "er", tier: 1, proficiency: 64, description: "You close deals by finding the real objection and negotiating around it." }),
  sk({ id: "mo", name: "Moon" }),
  sk({ id: "mo1", name: "Apothecary", parent_skill_id: "mo", tier: 1, proficiency: 100 }),
  sk({ id: "vi", name: "Visionary" }),
  sk({ id: "vi1", name: "Spectator", parent_skill_id: "vi", tier: 1, proficiency: 20 }),
  { id: "g1", name: "Negotiation", category: "Business", description: "Find the real objection and trade around it", parent_skill_id: null },
  { id: "g2", name: "Cooking", category: "Life", description: "Prepare food", parent_skill_id: null },
];
const base = { rows, openTitles: new Set<string>(), lastActedAt: new Map<string, number>() };

describe("acting quests", () => {
  it("builds a quest from the sequence's own lore, with its least-progressed ability and a fitting general skill linked", () => {
    const d = actingDraft(rows[0], rows[2], [rows[3], rows[4]], rows.filter((r) => !r.parent_skill_id && r.category !== "Beyonder"));
    expect(d.title).toBe("Act the role: Eclipse Agent");
    expect(d.category).toBe(ACTING_CATEGORY);
    expect(d.description).toContain("Black Sun, Sequence 8: Eclipse Agent");
    expect(d.description).toContain("Quiet Lever");
    expect(d.completion_criteria.join(" ")).toContain("Quiet Lever is a good one to use");
    expect(d.linked_skill_ids[0]).toBe("bs2");
    expect(d.linked_skill_ids).toContain("a2");   // 0% beats 10%
    expect(d.link_abilities).toBe(false);
  });

  it("matches a general skill only when the lore really overlaps", () => {
    const general = rows.filter((r) => r.id.startsWith("g"));
    expect(pickGeneralSkill("find the real objection and negotiate the deal", general)?.name).toBe("Negotiation");
    expect(pickGeneralSkill("unrelated astral travel", general)).toBeNull();
  });

  it("automatic choice is limbs only: focus limbs first, then longest since an acting quest; never the trunk, never a full sequence", () => {
    const r = planActing({ ...base, focus: ["Visionary"], limit: 5 });
    expect(r.drafts.map((d) => d.pathway)).toEqual(["Visionary", "Error"]);  // Black Sun is the trunk; Moon is full (waiting on its ritual)
  });

  it("automatic choice respects the limit and the one-open-per-sequence rule", () => {
    const open = new Set([actingTitle("Spectator")]);
    const r = planActing({ ...base, openTitles: open, limit: 1 });
    expect(r.drafts.map((d) => d.pathway)).toEqual(["Error"]);
    expect(planActing({ ...base, limit: 0 }).drafts).toEqual([]);
  });

  it("rotates: the sequence acted most recently goes last", () => {
    const acted = new Map([["Spectator", Date.now()], ["Closer", Date.now() - 5 * 86_400_000]]);
    const r = planActing({ ...base, lastActedAt: acted, limit: 5 });
    expect(r.drafts.map((d) => d.sequence)).toEqual(["Closer", "Spectator"]);
  });

  it("tops a standing pool up to its size and never below zero", () => {
    expect(topUpCount(10, 4)).toBe(6);
    expect(topUpCount(10, 10)).toBe(0);
    expect(topUpCount(10, 14)).toBe(0);
    expect(topUpCount(0, 0)).toBe(0);
  });

  it("the trunk can still be asked for by name", () => {
    const r = planActing({ ...base, pathways: ["Black Sun"] });
    expect(r.drafts.map((d) => d.sequence)).toEqual(["Eclipse Agent"]);
  });

  it("explicit targets work for any pathway or sequence, and say why one is skipped", () => {
    const r = planActing({ ...base, pathways: ["error", "Nope", "Moon"], sequences: ["Spectator", "Missing"] });
    expect(r.drafts.map((d) => d.sequence)).toEqual(["Closer", "Apothecary", "Spectator"]);
    expect(r.skipped.map((s) => s.target)).toEqual(["Nope", "Missing"]);
  });

  it("will not issue the same acting quest twice in one batch", () => {
    const r = planActing({ ...base, pathways: ["Error", "Error"], sequences: ["Closer"] });
    expect(r.drafts).toHaveLength(1);
    expect(r.skipped).toHaveLength(2);
  });

  it("trims long lore", () => {
    expect(firstSentence("A short one. And more.")).toBe("A short one.");
    expect(firstSentence("x".repeat(300), 50).length).toBeLessThanOrEqual(50);
  });

  it("recognises an acting quest by category, by its 'Act the role' title, or by calling itself one", () => {
    expect(isActingQuest({ category: "Acting" })).toBe(true);
    expect(isActingQuest({ title: "Act the role: Closer" })).toBe(true);
    expect(isActingQuest({ category: null, title: "Lobby Espionage: Social Charm Acting", description: "Retroactive Acting Quest (Dec 24, 2026): Live digestion of Seq.9 Seer" })).toBe(true);
    expect(isActingQuest({ title: "Acting quest: play the Closer on the call" })).toBe(true);
  });

  it("does not mistake ordinary quests for acting quests", () => {
    expect(isActingQuest({ category: "Side", title: "Practise negotiation", description: "Sit in on two sales calls" })).toBe(false);
    expect(isActingQuest({ title: "Sign up for an acting class" })).toBe(false);
    expect(isActingQuest({ title: "Act now on the lease", description: "reactive work" })).toBe(false);
    expect(isActingQuest({})).toBe(false);
  });
});
