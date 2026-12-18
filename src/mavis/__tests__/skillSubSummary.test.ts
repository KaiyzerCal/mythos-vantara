import { describe, it, expect } from "vitest";
import { subSummary } from "../../lib/skillSubSummary";

describe("subSummary", () => {
  it("says how many abilities have progress for a Beyonder sequence, not an average that looks like it should match", () => {
    const r = subSummary({ category: "Beyonder", parent_skill_id: "root" }, [{ proficiency: 0 }, { proficiency: 12 }, { proficiency: 0 }, { proficiency: 0 }]);
    expect(r.label).toBe("4 abilities · 1 with progress");
    expect(r.label).not.toMatch(/avg/);
    expect(r.title).toMatch(/earned by quests/);
  });
  it("counts a pathway root's children as sequences", () => {
    expect(subSummary({ category: "Beyonder", parent_skill_id: null }, [{}, {}, {}]).label).toBe("3 sequences");
    expect(subSummary({ category: "Beyonder", parent_skill_id: null }, [{}]).label).toBe("1 sequence");
  });
  it("labels other skills' number plainly as the sub-skills' average", () => {
    const r = subSummary({ category: "Combat", parent_skill_id: null }, [{ proficiency: 40 }, { proficiency: 61 }]);
    expect(r.label).toBe("2 sub · sub-skills avg 51%");
  });
  it("handles a single ability and missing proficiency", () => {
    expect(subSummary({ category: "Beyonder", parent_skill_id: "r" }, [{ proficiency: null }]).label).toBe("1 ability · 0 with progress");
  });
});
