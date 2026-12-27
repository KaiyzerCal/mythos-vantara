// mavis-capability-checkup — what MAVIS can actually do right now, measured instead of claimed.
//
// Runs weekly (and on demand, service-role only). Every probe is READ-ONLY and cheap: it validates a key against the
// provider's model/profile listing, asks the internet agent for its channel health, reads the connected Composio
// accounts, or checks that a secret exists. Nothing is sent, posted, bought or generated.
//
// Each probe ends in one of four statuses:
//   verified      — a live call just succeeded
//   broken        — configured, but the live call failed (the detail says how)
//   unconfigured  — the key or connection that is needed is not there
//   unproven      — a key exists but there is no safe read-only way to test it, so it is NOT claimed to work
//
// The result is saved as a note (so MAVIS can recall it) and read back through the get_capabilities action, so MAVIS
// answers "can you do X?" from this table instead of from its prompt.

import { operatorServe } from "../_shared/guard.ts";
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.49.4";
import { isServiceRoleCaller, resolveOperatorUid } from "../_shared/auth.ts";
import { composioToolkits } from "../_shared/composio.ts";
import { getTavilyKey } from "../_shared/tavilyKey.ts";
import { buildRealtimeSessionBody, mintRealtimeSecret, DEFAULT_REALTIME_MODEL } from "../_shared/realtimeSession.ts";
import { toOpenAIRealtimeTools } from "../_shared/voiceTools.ts";
import { MODELS, type ModelProvider } from "../_shared/modelRegistry.ts";
import { compareToRegistry } from "../_shared/modelCurrency.ts";
import { BACKUP_NOTE_TITLE, BACKUP_STALE_HOURS, backupAgeHours } from "../_shared/backupPlan.ts";
import { quietTelegram } from "../_shared/quiet.ts";
quietTelegram();

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const BOT_TOKEN = Deno.env.get("TELEGRAM_BOT_TOKEN") ?? "";
const CHAT_ID = Deno.env.get("TELEGRAM_CHAT_ID") ?? Deno.env.get("TELEGRAM_OPERATOR_CHAT_ID") ?? "";
const NOTE_TITLE = "MAVIS Capability Checkup";

type Status = "verified" | "broken" | "unconfigured" | "unproven";
interface Result { key: string; label: string; category: string; status: Status; detail: string }

const env = (...names: string[]) => { for (const n of names) { const v = Deno.env.get(n); if (v && v.trim()) return v.trim(); } return ""; };
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
const ok = (key: string, label: string, category: string, detail: string): Result => ({ key, label, category, status: "verified", detail });
const bad = (key: string, label: string, category: string, detail: string): Result => ({ key, label, category, status: "broken", detail });
const none = (key: string, label: string, category: string, detail: string): Result => ({ key, label, category, status: "unconfigured", detail });
const maybe = (key: string, label: string, category: string, detail: string): Result => ({ key, label, category, status: "unproven", detail });

async function get(url: string, headers: Record<string, string> = {}): Promise<{ ok: boolean; status: number; body: any }> {
  try {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(8000) });
    let body: any = null;
    try { body = await res.json(); } catch { /* not JSON */ }
    return { ok: res.ok, status: res.status, body };
  } catch (e) {
    return { ok: false, status: 0, body: { error: e instanceof Error ? e.message : String(e) } };
  }
}

// ── Probes ───────────────────────────────────────────────────────────────────

// The provider's own words for why it said no (for example "API key expired" or "service disabled"), trimmed. Never includes the key.
function providerReason(body: any): string {
  const msg = body?.error?.message ?? body?.error?.status ?? (typeof body?.error === "string" ? body.error : "") ?? "";
  const clean = String(msg).replace(/key=[A-Za-z0-9_-]+/g, "key=…").replace(/\s+/g, " ").trim().slice(0, 160);
  return clean ? `: ${clean}` : "";
}

async function modelProvider(key: string, label: string, url: string, headers: Record<string, string>, secret: string): Promise<Result[]> {
  if (!secret) return [none(key, label, "AI providers", "no API key set")];
  const r = await get(url, headers);
  return [r.ok ? ok(key, label, "AI providers", "key accepted") : bad(key, label, "AI providers", `provider answered ${r.status || "no response"}${r.status === 401 || r.status === 403 ? " (key rejected)" : ""}${providerReason(r.body)}`)];
}

// ── Model currency ─────────────────────────────────────────────────────
// Is every model we rely on still offered, and does each preferred Claude model answer with the app's own request shape?
// Listing models costs nothing; the Claude calls ask for one output token each.

async function modelCurrency(keys: { anth: string; openai: string; gem: string; xai: string }): Promise<Result[]> {
  const out: Result[] = [];
  const lists: Array<[ModelProvider, string, string, () => Promise<{ ok: boolean; status: number; body: any }>, (b: any) => string[]]> = [
    ["claude", "Claude", keys.anth, () => get("https://api.anthropic.com/v1/models?limit=100", { "x-api-key": keys.anth, "anthropic-version": "2023-06-01" }), (b) => (b?.data ?? []).map((m: { id: string }) => m.id)],
    ["openai", "OpenAI", keys.openai, () => get("https://api.openai.com/v1/models", { Authorization: `Bearer ${keys.openai}` }), (b) => (b?.data ?? []).map((m: { id: string }) => m.id)],
    ["gemini", "Gemini", keys.gem, () => get(`https://generativelanguage.googleapis.com/v1beta/models?pageSize=200&key=${keys.gem}`), (b) => (b?.models ?? []).map((m: { name: string }) => m.name)],
    ["grok", "Grok", keys.xai, () => get("https://api.x.ai/v1/models", { Authorization: `Bearer ${keys.xai}` }), (b) => (b?.data ?? []).map((m: { id: string }) => m.id)],
  ];
  await Promise.all(lists.map(async ([provider, name, secret, list, pick]) => {
    if (!secret) return; // the provider's own probe already says "no key"
    const key = `models_${provider}`; const label = `${name} models`;
    const r = await list();
    if (!r.ok) { out.push(maybe(key, label, "AI providers", `could not list models (HTTP ${r.status || "no response"}), so model currency is not checked`)); return; }
    const cur = compareToRegistry(provider, pick(r.body));
    const hint = cur.newer.length ? ` Also offered, not in our list yet (review): ${cur.newer.join(", ")}.` : "";
    const preferred = cur.missing.filter((m) => m.preferred);
    if (preferred.length) {
      out.push(bad(key, label, "AI providers", `preferred ${preferred.map((m) => `${m.model} (${m.role})`).join(", ")} is not offered to this key; calls fall back to the backup.${hint}`));
    } else if (cur.missing.length) {
      out.push(maybe(key, label, "AI providers", `backup ${cur.missing.map((m) => `${m.model} (${m.role})`).join(", ")} is no longer offered, so one fallback is gone.${hint}`));
    } else {
      out.push(ok(key, label, "AI providers", `all models in our list are offered (${cur.total} listed).${hint}`));
    }
  }));
  if (keys.anth) {
    const preferred = (Object.entries(MODELS.claude) as Array<[string, readonly string[]]>).map(([role, l]) => [role, l[0]] as const);
    const live = await Promise.all(preferred.map(async ([role, model]) => {
      try {
        const res = await fetch("https://api.anthropic.com/v1/messages", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-api-key": keys.anth, "anthropic-version": "2023-06-01", "anthropic-beta": "prompt-caching-2024-07-31" },
          body: JSON.stringify({ model, max_tokens: 1, system: "ping", messages: [{ role: "user", content: "ping" }] }),
          signal: AbortSignal.timeout(20_000),
        });
        return res.ok ? null : `${model} (${role}) answered ${res.status}: ${(await res.text()).slice(0, 110)}`;
      } catch (e) { return `${model} (${role}) did not answer: ${e instanceof Error ? e.message : String(e)}`; }
    }));
    const failed = live.filter((x): x is string => !!x);
    out.push(failed.length
      ? bad("claude_live", "Preferred Claude models answer", "AI providers", failed.join(" | "))
      : ok("claude_live", "Preferred Claude models answer", "AI providers", `${preferred.map(([, m]) => m).join(", ")} each answered a one-token request with the app's request shape. The thinking setting is not tested here`));
  }
  return out;
}

async function openaiAndVoice(): Promise<Result[]> {
  const secret = env("OPENAI_API_KEY", "OPENAI_API");
  if (!secret) return [none("openai", "OpenAI", "AI providers", "no API key set"), none("voice_realtime", "Realtime voice", "Voice", "needs the OpenAI key")];
  const r = await get("https://api.openai.com/v1/models", { Authorization: `Bearer ${secret}` });
  if (!r.ok) return [bad("openai", "OpenAI", "AI providers", `provider answered ${r.status || "no response"}`), bad("voice_realtime", "Realtime voice", "Voice", "cannot reach OpenAI to check the voice model")];
  const ids: string[] = (r.body?.data ?? []).map((m: { id: string }) => m.id);
  const realtime = ids.filter((i) => /realtime/i.test(i) && !/transcribe|mini-tts/i.test(i)).sort();
  const want = env("OPENAI_REALTIME_MODEL") || DEFAULT_REALTIME_MODEL;
  let voice: Result;
  if (!ids.includes(want)) {
    voice = bad("voice_realtime", "Realtime voice", "Voice", `configured model ${want} is NOT offered to this key. Offered: ${realtime.slice(0, 8).join(", ") || "none"}. Set OPENAI_REALTIME_MODEL to one of these`);
  } else {
    // Mint a real session with the app's own settings and tools. An ephemeral key costs nothing until it is used.
    const m = await mintRealtimeSecret(secret, buildRealtimeSessionBody({ model: want, instructions: "capability checkup", tools: toOpenAIRealtimeTools() }));
    voice = m.ok
      ? ok("voice_realtime", "Realtime voice", "Voice", `model ${want}: a voice session with the app's real tools was created. The browser connection itself is not tested here`)
      : bad("voice_realtime", "Realtime voice", "Voice", `model ${want} is offered but creating a session failed (HTTP ${m.status}): ${m.error ?? ""}`);
  }
  return [ok("openai", "OpenAI", "AI providers", "key accepted"), voice];
}

async function researchChannels(): Promise<Result[]> {
  const out: Result[] = [];
  try {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/mavis-agent-reach`, {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${SERVICE_KEY}` },
      body: JSON.stringify({ action: "channel_health" }), signal: AbortSignal.timeout(30_000),
    });
    const body = await res.json();
    for (const c of (body?.channels ?? []) as Array<{ name: string; label: string; ok: boolean }>) {
      out.push(c.ok ? ok(`research_${c.name}`, c.label, "Research & web", "responded") : bad(`research_${c.name}`, c.label, "Research & web", c.name === "exa" ? "not responding (needs EXA_API_KEY)" : c.name === "searxng" ? "not responding (needs SEARXNG_URL)" : "not responding"));
    }
    if (out.length === 0) out.push(bad("research_agent", "Internet agent", "Research & web", `no channel report (HTTP ${res.status})`));
  } catch (e) {
    out.push(bad("research_agent", "Internet agent", "Research & web", e instanceof Error ? e.message : String(e)));
  }
  out.push(getTavilyKey() ? maybe("research_tavily", "Tavily search", "Research & web", "key present; not tested because each test uses search credits") : none("research_tavily", "Tavily search", "Research & web", "no Tavily key set"));
  return out;
}

async function connectedApps(uid: string): Promise<Result[]> {
  const want: Array<[string, string]> = [["gmail", "Gmail"], ["googlecalendar", "Google Calendar"], ["googledrive", "Google Drive"], ["googledocs", "Google Docs"],
    ["googlesheets", "Google Sheets"], ["googletasks", "Google Tasks"], ["notion", "Notion"]];
  if (!env("COMPOSIO_API_KEY")) return want.map(([k, l]) => none(`app_${k}`, l, "Connected apps", "Composio is not set up on the backend"));
  const have = await composioToolkits(uid);
  if (have.size === 0) return want.map(([k, l]) => none(`app_${k}`, l, "Connected apps", "no active Composio connection (Composio may be off in settings)"));
  return want.map(([k, l]) => have.has(k) ? ok(`app_${k}`, l, "Connected apps", "active connection") : none(`app_${k}`, l, "Connected apps", "not connected; authorize it in Composio"));
}

async function backupProbe(sb: SupabaseClient, uid: string): Promise<Result[]> {
  const { data } = await sb.from("mavis_notes").select("content").eq("user_id", uid).eq("title", BACKUP_NOTE_TITLE).maybeSingle();
  const m = String(data?.content ?? "").match(/```json\n([\s\S]*?)\n```/);
  if (!m) return [none("backup", "Nightly backup to Drive", "Core", "no backup has run yet")];
  try {
    const j = JSON.parse(m[1]) as { ok?: boolean; finished_at?: string; files?: number; failures?: string[] };
    const age = backupAgeHours(j.finished_at);
    if (!j.ok) return [bad("backup", "Nightly backup to Drive", "Core", `last run failed: ${(j.failures ?? []).join("; ").slice(0, 160) || "unknown"}`)];
    if (age === null || age > BACKUP_STALE_HOURS) return [bad("backup", "Nightly backup to Drive", "Core", `last good backup is ${age ?? "?"} hours old`)];
    return [ok("backup", "Nightly backup to Drive", "Core", `${j.files} files written ${age}h ago`)];
  } catch { return [bad("backup", "Nightly backup to Drive", "Core", "status note unreadable")]; }
}

async function coreData(sb: SupabaseClient, uid: string): Promise<Result[]> {
  const out: Result[] = [];
  const { count, error } = await sb.from("skills").select("*", { count: "exact", head: true }).eq("user_id", uid);
  out.push(...await backupProbe(sb, uid));
  out.push(error ? bad("data_skills", "Skills and quests data", "Core", error.message) : ok("data_skills", "Skills and quests data", "Core", `${count} skills readable`));
  try {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/mavis-actions`, {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${SERVICE_KEY}` },
      body: JSON.stringify({ userId: uid, actions: [{ type: "get_progress_summary", params: {} }] }), signal: AbortSignal.timeout(30_000),
    });
    const body = await res.json();
    out.push(body?.results?.[0]?.success ? ok("core_actions", "Quest and skill actions", "Core", "live progress read succeeded") : bad("core_actions", "Quest and skill actions", "Core", String(body?.results?.[0]?.error ?? body?.error ?? `HTTP ${res.status}`)));
  } catch (e) {
    out.push(bad("core_actions", "Quest and skill actions", "Core", e instanceof Error ? e.message : String(e)));
  }
  return out;
}

// Keys with no safe read-only test: present means "unproven", absent means "unconfigured". Never claimed to work.
const KEY_ONLY: Array<[string, string, string, string[]]> = [
  ["heygen", "HeyGen avatar video", "Media generation", ["HEYGEN_API_KEY"]], ["fal", "fal image/video", "Media generation", ["FAL_API_KEY"]],
  ["modelslab", "ModelsLab images", "Media generation", ["MODELSLAB_API_KEY"]], ["vapi", "Vapi phone calls", "Communication", ["VAPI_API_KEY"]],
  ["twilio", "Twilio SMS and calls", "Communication", ["TWILIO_AUTH_TOKEN"]], ["resend", "Resend email", "Communication", ["RESEND_API_KEY"]],
  ["slack", "Slack", "Communication", ["SLACK_BOT_TOKEN"]], ["twitter", "X / Twitter posting", "Social media", ["TWITTER_API_KEY", "TWITTER_NORA_ACCESS_TOKEN"]],
  ["gumroad", "Gumroad", "Finance", ["GUMROAD_ACCESS_TOKEN"]], ["stripe", "Stripe", "Finance", ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"]],
  ["firecrawl", "Firecrawl web scraping", "Research & web", ["FIRECRAWL_API_KEY"]], ["apify", "Apify actors", "Research & web", ["APIFY_API_KEY"]],
  ["youtube_key", "YouTube Data API", "Research & web", ["YOUTUBE_API_KEY"]], ["github", "GitHub token", "Dev & code", ["GITHUB_TOKEN"]],
];

async function allProbes(sb: SupabaseClient, uid: string): Promise<Result[]> {
  const gem = env("GEMINI_API_KEY", "GOOGLE_AI_API_KEY", "GOOGLE_API_KEY");
  const grp = env("GROQ_API_KEY");
  const xai = env("XAI_API_KEY", "GROK_API_KEY", "X_AI_API_KEY");
  const anth = env("ANTHROPIC_API_KEY");
  const tg = BOT_TOKEN;
  const eleven = env("ELEVENLABS_API_KEY");
  const groups = await Promise.all([
    openaiAndVoice(),
    modelCurrency({ anth, openai: env("OPENAI_API_KEY", "OPENAI_API"), gem, xai }),
    modelProvider("anthropic", "Anthropic Claude", "https://api.anthropic.com/v1/models", { "x-api-key": anth, "anthropic-version": "2023-06-01" }, anth),
    modelProvider("gemini", "Google Gemini (also reads video)", `https://generativelanguage.googleapis.com/v1beta/models?pageSize=1&key=${gem}`, {}, gem),
    modelProvider("groq", "Groq", "https://api.groq.com/openai/v1/models", { Authorization: `Bearer ${grp}` }, grp),
    modelProvider("xai", "xAI Grok", "https://api.x.ai/v1/models", { Authorization: `Bearer ${xai}` }, xai),
    (async () => {
      if (!tg) return [none("telegram", "Telegram bot", "Channels", "no bot token set")];
      const r = await get(`https://api.telegram.org/bot${tg}/getMe`);
      return [r.ok ? ok("telegram", "Telegram bot", "Channels", `bot @${r.body?.result?.username ?? "?"} is reachable`) : bad("telegram", "Telegram bot", "Channels", `Telegram answered ${r.status || "no response"}`)];
    })(),
    (async () => {
      if (!eleven) return [none("elevenlabs", "ElevenLabs voices", "Voice", "no API key set")];
      const r = await get("https://api.elevenlabs.io/v1/user", { "xi-api-key": eleven });
      return [r.ok ? ok("elevenlabs", "ElevenLabs voices", "Voice", "key accepted") : bad("elevenlabs", "ElevenLabs voices", "Voice", `provider answered ${r.status || "no response"}`)];
    })(),
    researchChannels(),
    connectedApps(uid),
    coreData(sb, uid),
  ]);
  const keyOnly = KEY_ONLY.map(([key, label, cat, names]) => env(...names) ? maybe(key, label, cat, "key present; no safe read-only test, so not claimed to work") : none(key, label, cat, `no ${names[0]} set`));
  return [...groups.flat(), ...keyOnly];
}

// ── Note + alert ─────────────────────────────────────────────────────────────

const ICON: Record<Status, string> = { verified: "OK", broken: "BROKEN", unconfigured: "NOT SET UP", unproven: "UNPROVEN" };

function render(results: Result[], at: string): string {
  const count = (s: Status) => results.filter((r) => r.status === s).length;
  const cats = [...new Set(results.map((r) => r.category))];
  const lines = [
    `# ${NOTE_TITLE}`, `Run at ${at}. ${count("verified")} verified, ${count("broken")} broken, ${count("unconfigured")} not set up, ${count("unproven")} unproven.`,
    "Rule: only 'OK' lines are known to work. BROKEN and NOT SET UP mean MAVIS cannot do it right now. UNPROVEN means a key exists but it has not been tested.", "",
  ];
  for (const c of cats) {
    lines.push(`## ${c}`);
    for (const r of results.filter((x) => x.category === c)) lines.push(`- [${ICON[r.status]}] ${r.label}: ${r.detail}`);
    lines.push("");
  }
  lines.push("```json", JSON.stringify({ at, results }), "```");
  return lines.join("\n");
}

function parsePrevious(content: string | null | undefined): Result[] {
  const m = (content ?? "").match(/```json\n([\s\S]*?)\n```/);
  if (!m) return [];
  try { return (JSON.parse(m[1]).results ?? []) as Result[]; } catch { return []; }
}

async function telegram(text: string) {
  if (!BOT_TOKEN || !CHAT_ID) return;
  await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: CHAT_ID, text: text.slice(0, 3800) }), signal: AbortSignal.timeout(8000),
  }).catch(() => {});
}


const serve = operatorServe();
serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: { "Access-Control-Allow-Origin": "*" } });
  if (!isServiceRoleCaller(req)) return json({ error: "Unauthorized" }, 401);
  const sb = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });
  try {
    // The in-app Run now button calls through mavis-actions, which passes the signed-in user's id.
    const body = await req.json().catch(() => ({})) as { userId?: string };
    let uid = (typeof body.userId === "string" && body.userId) || resolveOperatorUid(req);
    if (!uid) {
      const { data } = await sb.from("quests").select("user_id").order("created_at", { ascending: false }).limit(1);
      uid = ((data ?? [])[0] as { user_id: string } | undefined)?.user_id ?? null;
    }
    if (!uid) return json({ error: "no operator found" }, 500);

    const at = new Date().toISOString();
    const results = await allProbes(sb, uid);
    const content = render(results, at);

    const { data: existing } = await sb.from("mavis_notes").select("id, content").eq("user_id", uid).eq("title", NOTE_TITLE).limit(1);
    const prev = (existing ?? [])[0] as { id: string; content: string } | undefined;
    if (prev) await sb.from("mavis_notes").update({ content, updated_at: at }).eq("id", prev.id);
    else await sb.from("mavis_notes").insert({ user_id: uid, title: NOTE_TITLE, content, tags: ["system", "capabilities", "checkup", "self-knowledge"], updated_at: at });

    // Tell the operator only when something that worked before now fails.
    const before = new Map<string, Status>(parsePrevious(prev?.content).map((r): [string, Status] => [r.key, r.status]));
    const regressions = results.filter((r) => r.status === "broken" && before.get(r.key) === "verified");
    if (regressions.length > 0) await telegram(`MAVIS capability checkup: ${regressions.length} thing${regressions.length > 1 ? "s" : ""} stopped working:\n` + regressions.map((r) => `• ${r.label}: ${r.detail}`).join("\n"));

    const counts = { verified: 0, broken: 0, unconfigured: 0, unproven: 0 };
    for (const r of results) counts[r.status]++;
    return json({ ok: true, at, counts, regressions: regressions.map((r) => r.key), results });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[mavis-capability-checkup]", msg);
    return json({ error: msg }, 500);
  }
});
