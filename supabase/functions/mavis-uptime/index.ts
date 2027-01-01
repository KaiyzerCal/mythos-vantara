// Sends the operator a Telegram message when the database stops answering, and again when it is back. Called by the
// Cloudflare worker in cloudflare/uptime-worker.js, which runs outside this database. Public on purpose: it needs no
// credential from the caller, checks the database itself, and only says what it finds.
const env = (n: string) => Deno.env.get(n) ?? "";

async function databaseUp(): Promise<boolean> {
  try {
    const res = await fetch(`${env("SUPABASE_URL")}/rest/v1/profiles?select=id&limit=1`, {
      headers: { apikey: env("SUPABASE_SERVICE_ROLE_KEY"), Authorization: `Bearer ${env("SUPABASE_SERVICE_ROLE_KEY")}` },
      signal: AbortSignal.timeout(15_000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

Deno.serve(async (req) => {
  const said = await req.json().then((b) => b?.state, () => null);
  const up = await databaseUp();
  // Only a report that matches what this function sees is passed on, so a stranger cannot raise a false alarm.
  if ((said === "down" && !up) || (said === "up" && up)) {
    const chat = env("TELEGRAM_OPERATOR_CHAT_ID") || env("TELEGRAM_CHAT_ID");
    const text = up
      ? "✅ Vantara's database is answering again."
      : "⚠️ Vantara's database has stopped answering, so sign-in may hang. Restart: Lovable > Cloud > Advanced settings.";
    const sent = await fetch(`https://api.telegram.org/bot${env("TELEGRAM_BOT_TOKEN")}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chat, text }),
      signal: AbortSignal.timeout(10_000),
    });
    return Response.json({ up, sent: sent.ok });
  }
  return Response.json({ up, sent: false });
});
