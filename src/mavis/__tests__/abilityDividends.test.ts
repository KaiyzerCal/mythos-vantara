import { describe, it, expect } from "vitest";
import { abilityDividends, ABILITY_PROGRESS_SHARE } from "../../../supabase/functions/_shared/progression";

const seq = { id: "seq", parent_skill_id: "root", category: "Beyonder", unlocked: true };
const root = { id: "root", parent_skill_id: null as string | null, category: "Beyonder", unlocked: true };
const parents = new Map([["seq", seq], ["root", root]]);
const ability = (id: string, extra: object = {}) => ({ id, parent_skill_id: "seq", category: "Beyonder", unlocked: true, ...extra });

describe("abilityDividends", () => {
  it("passes a quarter of the gain to the sequence, never less than 1", () => {
    expect(ABILITY_PROGRESS_SHARE).toBe(0.25);
    expect(abilityDividends([ability("a")], parents, 8).get("seq")).toBe(2);
    expect(abilityDividends([ability("a")], parents, 1).get("seq")).toBe(1);
  });
  it("caps what one quest adds to a sequence at the base gain, however many abilities are linked", () => {
    const m = abilityDividends([ability("a"), ability("b"), ability("c"), ability("d"), ability("e")], parents, 4);
    expect(m.get("seq")).toBe(4); // 5 abilities x 1 would be 5, capped at the gain
  });
  it("ignores locked abilities, non-Beyonder skills, sequences and abilities whose parent is a pathway root", () => {
    expect(abilityDividends([ability("a", { unlocked: false })], parents, 8).size).toBe(0);
    expect(abilityDividends([ability("a", { category: "Combat" })], parents, 8).size).toBe(0);
    expect(abilityDividends([{ id: "s", parent_skill_id: "root", category: "Beyonder", unlocked: true }], parents, 8).size).toBe(0); // a sequence, not an ability
    expect(abilityDividends([ability("a")], new Map([["seq", { ...seq, unlocked: false }]]), 8).size).toBe(0);
  });
});
