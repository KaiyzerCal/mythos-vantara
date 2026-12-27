// mavis-balance-report — weekly report on whether the game is fair and whether life is moving with it.
// Reads the data, saves a "MAVIS Balance Report" note (so MAVIS can recall it) and sends a short Telegram summary.
// Read-only apart from that note. Service-role only; { dry_run: true } returns the report without writing or sending.

import { operatorServe } from "../_shared/guard.ts";
import { createClient } from "npm:@supabase/supabase-js@2.49.4";
import { isServiceRoleCaller } from "../_shared/auth.ts";
import { loadBalance } from "../_shared/balanceReportLoad.ts";
import { quietTelegram } from "../_shared/quiet.ts";
quietTelegram();

const json = (d: unknown, status = 200) => new Response(JSON.stringify(d), { status, headers: { "Content-Type": "application/json" } });
const NOTE_TITLE = "MAVIS Balance Report";

function render(r: Awaited<ReturnType<typeof loadBalance>>): string {
  const L: string[] = [`# ${NOTE_TITLE}`, `As of ${r.as_of}.`, ""];
  L.push("## What the game paid", `- ${r.xp.xp_7d} XP in 7 days, ${r.xp.xp_30d} XP in 30 days, across ${r.xp.active_days_30d} active days (${r.xp.xp_per_active_day} XP per active day).`);
  L.push(`- ${r.skills.trained_recently} of ${r.skills.general_skills} general skills moved in ${r.skills.window_days} days (${r.skills.share_trained}%).`);
  L.push(`- System dailies: ${r.system_dailies.issued} issued, ${r.system_dailies.completed} done, ${r.system_dailies.failed} missed, ${r.system_dailies.penalties} reset quests.`);
  L.push(`- Evidence: ${r.evidence.with_evidence} of ${r.evidence.completed_30d} completions carried proof.`, `- ${r.open_quests} open quests, ${r.stale_open} of them older than two weeks.`, "", "## Completion by difficulty (60 days)");
  for (const d of r.difficulty) L.push(`- ${d.difficulty}: ${d.completed} done, ${d.failed} failed, ${d.stale_open} stale${d.completion_rate !== null ? `, ${d.completion_rate}% completion` : ""}${d.median_hours_to_complete !== null ? `, median ${d.median_hours_to_complete}h to finish` : ""}`);
  L.push("", "## Outcomes");
  if (r.metrics.length === 0) L.push("- None set yet.");
  for (const m of r.metrics) L.push(`- ${m.name}: ${m.latest ?? "no reading"}${m.unit ? " " + m.unit : ""}${m.target != null ? ` (target ${m.target})` : ""}${m.change !== null ? `, change ${m.change > 0 ? "+" : ""}${m.change}` : ""}${m.stale ? " [stale]" : ""}`);
  L.push("", "## What needs attention");
  if (r.flags.length === 0) L.push("- Nothing flagged."); else for (const f of r.flags) L.push(`- ${f}`);
  return L.join("\n");
}

const serve = operatorServe();
serve(async (req) => {
  if (!isServiceRoleCaller(req)) return json({ error: "Unauthorized" }, 401);
  try {
    const dry = ((await req.json().catch(() => ({}))) as { dry_run?: boolean }).dry_run === true;
    const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
    let uid = Deno.env.get("TELEGRAM_OPERATOR_USER_ID") ?? null;
    if (!uid) {
      const { data } = await sb.from("quests").select("user_id").order("created_at", { ascending: false }).limit(1);
      uid = (data?.[0] as { user_id: string } | undefined)?.user_id ?? null;
    }
    if (!uid) return json({ error: "no operator found" }, 500);

    const report = await loadBalance(sb, uid);
    if (dry) return json({ ok: true, dry_run: true, report });

    const content = render(report);
    const { data: ex } = await sb.from("mavis_notes").select("id").eq("user_id", uid).eq("title", NOTE_TITLE).maybeSingle();
    const now = new Date().toISOString();
    if (ex?.id) await sb.from("mavis_notes").update({ content, updated_at: now }).eq("id", ex.id);
    else await sb.from("mavis_notes").insert({ user_id: uid, title: NOTE_TITLE, content, tags: ["system", "balance", "report"], updated_at: now });

    const token = Deno.env.get("TELEGRAM_BOT_TOKEN") ?? "";
    const chat = Deno.env.get("TELEGRAM_OPERATOR_CHAT_ID") ?? Deno.env.get("TELEGRAM_CHAT_ID") ?? "";
    let sent = false;
    if (token && chat) {
      const top = report.flags.slice(0, 3).map((f) => `• ${f}`).join("\n");
      const text = `Weekly balance report: ${report.xp.xp_7d} XP this week (${report.xp.active_days_14d} active days in 14).${top ? `\n\nNeeds attention:\n${top}` : "\n\nNothing flagged."}\n\nAsk MAVIS for the full report.`;
      const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chat_id: chat, text: text.slice(0, 3800) }), signal: AbortSignal.timeout(8000) }).catch(() => null);
      sent = !!r?.ok;
    }
    return json({ ok: true, flags: report.flags.length, sent });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[mavis-balance-report]", msg);
    return json({ error: msg }, 500);
  }
});
