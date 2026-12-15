// Reads the "MAVIS Capability Checkup" note that the weekly mavis-capability-checkup function saves. The note ends with a
// fenced JSON block holding the results; the text above it is for MAVIS and for people reading the note.

export type CheckupStatus = "verified" | "broken" | "unconfigured" | "unproven";
export interface CheckupResult { key: string; label: string; category: string; status: CheckupStatus; detail: string }
export interface Checkup { at: string; results: CheckupResult[] }

const STATUSES = new Set<CheckupStatus>(["verified", "broken", "unconfigured", "unproven"]);

export function parseCheckupNote(content: string | null | undefined): Checkup | null {
  const m = (content ?? "").match(/```json\n([\s\S]*?)\n```/);
  if (!m) return null;
  try {
    const j = JSON.parse(m[1]);
    const results = (Array.isArray(j.results) ? j.results : []).filter((r: CheckupResult) => r && typeof r.key === "string" && STATUSES.has(r.status));
    return typeof j.at === "string" && results.length > 0 ? { at: j.at, results } : null;
  } catch {
    return null;
  }
}

export const STATUS_ORDER: CheckupStatus[] = ["broken", "unconfigured", "unproven", "verified"];

export function countByStatus(results: CheckupResult[]): Record<CheckupStatus, number> {
  const c: Record<CheckupStatus, number> = { verified: 0, broken: 0, unconfigured: 0, unproven: 0 };
  for (const r of results) c[r.status]++;
  return c;
}

/** Categories with the most problems first, so what needs attention is on top. */
export function groupByCategory(results: CheckupResult[]): Array<{ category: string; items: CheckupResult[]; problems: number }> {
  const m = new Map<string, CheckupResult[]>();
  for (const r of results) m.set(r.category, [...(m.get(r.category) ?? []), r]);
  return [...m.entries()]
    .map(([category, items]) => ({
      category,
      items: [...items].sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) || a.label.localeCompare(b.label)),
      problems: items.filter((r) => r.status === "broken").length,
    }))
    .sort((a, b) => b.problems - a.problems || a.category.localeCompare(b.category));
}

export function daysSince(iso: string, now = Date.now()): number {
  return Math.max(0, Math.floor((now - new Date(iso).getTime()) / 86_400_000));
}
