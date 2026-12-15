import { describe, it, expect } from "vitest";
import { neglectedSkills, groupNeglected, type CoverageSkill } from "../../../supabase/functions/_shared/skillCoverage";

const NOW = Date.parse("2026-12-15T00:00:00Z");
const ago = (d: number) => new Date(NOW - d * 86_400_000).toISOString();
const sk = (o: Partial<CoverageSkill> & { id: string; name: string }): CoverageSkill => ({ category: "Combat", tier: 2, proficiency: 40, unlocked: true, parent_skill_id: null, last_trained_at: ago(60), ...o });

describe("neglectedSkills", () => {
  it("flags idle general skills with no open quest, and skips ones an open quest trains", () => {
    const skills = [sk({ id: "a", name: "Haki" }), sk({ id: "b", name: "Writing" }), sk({ id: "c", name: "Recent", last_trained_at: ago(3) })];
    const out = neglectedSkills(skills, [{ status: "active", linked_skill_ids: ["b"] }], { now: NOW });
    expect(out.map((s) => s.name)).toEqual(["Haki"]);
  });
  it("ignores updated_at: a recent edit does not make an untrained skill look trained", () => {
    const out = neglectedSkills([sk({ id: "a", name: "Haki", last_trained_at: ago(25), updated_at: ago(0) })], [], { now: NOW });
    expect(out).toHaveLength(1);
  });
  it("treats a finished quest as no coverage", () => {
    const out = neglectedSkills([sk({ id: "a", name: "Haki" })], [{ status: "completed", linked_skill_ids: ["a"] }], { now: NOW });
    expect(out).toHaveLength(1);
  });
  it("counts unlocked unfinished sequences but never abilities, locked sequences, maxed sequences or the canary", () => {
    const root = sk({ id: "r", name: "Door", category: "Beyonder", parent_skill_id: null });
    const seq = sk({ id: "s", name: "Apprentice", category: "Beyonder", parent_skill_id: "r" });
    const ability = sk({ id: "x", name: "Efficient Movement", category: "Beyonder", parent_skill_id: "s" });
    const locked = sk({ id: "l", name: "Locked", category: "Beyonder", parent_skill_id: "r", unlocked: false });
    const maxed = sk({ id: "m", name: "Maxed", category: "Beyonder", parent_skill_id: "r", proficiency: 100 });
    const canary = sk({ id: "c", name: "[Smoke] Canary", category: "System" });
    const out = neglectedSkills([root, seq, ability, locked, maxed, canary], [], { now: NOW });
    expect(out.map((s) => s.name)).toEqual(["Apprentice"]);
    expect(out[0].group).toBe("Beyonder: Door");
  });
  it("puts the skills with the most progress at risk first and groups them", () => {
    const out = neglectedSkills([sk({ id: "a", name: "Low", proficiency: 10 }), sk({ id: "b", name: "High", proficiency: 80, category: "Mental" })], [], { now: NOW });
    expect(out.map((s) => s.name)).toEqual(["High", "Low"]);
    expect(groupNeglected(out).map((g) => g.group).sort()).toEqual(["Combat", "Mental"]);
  });
});
