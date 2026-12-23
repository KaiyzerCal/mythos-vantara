import { describe, it, expect } from "vitest";
import { buildProgressSummary } from "../../../supabase/functions/_shared/progressSummary";

// A tiny stand-in for the database: each table is a list of rows; the query chain only needs to hand rows back.
function fakeDb(tables: Record<string, any[]>) {
  return {
    from(table: string) {
      const rows = tables[table] ?? [];
      let head = false;
      const q: any = {
        select: (_c?: string, opts?: { count?: string; head?: boolean }) => { head = !!opts?.head; return q; },
        eq: () => q, gte: () => q, order: () => q, limit: () => q,
        range: (a: number, b: number) => Promise.resolve({ data: rows.slice(a, b + 1), error: null }),
        maybeSingle: () => Promise.resolve({ data: rows[0] ?? null, error: null }),
        then: (done: (r: any) => unknown) => Promise.resolve(head ? { count: rows.length, data: null, error: null } : { data: rows, error: null }).then(done),
      };
      return q;
    },
  };
}

const row = (r: any) => ({ category: "Beyonder", tier: 1, proficiency: 0, unlocked: true, parent_skill_id: null, is_sovereign_trunk: false, last_trained_at: null, ...r });

describe("progress summary dates", () => {
  it("gives each pathway its last real advance, says unknown for pre-tracking progress, and lists recent gains", async () => {
    const skills = [
      row({ id: "bs", name: "Black Sun", is_sovereign_trunk: true }),
      row({ id: "bs1", name: "Torchbearer", parent_skill_id: "bs", proficiency: 100, last_trained_at: "2026-12-11T10:00:00Z" }),
      row({ id: "er", name: "Error" }),
      row({ id: "er1", name: "Closer", parent_skill_id: "er", proficiency: 64, last_trained_at: "2026-11-23T07:00:00Z" }),
      row({ id: "be", name: "Black_Emperor" }),
      row({ id: "be1", name: "Lawyer", parent_skill_id: "be", proficiency: 96, last_trained_at: "2026-12-20T10:00:00Z" }),
      row({ id: "be1a", name: "Contract Sense", parent_skill_id: "be1", proficiency: 10, last_trained_at: "2026-12-21T09:00:00Z" }),
      row({ id: "mo", name: "Moon" }),
    ];
    const sb = fakeDb({
      skills,
      activity_log: [{ description: "Lawyer proficiency: 48% -> 96%", created_at: "2026-12-20T10:00:00Z" }, { description: "Quest completed: x", created_at: "2026-12-20T09:00:00Z" }],
      profiles: [{ level: 54, rank: "B", xp: 1, xp_to_next_level: 2 }],
      quests: [{}, {}],
    });
    const out: any = await buildProgressSummary(sb as any, "u");
    const by = (n: string) => out.beyonder_pathways.find((p: any) => p.pathway === n);
    expect(by("Black_Emperor").last_advanced).toBe("2026-12-21");      // the ability's date counts for its pathway
    expect(by("Error").last_advanced).toContain("date unknown");        // progress, but only the baseline stamp
    expect(by("Moon").last_advanced).toBe("never trained");
    expect(out.recent_advances).toEqual([{ at: "2026-12-20T10:00:00Z", skill: "Lawyer", pathway: "Black_Emperor", from: 48, to: 96 }]);
    expect(out.dates_note).toContain("date unknown");
  });
});
