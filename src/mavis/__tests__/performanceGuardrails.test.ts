import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

// Tables whose rows carry a 1,536-number `embedding` (~19 KB as JSON per row). Reading them with `select("*")` ships the
// embedding to the browser, which nothing renders: it made the Quests tab and every chat start slow (2026-11).
// To add a table here, check `information_schema.columns` for an `embedding` column. Reads must name their columns.
const EMBEDDING_TABLES = [
  "mavis_memory", "skills", "mavis_council_memory", "quests", "persona_memories", "vault_entries", "mavis_notes",
  "journal_entries", "mavis_agent_memories", "mavis_predictions", "mavis_relationship_health", "chat_attachments",
  "mavis_user_model", "mavis_persona_memory", "mavis_documents", "mavis_entities", "meeting_notes", "notebooks",
  "notebook_sources", "mavis_playbooks", "mavis_leads", "mavis_calls", "receptionist_calls", "mavis_insights",
  "mavis_plans", "mavis_telos", "mavis_narrative", "mavis_user_profile",
];

// Existing reads on small, page-local tables that predate this rule. They cost little today; do not add to this list,
// fix the read instead. Remove an entry when you fix it.
const KNOWN_LEGACY = new Set([
  "src/pages/LeadGenPage.tsx", "src/pages/BehavioralModelPage.tsx", "src/pages/NotebookPage.tsx",
  "src/pages/PlaybooksPage.tsx", "src/pages/MeetingNotesPage.tsx", "src/pages/PhoneCallsPage.tsx",
  "src/pages/ReceptionistPage.tsx", "src/pages/AnalyticsPage.tsx",
]);

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return n === "__tests__" || n === "node_modules" ? [] : files(p);
    return /\.(ts|tsx)$/.test(n) && !n.endsWith("types.ts") ? [p] : [];
  });
}

describe("performance guardrails", () => {
  it("never reads an embedding table with select(\"*\") (head/count queries are fine)", () => {
    const offenders: string[] = [];
    for (const f of files("src")) {
      if (KNOWN_LEGACY.has(f)) continue;
      const src = readFileSync(f, "utf8");
      for (const m of src.matchAll(/\.from\(\s*["'`](\w+)["'`]\s*\)([\s\S]{0,260}?)(?=;|\n\s*\n)/g)) {
        if (!EMBEDDING_TABLES.includes(m[1])) continue;
        const sel = m[2].match(/\.select\(([^)]*)\)/);
        if (!sel) continue; // insert/update/delete without a returning select
        const arg = sel[1].trim();
        const star = arg === "" || /^["'`]\*["'`]\s*$/.test(arg) || (/^["'`]\*["'`]\s*,/.test(arg) && !/head:\s*true/.test(arg));
        if (star) offenders.push(`${f}:${src.slice(0, m.index).split("\n").length} ${m[1]}`);
      }
    }
    expect(offenders, `Name the columns instead of "*" (embedding is ~19 KB/row):\n${offenders.join("\n")}`).toEqual([]);
  });

  it("keeps the app shell free of the heavy chat and voice modules", () => {
    const app = readFileSync("src/App.tsx", "utf8");
    const voice = readFileSync("src/contexts/VoiceContext.tsx", "utf8");
    expect(app).not.toMatch(/^import .*MavisPageControl/m);
    expect(voice).not.toMatch(/^import .*MavisRealtimeVoice/m);
  });
});
