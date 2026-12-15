import { describe, it, expect } from "vitest";
import { proposeQuest, proposeQuests, practiceFor } from "../../../supabase/functions/_shared/neglectQuests";
import type { NeglectedSkill } from "../../../supabase/functions/_shared/skillCoverage";

const sk = (o: Partial<NeglectedSkill>): NeglectedSkill => ({ id: "s1", name: "Haki", group: "Combat", tier: 4, proficiency: 80, days_idle: 22, kind: "general", description: null, pathway: null, ...o });

describe("neglect quest proposals", () => {
  it("uses the Real-world training line as the practice", () => {
    const s = sk({ description: "Willpower incarnate. Real-world training: general willpower: any daily discipline held under pressure." });
    expect(practiceFor(s)).toBe("general willpower: any daily discipline held under pressure");
    const q = proposeQuest(s);
    expect(q.title).toBe("Train Haki");
    expect(q.completion_criteria[0]).toBe("Do the practice: general willpower");
    expect(q.linked_skill_names).toEqual(["Haki"]);
    expect(q.pathway).toBeUndefined();
  });
  it("falls back to the first sentence of the description, then to a generic practice", () => {
    expect(practiceFor(sk({ description: "Process text at 3-5x speed. More words here." }))).toBe("Process text at 3-5x speed.");
    expect(practiceFor(sk({ description: null }))).toBe("Practice Haki in a real situation");
  });
  it("reaches a Beyonder sequence through its pathway name, not by sequence name", () => {
    const q = proposeQuest(sk({ id: "x", name: "Apprentice", kind: "sequence", group: "Beyonder: Door", pathway: "Door", description: "Opens doors." }));
    expect(q.pathway).toBe("Door");
    expect(q.linked_skill_names).toBeUndefined();
    expect(q.category).toBe("Beyonder");
  });
  it("takes only the top few", () => {
    expect(proposeQuests([sk({ id: "a" }), sk({ id: "b" }), sk({ id: "c" })], 2).map((q) => q.skill_id)).toEqual(["a", "b"]);
  });
});
