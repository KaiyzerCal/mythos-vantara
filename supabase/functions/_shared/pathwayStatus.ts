// A short, always-included line per Beyonder pathway: which sequence the operator is on and how far into it.
//
// Why: the chat prompt trims the Beyonder tree to what the operator's message mentions (the full tree is ~1,300 rows), so a
// pathway that was not named showed up as just its name. MAVIS then said she could not see where it stood, while the
// Sefirot tree on the character tab showed Sequence 8. This block costs about 30 short lines and removes that blind spot.
// "Current sequence" is the same rule the tree uses: the end of the unbroken run of unlocked sequences from Seq.9.
import { frontierSequence } from "./sefirot.ts";

// deno-lint-ignore no-explicit-any
type Row = any;

export function formatPathwayStatus(beyonderSkills: Row[]): string {
  const roots = beyonderSkills.filter((s) => !s.parent_skill_id)
    .sort((a, b) => Number(!!b.is_sovereign_trunk) - Number(!!a.is_sovereign_trunk) || String(a.name).localeCompare(String(b.name)));
  if (roots.length === 0) return "";
  const lines = roots.map((root) => {
    const seqs = beyonderSkills.filter((s) => s.parent_skill_id === root.id);
    const cur = frontierSequence(seqs);
    const tag = root.is_sovereign_trunk ? " (trunk)" : "";
    if (!cur) return `  • ${root.name}${tag} — no sequence unlocked`;
    const pct = Number(cur.proficiency ?? 0);
    return `  • ${root.name}${tag} — Seq.${10 - Number(cur.tier ?? 0)} ${cur.name} ${pct}%${pct >= 100 ? " (full: ready for its Ascension Ritual)" : ""}`;
  });
  return `  PATHWAY STATUS (live; the current sequence of every pathway, the same rule as the Sefirot tree):\n${lines.join("\n")}`;
}
