// mavis-skill-neglect — weekly nudge about skills nothing is training.
// With over a thousand skills, some get forgotten. Once a week this lists the ones with no open quest and no recent
// progress (most progress at risk first) and offers to turn them into quests. Read-only; sends one Telegram message.

import { operatorServe } from "../_shared/guard.ts";
import { createClient } from "npm:@supabase/supabase-js@2.49.4";
import { isServiceRoleCaller } from "../_shared/auth.ts";
import { loadNeglected } from "../_shared/skillCoverageLoad.ts";
import { quietTelegram } from "../_shared/quiet.ts";
quietTelegram();

const json = (d: unknown, status = 200) => new Response(JSON.stringify(d), { status, headers: { "Content-Type": "application/json" } });

const serve = operatorServe();
serve(async (req) => {
  if (!isServiceRoleCaller(req)) return json({ error: "Unauthorized" }, 401);
  try {
    const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
    let uid = Deno.env.get("TELEGRAM_OPERATOR_USER_ID") ?? null;
    if (!uid) {
      const { data } = await sb.from("quests").select("user_id").order("created_at", { ascending: false }).limit(1);
      uid = (data?.[0] as { user_id: string } | undefined)?.user_id ?? null;
    }
    if (!uid) return json({ error: "no operator found" }, 500);

    const cov = await loadNeglected(sb, uid, 21);
    if (cov.total === 0) return json({ ok: true, total: 0, sent: false });

    const top = cov.groups.slice(0, 4).map((g) => `${g.group} (${g.count}): ${g.skills.slice(0, 3).map((s) => s.split(" (")[0]).join(", ")}`);
    const text = `Skills nothing is training: ${cov.total} with no open quest and 21+ days idle.\n\n${top.join("\n")}\n\nAsk MAVIS "what am I neglecting" to see them all, or "create quests for my neglected skills" and I'll build them.`;
    const token = Deno.env.get("TELEGRAM_BOT_TOKEN") ?? "";
    const chat = Deno.env.get("TELEGRAM_OPERATOR_CHAT_ID") ?? Deno.env.get("TELEGRAM_CHAT_ID") ?? "";
    let sent = false;
    if (token && chat) {
      const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: chat, text: text.slice(0, 3800) }), signal: AbortSignal.timeout(8000),
      }).catch(() => null);
      sent = !!r?.ok;
    }
    return json({ ok: true, total: cov.total, sent, preview: text });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[mavis-skill-neglect]", msg);
    return json({ error: msg }, 500);
  }
});
