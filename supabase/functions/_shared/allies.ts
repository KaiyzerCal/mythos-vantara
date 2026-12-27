export interface Ally { name: string; affinity: number | null; relationship?: string | null; updated_at: string }

/** The strongest bond nobody has touched in `days`, skipping the operator's own entry. */
export function fadingAlly(allies: Ally[], now: Date, self: string[], days = 14): (Ally & { quiet: number }) | null {
  const me = new Set(self.filter(Boolean).map((s) => s.trim().toLowerCase().split(" ")[0]));
  const stale = allies
    .filter((a) => !me.has(a.name.trim().toLowerCase().split(" ")[0]) && a.relationship !== "rival")
    .map((a) => ({ ...a, quiet: Math.floor((now.getTime() - Date.parse(a.updated_at)) / 86_400_000) }))
    .filter((a) => a.quiet >= days)
    .sort((a, b) => (b.affinity ?? 0) - (a.affinity ?? 0) || b.quiet - a.quiet);
  return stale[0] ?? null;
}
