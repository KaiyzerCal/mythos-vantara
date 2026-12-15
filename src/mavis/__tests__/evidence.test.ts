import { describe, it, expect } from "vitest";
import { applyEvidenceBonus, entryMatchesQuest, describeEvidence, collectEvidence, EVIDENCE_BONUS } from "../../../supabase/functions/_shared/evidence";

describe("evidence", () => {
  it("pays a 15% bonus only when something was verified or matched, and never less than the base", () => {
    expect(EVIDENCE_BONUS).toBe(0.15);
    expect(applyEvidenceBonus(100, 0)).toBe(100);
    expect(applyEvidenceBonus(100, 1)).toBe(115);
    expect(applyEvidenceBonus(100, 3)).toBe(115); // one bonus, not per item
  });
  it("matches a journal entry that clearly talks about the quest and ignores unrelated ones", () => {
    const quest = "Prepare custody hearing binder with exhibits and timeline";
    expect(entryMatchesQuest(quest, "Spent the evening building the custody hearing binder, exhibits sorted by timeline")).toBe(true);
    expect(entryMatchesQuest(quest, "Went for a long run and made pasta")).toBe(false);
  });
  it("describes what was counted for the decision log", () => {
    expect(describeEvidence({ verified: ['journal "Binder"'], matched: [], attached: ["url: x"] })).toBe('verified: journal "Binder" | attached (unchecked): url: x');
  });

  // A tiny in-memory stand-in for the Supabase query builder.
  const fakeSb = (tables: Record<string, Array<Record<string, unknown>>>) => ({
    from: (t: string) => {
      let rows = tables[t] ?? [];
      const q: Record<string, unknown> = {
        select: () => q, eq: (k: string, v: unknown) => { rows = rows.filter((r) => r[k] === v); return q; },
        gte: (k: string, v: string) => { rows = rows.filter((r) => String(r[k]) >= v); return q; },
        order: () => q, limit: () => q,
        maybeSingle: async () => ({ data: rows[0] ?? null }),
        then: (res: (v: unknown) => unknown) => res({ data: rows }),
      };
      return q;
    },
  });
  it("verifies a named journal entry that exists, belongs to the user and post-dates the quest", async () => {
    const sb = fakeSb({ journal_entries: [{ id: "j1", user_id: "u", title: "Binder night", content: "", created_at: "2026-12-15T12:00:00Z" }] });
    const r = await collectEvidence(sb, "u", { title: "Prepare binder", created_at: "2026-12-14T00:00:00Z" }, [{ type: "journal", ref: "j1" }]);
    expect(r.verified).toEqual(['journal "Binder night"']);
  });
  it("does not verify an entry older than the quest or someone else's", async () => {
    const sb = fakeSb({ journal_entries: [{ id: "j1", user_id: "u", title: "Old", content: "", created_at: "2026-12-01T00:00:00Z" }] });
    const old = await collectEvidence(sb, "u", { title: "Prepare binder", created_at: "2026-12-14T00:00:00Z" }, [{ type: "journal", ref: "j1" }]);
    expect(old.verified).toEqual([]);
    expect(old.attached[0]).toContain("not found or older");
    const other = await collectEvidence(sb, "someone-else", { title: "x", created_at: "2026-11-01T00:00:00Z" }, [{ type: "journal", ref: "j1" }]);
    expect(other.verified).toEqual([]);
  });
});
