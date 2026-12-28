// Every 30 minutes: look at new unread mail in the operator's Composio Gmail and speak up only for mail that
// needs them today, or from a contact they asked MAVIS to watch. Nothing is sent to anyone else.
import { operatorServe } from "../_shared/guard.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { isServiceRoleCaller } from "../_shared/auth.ts";
import { quietTelegram } from "../_shared/quiet.ts";
import { composioToolkits } from "../_shared/composio.ts";
import { gmailList } from "../_shared/googleViaComposio.ts";
import { aiComplete } from "../_shared/providers.ts";
import { alertText, arrivedSince, parsePicks, PICK_SYSTEM, pickPrompt, type NewEmail } from "../_shared/emailTrigger.ts";
quietTelegram();

const env = (name: string) => Deno.env.get(name) ?? "";
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });

async function telegram(text: string): Promise<boolean> {
  const chat_id = env("TELEGRAM_OPERATOR_CHAT_ID") || env("TELEGRAM_CHAT_ID");
  if (!chat_id || !env("TELEGRAM_BOT_TOKEN")) return false;
  const res = await fetch(`https://api.telegram.org/bot${env("TELEGRAM_BOT_TOKEN")}/sendMessage`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id, text }), signal: AbortSignal.timeout(8_000),
  });
  return res.ok;
}

async function check(uid: string, sb: ReturnType<typeof createClient>) {
  if (!(await composioToolkits(uid)).has("gmail")) return { checked: 0, alerted: 0, note: "Gmail is not connected" };

  const { data: sub } = await sb.from("mavis_trigger_subscriptions").select("enabled, last_checked_at")
    .eq("user_id", uid).eq("trigger_type", "new_email").maybeSingle();
  if (sub && !sub.enabled) return { checked: 0, alerted: 0, note: "Email trigger is off" };
  const started = new Date();
  // Never reach back more than an hour, so a restart does not replay old mail.
  const since = new Date(Math.max(Date.parse(sub?.last_checked_at ?? "") || 0, started.getTime() - (sub?.last_checked_at ? 3600_000 : 5 * 60_000)));
  const { emails } = await gmailList(uid, { max_results: 20 });
  const fresh: NewEmail[] = arrivedSince(emails, since);

  let alerted = 0;
  if (fresh.length) {
    const { data: watches } = await sb.from("mavis_email_watches").select("id, contact_email, contact_name, context")
      .eq("user_id", uid).eq("active", true);
    const watched = new Set<string>();
    for (const w of watches ?? []) {
      const hit = fresh.find((e) => e.from.toLowerCase().includes(String(w.contact_email).toLowerCase()));
      if (!hit) continue;
      watched.add(hit.id);
      if (await telegram(`📬 Reply from ${w.contact_name || w.contact_email}\n${hit.subject}${w.context ? `\nAbout: ${w.context}` : ""}`)) {
        await sb.from("mavis_email_watches").update({ active: false, triggered_at: started.toISOString() }).eq("id", w.id);
        alerted++;
      }
    }
    const rest = fresh.filter((e) => !watched.has(e.id));
    if (rest.length) {
      const { content } = await aiComplete({ system: PICK_SYSTEM, user: pickPrompt(rest), mode: "PRIME" });
      const picks = parsePicks(content, rest);
      if (picks.length && await telegram(alertText(picks))) {
        alerted += picks.length;
        await sb.from("mavis_trigger_log").insert({
          user_id: uid, trigger_types: ["new_email"], context_summary: picks.map((p) => p.email.subject).join("; ").slice(0, 1000),
          agent_response: picks.map((p) => p.why).join("; ").slice(0, 2000), actions_auto: 0, actions_queued: 0,
        });
      }
    }
  }

  // Only after a successful read and pick, so a failed run looks at the same mail again.
  await sb.from("mavis_trigger_subscriptions").upsert(
    { user_id: uid, trigger_type: "new_email", last_checked_at: started.toISOString() },
    { onConflict: "user_id,trigger_type" },
  );
  return { checked: fresh.length, alerted };
}

const serve = operatorServe();
serve(async (req) => {
  if (!isServiceRoleCaller(req)) return json({ error: "Unauthorized" }, 401);
  const sb = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
  const beat = async (status: "ok" | "error", error: string | null) => {
    const { error: failed } = await sb.from("mavis_function_health").upsert({
      function_name: "mavis-trigger-engine", last_completed_at: new Date().toISOString(), last_status: status,
      last_error: error, expected_interval_min: 30, updated_at: new Date().toISOString(),
    }, { onConflict: "function_name" });
    if (failed) console.warn("[trigger-engine] heartbeat failed:", failed.message);
  };
  try {
    const uid = env("MAVIS_OPERATOR_MAIN_ID") || env("TELEGRAM_OPERATOR_USER_ID");
    if (!uid) return json({ ok: false, error: "No operator id set" }, 500);
    const result = await check(uid, sb);
    await beat("ok", null);
    // The Oasis residents share this timer. A quiet or failed visit never fails the trigger run.
    await fetch(`${env("SUPABASE_URL")}/functions/v1/mavis-oasis`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${env("SUPABASE_SERVICE_ROLE_KEY")}` },
      body: JSON.stringify({ auto: true }),
      signal: AbortSignal.timeout(45_000),
    }).catch((e) => console.warn("[trigger-engine] oasis visit failed:", String(e)));
    return json({ ok: true, ...result });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await beat("error", message.slice(0, 500));
    return json({ ok: false, error: message }, 500);
  }
});
