// The interruption filter. A function that messages the operator on its own initiative calls quietTelegram() once;
// its Telegram messages to the operator then go through quietRules. Replies and messages to other people never pass
// through here. Held messages are logged to notification_log and listed in the morning brief. Any error sends.
import { fingerprint, verdict } from "./quietRules.ts";

let installed = false;

export function quietTelegram({ urgent = false } = {}) {
  if (installed) return;
  installed = true;
  const send = globalThis.fetch.bind(globalThis);
  const env = (name: string) => Deno.env.get(name) ?? "";

  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!/^https:\/\/api\.telegram\.org\/bot[^/]+\/sendMessage/.test(url) || typeof init?.body !== "string") return send(input, init);
    try {
      const { chat_id, text } = JSON.parse(init.body);
      const mine = [env("TELEGRAM_OPERATOR_CHAT_ID"), env("TELEGRAM_CHAT_ID")].filter(Boolean);
      const userId = [env("MAVIS_OPERATOR_MAIN_ID"), env("TELEGRAM_OPERATOR_USER_ID")].find((id) => /^[0-9a-f-]{36}$/i.test(id));
      if (!userId || !mine.includes(String(chat_id)) || typeof text !== "string") return send(input, init);

      const table = `${env("SUPABASE_URL")}/rest/v1/notification_log`;
      const auth = { apikey: env("SUPABASE_SERVICE_ROLE_KEY"), Authorization: `Bearer ${env("SUPABASE_SERVICE_ROLE_KEY")}`, "Content-Type": "application/json" };
      const since = new Date(Date.now() - 20 * 3600_000).toISOString();
      const res = await send(`${table}?select=type,title,sent_at&user_id=eq.${userId}&type=in.(telegram_sent,telegram_held)&sent_at=gte.${since}`,
        { headers: auth, signal: AbortSignal.timeout(5000) });
      if (!res.ok) return send(input, init);
      const call = verdict(text, await res.json(), new Date(), urgent);
      if (call === "drop") return held();

      const log = () => send(table, {
        method: "POST", headers: auth, signal: AbortSignal.timeout(5000),
        body: JSON.stringify({ user_id: userId, type: call === "send" ? "telegram_sent" : "telegram_held", title: fingerprint(text), body: text.slice(0, 2000), sent_at: new Date().toISOString() }),
      });
      if (call === "hold") return (await log()).ok ? held() : send(input, init);
      const out = await send(input, init);
      if (out.ok) await log().catch(() => {});
      return out;
    } catch {
      return send(input, init);
    }
  };
}

// Callers treat a held message as handled, so they do not retry it.
const held = () => new Response(JSON.stringify({ ok: true, result: { message_id: 0 } }), { headers: { "Content-Type": "application/json" } });
