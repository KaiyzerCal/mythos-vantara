import { describe, it, expect } from "vitest";
import { taperMultiplier, taperNote, catchUpMultiplier, actingDraft, actingTitle, firstSentence, isActingQuest, pickGeneralSkill, planActing, topUpCount, ACTING_CATEGORY } from "../../../supabase/functions/_shared/actingQuests";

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

  it("pays a catch-up bonus that grows with the gap to the trunk and stops at +50%", () => {
    expect([0, 1, 2, 3, 4, 5, 9].map(catchUpMultiplier)).toEqual([1, 1, 1.15, 1.3, 1.45, 1.5, 1.5]);
    const general: any[] = [];
    const seq = (tier: number) => sk({ id: `s${tier}`, name: `S${tier}`, tier, parent_skill_id: "x" });
    expect(actingDraft(rows[5], seq(1), [], general, 4).xp_reward).toBe(130);   // three behind
    expect(actingDraft(rows[5], seq(3), [], general, 4).xp_reward).toBe(100);   // one behind: no bonus
    expect(actingDraft(rows[5], seq(1), [], general, 4).description).toContain("+30% XP");
    expect(actingDraft(rows[5], seq(3), [], general, 4).description).not.toContain("Catch-up");
    expect(actingDraft(rows[0], seq(1), [], general, 4).xp_reward).toBe(100);  // the trunk itself never gets one
  });

  it("measures the gap against the trunk's current sequence when planning", () => {
    const withTrunk = [...rows, sk({ id: "bs3", name: "Mist Weaver", parent_skill_id: "bs", tier: 3, proficiency: 5 })];
    const r = planActing({ ...base, rows: withTrunk, limit: 5 });
    expect(r.drafts.find((d) => d.pathway === "Error")?.xp_reward).toBe(115);   // trunk is at tier 3, Error at tier 1: two behind, +15%
  });

  it("prefers a sequence that is already well along, so it gets finished", () => {
    const acted = new Map([["Closer", Date.now()], ["Spectator", Date.now() - 9 * 86_400_000]]);   // Spectator is the one longest unacted
    const r = planActing({ ...base, lastActedAt: acted, limit: 5 });
    expect(r.drafts.map((d) => d.sequence)).toEqual(["Closer", "Spectator"]);                     // ...but Closer is at 64%, so it still goes first
    const focusFirst = planActing({ ...base, lastActedAt: acted, focus: ["Visionary"], limit: 5 });
    expect(focusFirst.drafts.map((d) => d.sequence)).toEqual(["Spectator", "Closer"]);             // focus limbs still outrank finishing
  });

  it("tapers acting-quest XP over a rolling 24 hours: 8 full, 8 at half, then a quarter, and never blocks", () => {
    expect([0, 7].map(taperMultiplier)).toEqual([1, 1]);
    expect([8, 15].map(taperMultiplier)).toEqual([0.5, 0.5]);
    expect([16, 40].map(taperMultiplier)).toEqual([0.25, 0.25]);
    expect(taperNote(7)).toBeNull();
    expect(taperNote(8)).toContain("number 9");
    expect(taperNote(8)).toContain("50%");
    expect(taperNote(20)).toContain("25%");
  });

  it("a trunk acting quest can still be requested by name and trains the trunk's own sequence", () => {
    const r = planActing({ ...base, pathways: ["Black Sun"] });
    expect(r.drafts.map((d) => d.sequence)).toEqual(["Eclipse Agent"]);
    expect(r.drafts[0].linked_skill_ids[0]).toBe("bs2");
    expect(r.drafts[0].xp_reward).toBe(100);
  });
});
