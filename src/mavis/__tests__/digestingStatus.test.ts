import { MIN_DWELL_DAYS } from "../../../supabase/functions/_shared/dwell";
import { describe, it, expect } from "vitest";
import { dayInSequence, loadDigestingStatus } from "../../../supabase/functions/_shared/digestingStatus";

const DAY = 86_400_000;

function fakeDb(tables: Record<string, any[]>) {
  return { from(t: string) {
    let data = tables[t] ?? [];
    const q: any = {
      select: () => q,
      eq: (k: string, v: unknown) => { data = data.filter((r) => r[k] === v); return q; },
      is: (k: string, v: unknown) => { data = data.filter((r) => (r[k] ?? null) === v); return q; },
      in: (k: string, vs: unknown[]) => { data = data.filter((r) => vs.includes(r[k])); return q; },
      contains: (k: string, vs: unknown[]) => { data = data.filter((r) => vs.every((v) => r[k]?.includes(v))); return q; },
      order: () => q, limit: () => q,
      maybeSingle: () => Promise.resolve({ data: data[0] ?? null }),
      then: (done: (r: any) => unknown) => Promise.resolve({ data }).then(done),
    };
    return q;
  } };
}

const tree = (overrides: any = {}) => [
  { id: "trunk", name: "Black Sun", user_id: "u", is_sovereign_trunk: true, parent_skill_id: null },
  { id: "t1", name: "Torchbearer", user_id: "u", parent_skill_id: "trunk", tier: 1, unlocked: true, proficiency: 100, description: "x" },
  { id: "t2", name: "Architect", user_id: "u", parent_skill_id: "trunk", tier: 2, unlocked: true, proficiency: 100, description: "x" },
  { id: "t3", name: "Mist Weaver", user_id: "u", parent_skill_id: "trunk", tier: 3, unlocked: true, proficiency: 100, description: "x" },
  { id: "t4", name: "Eclipse Agent", user_id: "u", parent_skill_id: "trunk", tier: 4, unlocked: true, proficiency: 42, description: "You read the room and decide. Then more.", ...overrides },
];

describe("digesting status", () => {
  it("counts the unlock day as day 1", () => {
    expect(dayInSequence("2026-12-22T00:00:00Z", new Date("2026-12-22T10:00:00Z").getTime())).toBe(1);
    expect(dayInSequence("2026-12-22T00:00:00Z", new Date("2026-12-25T01:00:00Z").getTime())).toBe(4);
  });

  it("reports day, opening date, the role and whether an acting quest is open", async () => {
    const ritualDone = new Date(Date.now() - 2 * DAY).toISOString();
    const sb = fakeDb({
      skills: tree(),
      quests: [
        { user_id: "u", category: "Ascension Ritual", status: "completed", linked_skill_ids: ["t3"], updated_at: ritualDone },
        { user_id: "u", category: "Acting", title: "Act the role: Eclipse Agent", status: "active" },
      ],
    });
    const s = await loadDigestingStatus(sb, "u");
    expect(s).toMatchObject({ sequence: "Eclipse Agent", seq_number: 6, proficiency: 42, digesting: true, day: 3, of: MIN_DWELL_DAYS, acting_quest_open: true, asks: "You read the room and decide." });
    expect(s!.opens_on).toBe(new Date(new Date(ritualDone).getTime() + MIN_DWELL_DAYS * DAY).toISOString().slice(0, 10));
  });

  it("says it is no longer digesting after the minimum stay", async () => {
    const sb = fakeDb({ skills: tree(), quests: [{ user_id: "u", category: "Ascension Ritual", status: "completed", linked_skill_ids: ["t3"], updated_at: new Date(Date.now() - (MIN_DWELL_DAYS + 2) * DAY).toISOString() }] });
    const s = await loadDigestingStatus(sb, "u");
    expect(s?.digesting).toBe(false);
    expect(s?.opens_on).toBeNull();
    expect(s?.acting_quest_open).toBe(false);
  });

  it("returns nothing when the unlock date is unknown", async () => {
    expect(await loadDigestingStatus(fakeDb({ skills: tree(), quests: [] }), "u")).toBeNull();
  });
});
