import { describe, it, expect } from "vitest";
import { planLadders, generalCandidates, type ChainSkill } from "../../../supabase/functions/_shared/skillChainPlan";

const sk = (o: Partial<ChainSkill> & { id: string; name: string }): ChainSkill => ({ category: "Beyonder", tier: 1, parent_skill_id: null, ...o });

describe("skill chain plan", () => {
  const skills = [
    sk({ id: "door", name: "Door" }),
    sk({ id: "s8", name: "Trickster", tier: 2, parent_skill_id: "door" }),
    sk({ id: "s9", name: "Apprentice", tier: 1, parent_skill_id: "door" }),
    sk({ id: "a1", name: "Efficient Movement", tier: 1, parent_skill_id: "s9" }), // an ability
    sk({ id: "solo", name: "Lonely" }), sk({ id: "s", name: "Only", tier: 1, parent_skill_id: "solo" }),
  ];
  it("builds one ladder per pathway, Seq.9 first, with no abilities in it", () => {
    const l = planLadders(skills);
    expect(l).toHaveLength(1);
    expect(l[0].title).toBe("Door pathway");
    expect(l[0].skillIds).toEqual(["s9", "s8"]);
    expect(l[0].skillIds).not.toContain("a1");
  });
  it("needs at least two sequences, and skips a pathway that already has its chain", () => {
    expect(planLadders(skills).map((l) => l.title)).not.toContain("Lonely pathway");
    expect(planLadders(skills, new Set(["Door pathway"]))).toHaveLength(0);
  });
  it("sends the model only general, unchained skills and never the canary", () => {
    const g = [sk({ id: "g1", name: "Writing", category: "Creative" }), sk({ id: "g2", name: "Haki", category: "Combat" }), sk({ id: "c", name: "[Smoke] Canary", category: "System" }), ...skills];
    expect(generalCandidates(g).map((s) => s.id)).toEqual(["g1", "g2"]);
    expect(generalCandidates(g, new Set(["g1"])).map((s) => s.id)).toEqual(["g2"]);
  });
});
