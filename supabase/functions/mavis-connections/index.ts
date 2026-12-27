// Status of every outside connection, for the Connections page. Read-only; returns no key values.
import { operatorServe } from "../_shared/guard.ts";
import { resolveOperatorUid } from "../_shared/auth.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { composioBroken, composioToolkits } from "../_shared/composio.ts";
import { composioConnections, keyedConnections, LOVABLE_SECRETS, type Connection } from "../_shared/connections.ts";

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type" };
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { ...cors, "Content-Type": "application/json" } });
const env = (name: string) => Deno.env.get(name) ?? "";
const CRM_BASE = "appP0GQlIt2yPaQnn";

const get = (url: string, headers: Record<string, string> = {}) => fetch(url, { headers, signal: AbortSignal.timeout(12_000) });

/** Ask the service itself whether the saved key works. */
async function live(id: string, name: string, key: string, url: string, call: () => Promise<Response>, fixUrl: string): Promise<Connection> {
  const base = { id, name, group: "Core" };
  const fix = { link: { url: fixUrl, label: "Get a new key" }, steps: `Save it as ${key} in Lovable under Cloud, Secrets.` };
  if (!env(key)) return { ...base, state: "setup", detail: "No key saved", ...fix };
  try {
    const res = await call();
    if (res.ok) return { ...base, state: "ok", detail: "Key works" };
    if (res.status === 401 || res.status === 403) return { ...base, state: "fix", detail: "The key was refused", ...fix };
    return { ...base, state: "saved", detail: `Could not check right now (HTTP ${res.status})` };
  } catch {
    return { ...base, state: "saved", detail: `Could not reach ${url} to check` };
  }
}

async function airtable(): Promise<Connection> {
  const tokens = "https://airtable.com/create/tokens";
  const base = { id: "airtable-crm", name: "Airtable CRM", group: "Business", link: { url: tokens, label: "Edit the token" } };
  if (!env("AIRTABLE_API_KEY")) return { ...base, state: "setup", detail: "No key saved", steps: "Create a token, then save it as AIRTABLE_API_KEY in Lovable." };
  try {
    const res = await get("https://api.airtable.com/v0/meta/bases", { Authorization: `Bearer ${env("AIRTABLE_API_KEY")}` });
    if (!res.ok) return { ...base, state: "fix", detail: "The Airtable key was refused" };
    const bases = ((await res.json()).bases ?? []) as Array<{ id: string }>;
    if (bases.some((b) => b.id === CRM_BASE)) return { id: base.id, name: base.name, group: base.group, state: "ok", detail: "Your CRM base is visible" };
    return { ...base, state: "fix", detail: "The token cannot see your CRM base", steps: "Edit the token, add the base \"BioneerXBlueprint Leads\" and save." };
  } catch {
    return { ...base, state: "saved", detail: "Could not check Airtable right now" };
  }
}

const serve = operatorServe();
serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  try {
    const sb = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"));
    const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
    const uid = resolveOperatorUid(req) ?? (await sb.auth.getUser(token)).data?.user?.id;
    if (!uid) return json({ error: "Unauthorized" }, 401);

    let signIns: Connection[] = [];
    let note = "";
    try {
      const lapsed = await composioBroken(uid);
      const active = await composioToolkits(uid);
      const { data: profile } = await sb.from("profiles").select("composio_enabled").eq("id", uid).maybeSingle();
      if (!env("COMPOSIO_API_KEY")) note = "Sign-ins need a COMPOSIO_API_KEY saved in Lovable.";
      else if (!profile?.composio_enabled) note = "Sign-ins are switched off. Turn them on in System Settings, Integrations.";
      signIns = composioConnections(active, lapsed);
    } catch (e) {
      note = `Could not check sign-ins: ${e instanceof Error ? e.message : String(e)}`;
    }

    const bearer = (key: string) => ({ Authorization: `Bearer ${env(key)}` });
    const checked = await Promise.all([
      live("openai", "OpenAI", "OPENAI_API_KEY", "OpenAI", () => get("https://api.openai.com/v1/models", bearer("OPENAI_API_KEY")), "https://platform.openai.com/api-keys"),
      live("anthropic", "Claude (Anthropic)", "ANTHROPIC_API_KEY", "Anthropic", () => get("https://api.anthropic.com/v1/models", { "x-api-key": env("ANTHROPIC_API_KEY"), "anthropic-version": "2023-06-01" }), "https://console.anthropic.com/settings/keys"),
      live("gemini", "Gemini", "GEMINI_API_KEY", "Google", () => get("https://generativelanguage.googleapis.com/v1beta/models", { "x-goog-api-key": env("GEMINI_API_KEY") }), "https://aistudio.google.com/apikey"),
      live("telegram", "Telegram bot", "TELEGRAM_BOT_TOKEN", "Telegram", () => get(`https://api.telegram.org/bot${env("TELEGRAM_BOT_TOKEN")}/getMe`), "https://t.me/BotFather"),
      live("cloudflare", "Website publishing (Cloudflare)", "CLOUDFLARE_API_TOKEN", "Cloudflare", () => get(`https://api.cloudflare.com/client/v4/accounts/${env("CLOUDFLARE_ACCOUNT_ID")}/pages/projects`, bearer("CLOUDFLARE_API_TOKEN")), "https://dash.cloudflare.com/profile/api-tokens"),
      airtable(),
    ]);

    const { data: phone } = await sb.from("health_metrics").select("date").eq("user_id", uid).eq("source", "phone").order("date", { ascending: false }).limit(1);
    const health: Connection = phone?.[0]
      ? { id: "phone", name: "Phone health (sleep and training)", group: "Core", state: "ok", detail: `Last received ${phone[0].date}` }
      : {
        id: "phone", name: "Phone health (sleep and training)", group: "Core", state: "setup", detail: "Nothing received yet",
        link: { url: "/api-keys", label: "Create a key" },
        steps: `Create a key with only "Phone health". In iPhone Shortcuts, ask for sleep_hours and workout_minutes, then "Get Contents of URL": ${env("SUPABASE_URL")}/functions/v1/mavis-health-ingest, method POST, header x-mavis-api-key. Or use Quick log instead.`,
      };

    return json({ connections: [...signIns, health, ...checked, ...keyedConnections((n) => !!env(n))], note, secrets_url: LOVABLE_SECRETS });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
