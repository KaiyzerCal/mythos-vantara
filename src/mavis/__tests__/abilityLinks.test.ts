import { describe, expect, it } from "vitest";
import { pickAbilityLinks, tokens } from "../../../supabase/functions/_shared/abilityLinks";

const abilities = [
  { id: "a1", name: "Efficient Movement", description: "Moving efficiently between tasks or places without wasted motion.", parent_skill_id: "seqDoor" },
  { id: "a2", name: "Puzzle Basics", description: "Basic problem-solving and puzzle skills.", parent_skill_id: "seqDoor" },
  { id: "a3", name: "Quick Rapport", description: "Building quick rapport with a new person.", parent_skill_id: "seqVis" },
  { id: "a4", name: "Hidden Common Ground", description: "Finding the actual common ground two sides can't see on their own.", parent_skill_id: "seqChaos" },
];

describe("pickAbilityLinks", () => {
  it("picks the ability whose words match the quest, one per sequence", () => {
    const ids = pickAbilityLinks("Plan an efficient route to cut wasted motion between errands", abilities);
    expect(ids).toEqual(["a1"]);
  });
  it("links nothing when nothing clearly matches", () => {
    expect(pickAbilityLinks("Pay the electric bill", abilities)).toEqual([]);
  });
  it("can pick across sequences, best first, up to the limit", () => {
    const ids = pickAbilityLinks("Build quick rapport with a new person, and find common ground between two sides", abilities);
    expect(ids).toContain("a3");
    expect(ids).toContain("a4");
  });
  it("ignores filler words", () => {
    expect([...tokens("Make the best of your week")]).toEqual(["best"]);
  });
});
