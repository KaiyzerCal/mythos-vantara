import { describe, it, expect } from "vitest";
import { holdAtNinetyNine, trunkDirectGain, trunkSequenceUnlockedAt, planOverflow, MIN_DWELL_DAYS } from "../../../supabase/functions/_shared/dwell";

const DAY = 86_400_000;

describe("trunk pacing", () => {
  it("halves the trunk's own gain only when the quest also trains a limb", () => {
    expect(trunkDirectGain(10, true)).toBe(5);
    expect(trunkDirectGain(5, true)).toBe(3);
    expect(trunkDirectGain(2, true)).toBe(1);   // never rounds a real gain to nothing
    expect(trunkDirectGain(10, false)).toBe(10);
  });

  it("holds a sequence at 99% until it is old enough, then lets it finish", () => {
    const unlocked = "2026-12-22T00:00:00Z";
    const day3 = new Date(unlocked).getTime() + 3 * DAY;
    const dayN = new Date(unlocked).getTime() + MIN_DWELL_DAYS * DAY;
    expect(holdAtNinetyNine(100, unlocked, day3)).toEqual({ value: 99, heldUntil: "2027-01-01" });
    expect(holdAtNinetyNine(100, unlocked, dayN)).toEqual({ value: 100, heldUntil: null });
    expect(holdAtNinetyNine(80, unlocked, day3)).toEqual({ value: 80, heldUntil: null });  // below 100: untouched
  });

  it("never traps a sequence when the unlock date is unknown", () => {
    expect(holdAtNinetyNine(100, null)).toEqual({ value: 100, heldUntil: null });
    expect(holdAtNinetyNine(100, "not a date")).toEqual({ value: 100, heldUntil: null });
  });

  it("finds the unlock date from the previous sequence's completed ritual, and from creation for tier 1", async () => {
    const rows: Record<string, any[]> = {
      quests: [{ category: "Ascension Ritual", status: "completed", user_id: "u", linked_skill_ids: ["t3"], updated_at: "2026-12-22T02:07:21Z" }],
      skills: [{ id: "t1", user_id: "u", created_at: "2026-11-08T15:00:00Z" }],
    };
    const sb = { from(t: string) {
      let data = rows[t] ?? [];
      const q: any = { select: () => q, eq: (k: string, v: unknown) => { data = data.filter((r) => r[k] === v); return q; },
        contains: (k: string, vals: unknown[]) => { data = data.filter((r) => vals.every((v) => r[k]?.includes(v))); return q; },
        order: () => q, limit: () => q, maybeSingle: () => Promise.resolve({ data: data[0] ?? null }) };
      return q;
    } };
    const seqs = [{ id: "t3", tier: 3, parent_skill_id: "trunk" }, { id: "t4", tier: 4, parent_skill_id: "trunk" }, { id: "t1", tier: 1, parent_skill_id: "trunk" }];
    expect(await trunkSequenceUnlockedAt(sb, "u", seqs[1], seqs)).toBe("2026-12-22T02:07:21Z");
    expect(await trunkSequenceUnlockedAt(sb, "u", seqs[2], seqs)).toBe("2026-11-08T15:00:00Z");
    expect(await trunkSequenceUnlockedAt(sb, "u", { id: "t9", tier: 9, parent_skill_id: "trunk" }, seqs)).toBeNull();
  });

  it("spreads overflow over the least-progressed abilities and never past 100", () => {
    const abilities = [{ id: "a", name: "A", proficiency: 10 }, { id: "b", name: "B", proficiency: 0 }, { id: "c", name: "C", proficiency: 99 }];
    expect(planOverflow(abilities, 4)).toEqual([{ id: "b", name: "B", from: 0, to: 4 }]);
    const full = [{ id: "a", name: "A", proficiency: 100 }];
    expect(planOverflow(full, 5)).toEqual([]);
    expect(planOverflow([{ id: "a", name: "A", proficiency: 98 }], 5)).toEqual([{ id: "a", name: "A", from: 98, to: 100 }]);
    expect(planOverflow(abilities, 0)).toEqual([]);
  });
});
