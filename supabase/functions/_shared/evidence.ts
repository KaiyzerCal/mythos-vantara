// Evidence-backed completion. A quest completed with proof the System can check pays a bonus; self-reporting is never
// penalised (existing habits keep working). Proof is either named by the caller (a journal or vault entry id, confirmed to
// exist, belong to the operator and post-date the quest) or found automatically (a journal entry written since the quest
// began that clearly talks about it). Everything counted is written to the quest's decision log so it can be audited.
import { tokens } from "./abilityLinks.ts";

export const EVIDENCE_BONUS = 0.15;

export interface EvidenceItem { type: "journal" | "vault" | "note" | "url"; ref?: string; note?: string }
export interface EvidenceResult { verified: string[]; attached: string[]; matched: string[] }

export function applyEvidenceBonus(xp: number, verifiedCount: number): number {
  return verifiedCount > 0 ? Math.round(xp * (1 + EVIDENCE_BONUS)) : xp;
}

/** A journal entry "talks about" a quest when enough meaningful words overlap. Pure; used for automatic matching. */
export function entryMatchesQuest(questText: string, entryText: string, minOverlap = 3): boolean {
  const q = tokens(questText);
  let n = 0;
  for (const t of tokens(entryText)) if (q.has(t)) n++;
  return n >= minOverlap;
}

export function describeEvidence(r: EvidenceResult): string {
  const parts: string[] = [];
  if (r.verified.length) parts.push(`verified: ${r.verified.join("; ")}`);
  if (r.matched.length) parts.push(`matched: ${r.matched.join("; ")}`);
  if (r.attached.length) parts.push(`attached (unchecked): ${r.attached.join("; ")}`);
  return parts.join(" | ");
}

// deno-lint-ignore no-explicit-any
export async function collectEvidence(sb: any, userId: string, quest: { title: string; description?: string | null; created_at?: string | null }, items: EvidenceItem[]): Promise<EvidenceResult> {
  const out: EvidenceResult = { verified: [], attached: [], matched: [] };
  const since = quest.created_at ?? new Date(Date.now() - 7 * 86_400_000).toISOString();
  for (const it of items.slice(0, 5)) {
    if ((it.type === "journal" || it.type === "vault") && it.ref) {
      const table = it.type === "journal" ? "journal_entries" : "vault_entries";
      const { data } = await sb.from(table).select("id, title, created_at").eq("user_id", userId).eq("id", it.ref).maybeSingle();
      if (data && new Date(data.created_at) >= new Date(since)) out.verified.push(`${it.type} "${String(data.title ?? "").slice(0, 60)}"`);
      else out.attached.push(`${it.type} ${it.ref} (not found or older than the quest)`);
    } else if (it.note || it.ref) {
      out.attached.push(`${it.type}: ${String(it.note ?? it.ref).slice(0, 80)}`);
    }
  }
  // Automatic: a journal entry since the quest began that clearly talks about it.
  if (out.verified.length === 0) {
    const { data } = await sb.from("journal_entries").select("id, title, content, created_at").eq("user_id", userId).gte("created_at", since).order("created_at", { ascending: false }).limit(30);
    const qText = `${quest.title} ${quest.description ?? ""}`;
    for (const e of (data ?? []) as Array<{ title: string | null; content: string | null }>) {
      if (entryMatchesQuest(qText, `${e.title ?? ""} ${(e.content ?? "").slice(0, 2000)}`)) { out.matched.push(`journal "${String(e.title ?? "").slice(0, 60)}"`); break; }
    }
  }
  return out;
}
