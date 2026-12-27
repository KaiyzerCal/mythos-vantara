// Evening debrief: asks what got done. The reply goes to MAVIS like any Telegram message, which closes the quests
// (paying their XP), writes the journal and logs sleep or training.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { operatorServe } from "../_shared/guard.ts";
import { isServiceRoleCaller, resolveOperatorUid } from "../_shared/auth.ts";
import { buildRitual, debriefText, nyDate } from "../_shared/system.ts";
import { loadSystem } from "../_shared/systemLoad.ts";
import { remember } from "../_shared/thread.ts";

const serve = operatorServe();
serve(async (req) => {
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  if (!isServiceRoleCaller(req)) return json({ error: "Unauthorized" }, 401);
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  try {
    const uid = resolveOperatorUid(req);
    if (!uid) throw new Error("TELEGRAM_OPERATOR_USER_ID not set");
    const now = new Date();
    const data = await loadSystem(sb, uid, now);
    const ritual = buildRitual({ now, ...data, calendar: [] });
    const done = data.events.filter((e) => e.event_type === "quest_completed" && nyDate(new Date(e.created_at)) === nyDate(now)).length;
    const text = debriefText([...(ritual.gate ? [ritual.gate] : []), ...ritual.quests], done);

    const token = Deno.env.get("TELEGRAM_BOT_TOKEN"), chat = Deno.env.get("TELEGRAM_OPERATOR_CHAT_ID");
    if (!token || !chat) throw new Error("Telegram is not configured");
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chat, text }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Telegram refused the message (${res.status})`);
    await remember(sb, uid, "(evening debrief)", text);
    return json({ ok: true });
  } catch (err) {
    console.error("[evening-debrief]", err);
    return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
  }
});
