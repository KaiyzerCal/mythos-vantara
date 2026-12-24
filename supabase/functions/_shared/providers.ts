// _shared/providers.ts
// Provider waterfall: health-tracked fallback chain across Gemini/Groq/OpenAI/
// Claude/Grok, both blocking and streaming — extracted from mavis-chat/index.ts
// (Stabilization Brief Phase 2.6), later promoted to _shared/ so
// mavis-persona-router could reuse the same free-tier-first cascade instead
// of its own thinner, paid-providers-only fallback chain. Fully
// parameter-driven, zero request-scope closure dependencies.

import { MODELS, withModelFallback } from "./modelRegistry.ts";

// ── Provider health TTL (circuit-breaker) ─────────────────────────────────────
// Module-level Map persists within a warm Deno isolate; prevents hammering a
// degraded provider on repeated requests within the same isolate lifetime.
const _providerUnhealthyUntil = new Map<string, number>();
// Names whose current cool-down was written to mavis_provider_health (long ones only).
const _persistedHealth = new Set<string>();
const PERSIST_MIN_TTL_MS = 5 * 60_000;
const HEALTH_REFRESH_MS = 30_000;
let _healthLoadedAt = 0;

export function isProviderUnhealthy(name: string): boolean {
  const until = _providerUnhealthyUntil.get(name);
  return until !== undefined && Date.now() < until;
}

/**
 * Mark a provider as down for `ttlMs`. Short marks stay in this isolate's memory.
 * Long ones (credit exhausted, daily cap) are also written to mavis_provider_health
 * so EVERY isolate skips the provider at once — the in-memory Map alone reset on
 * each cold start, so every new request re-tried Groq/Gemini/Claude and waited for
 * three failures before OpenAI answered.
 */
export function markProviderUnhealthy(name: string, ttlMs = 120_000, reason = ""): void {
  const until = Date.now() + ttlMs;
  _providerUnhealthyUntil.set(name, until);
  if (ttlMs < PERSIST_MIN_TTL_MS) return;
  _persistedHealth.add(name);
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) return;
  const write = fetch(`${url}/rest/v1/mavis_provider_health?on_conflict=provider`, {
    method: "POST",
    headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json", Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({ provider: name, unhealthy_until: new Date(until).toISOString(), reason: reason.replace(/(sk-|key[=:\s"]*)[A-Za-z0-9_\-*.]{6,}/gi, "$1[redacted]").slice(0, 200) || null, updated_at: new Date().toISOString() }),
    signal: AbortSignal.timeout(3000),
  }).catch(() => {});
  (globalThis as any).EdgeRuntime?.waitUntil?.(write);
}

/**
 * Load cool-downs other isolates recorded. Cheap (one small REST read, at most once
 * per 30s per isolate, 1.5s timeout, failures ignored). Call before consulting
 * isProviderUnhealthy. Deleting a row from mavis_provider_health ("I topped up
 * Gemini") clears that provider here within ~30s.
 */
export async function hydrateProviderHealth(): Promise<void> {
  if (Date.now() - _healthLoadedAt < HEALTH_REFRESH_MS) return;
  _healthLoadedAt = Date.now();
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) return;
  try {
    const res = await fetch(
      `${url}/rest/v1/mavis_provider_health?select=provider,unhealthy_until&unhealthy_until=gt.${encodeURIComponent(new Date().toISOString())}`,
      { headers: { apikey: key, Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(1500) },
    );
    if (!res.ok) return;
    const rows = (await res.json()) as { provider: string; unhealthy_until: string }[];
    const live = new Set<string>();
    for (const r of rows) {
      const t = Date.parse(r.unhealthy_until);
      live.add(r.provider);
      if (t > (_providerUnhealthyUntil.get(r.provider) ?? 0)) _providerUnhealthyUntil.set(r.provider, t);
      _persistedHealth.add(r.provider);
    }
    for (const name of [..._persistedHealth]) {
      if (!live.has(name)) { _providerUnhealthyUntil.delete(name); _persistedHealth.delete(name); }
    }
  } catch { /* health is an optimisation; never block a request on it */ }
}

/** Cool-down for a provider failure, from HTTP status + body. */
export function unfundedCooldownMs(status: number | undefined, body: string): number {
  const b = (body || "").toLowerCase();
  if (/tokens per day|\btpd\b/.test(b)) return 6 * 60 * 60_000;      // daily cap: not before reset
  if (status === 429) return 60_000;                                    // ordinary rate limit
  if (status === 402 || status === 401 || status === 403) return 60 * 60_000; // no credit / bad key
  if (/credit|balance|billing|quota|depleted|insufficient|payment/.test(b)) return 60 * 60_000;
  return 120_000;
}

// A 429 from a per-minute/per-second rate limit clears on its own within the
// usual short cooldown. A 429 from a *daily* token cap (Groq's free tier:
// 200k tokens per day, shared across every function on this project's key)
// does not — it won't clear until the provider's own daily reset, so cooling
// down for the same ~60s as an ordinary rate limit just means every request
// until then wastes a round trip re-failing against a quota that hasn't
// moved. Confirmed live 2026-09-21: Groq logged 429 "tokens per day (TPD):
// Limit 200000, Used 199888" and kept getting re-attempted every request.
// Six hours is a deliberately conservative guess at "well short of a full
// day" rather than an exact reset time Groq's (truncated) error body doesn't
// give us — worst case it retries a little early and fails once more, which
// is exactly as cheap as never applying this at all.
const DAILY_CAP_COOLDOWN_MS = 6 * 60 * 60_000;
function rateLimitCooldownMs(reason: string, defaultMs = 60_000): number {
  return /tokens per day|\bTPD\b/i.test(reason) ? DAILY_CAP_COOLDOWN_MS : defaultMs;
}

// ============================================================
// CAPABILITY ROUTER
// Claude   → ARCH, CODEX, SOVEREIGN (deep reasoning)
// Grok     → WATCHTOWER, COURT, real-time intel
// OpenAI   → PRIME, QUEST, FORGE, ENRYU, default
// ============================================================
export type Provider = "claude" | "grok" | "openai" | "gemini";

export const OPENAI_CONTEXT_WINDOW_TOKENS = 128_000;
// Was 2_048 -- far below every other provider here (Gemini 8192/16000,
// Grok 8192, Claude 8192 in several paths). OpenAI is the default route
// (PRIME/QUEST/FORGE/ENRYU), so most ordinary chat used this ceiling. A
// request to create a quest and fill out every field (linked_skill_ids,
// real_world_mapping, buff_effects, loot_rewards) needs room to search a
// 1200+-row skill context, reason about matches, AND emit a multi-field
// :::ACTION::: JSON tag, on top of the visible confirmation text -- 2048
// tokens (~1500 words) is tight enough that the action tag could come out
// truncated (silently dropped -- parseActions just logs a parse failure)
// or the model could learn to keep it minimal to fit. Negligible cost
// against the 128k input window either way.
export const OPENAI_MAX_COMPLETION_TOKENS = 8_192;
export const OPENAI_CONTEXT_SAFETY_TOKENS = 6_000;

export function estimateTokensFromChars(chars: number): number {
  return Math.ceil(chars / 4);
}

export function contentCharLength(content: unknown): number {
  if (typeof content === "string") return content.length;
  try { return JSON.stringify(content ?? "").length; } catch { return String(content ?? "").length; }
}

export function shortenTextMiddle(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  if (maxChars <= 2000) return text.slice(-Math.max(500, maxChars));
  const marker = "\n\n[Earlier context compressed to fit provider window]\n\n";
  const head = Math.max(1000, Math.floor((maxChars - marker.length) * 0.55));
  const tail = Math.max(1000, maxChars - marker.length - head);
  return text.slice(0, head) + marker + text.slice(-tail);
}

export function trimMessageContent(message: any, maxChars: number): any {
  if (maxChars <= 0) return { ...message, content: "[Message omitted to fit provider context]" };
  if (typeof message.content === "string") {
    return { ...message, content: shortenTextMiddle(message.content, maxChars) };
  }
  const serialized = JSON.stringify(message.content ?? "");
  if (serialized.length <= maxChars) return message;
  return { ...message, content: shortenTextMiddle(serialized, maxChars) };
}

export function fitOpenAIRequest(
  system: string,
  messages: any[],
  requestedCompletionTokens = OPENAI_MAX_COMPLETION_TOKENS,
): { system: string; messages: any[]; maxTokens: number } {
  const maxTokens = Math.max(512, Math.min(requestedCompletionTokens, OPENAI_MAX_COMPLETION_TOKENS));
  const inputBudgetChars = Math.max(
    16_000,
    (OPENAI_CONTEXT_WINDOW_TOKENS - maxTokens - OPENAI_CONTEXT_SAFETY_TOKENS) * 4,
  );
  const msgLen = (m: any) => contentCharLength(m?.content) + 32;

  let fittedSystem = system;
  let fittedMessages = [...messages];
  let total = fittedSystem.length + fittedMessages.reduce((sum, m) => sum + msgLen(m), 0);
  if (total <= inputBudgetChars) return { system: fittedSystem, messages: fittedMessages, maxTokens };

  while (fittedMessages.length > 2 && total > inputBudgetChars) {
    const dropped = fittedMessages.shift();
    total -= msgLen(dropped);
  }

  if (total > inputBudgetChars) {
    const messageChars = fittedMessages.reduce((sum, m) => sum + msgLen(m), 0);
    const systemBudget = Math.max(24_000, inputBudgetChars - messageChars);
    if (fittedSystem.length > systemBudget) {
      fittedSystem = shortenTextMiddle(fittedSystem, systemBudget);
    }
  }

  total = fittedSystem.length + fittedMessages.reduce((sum, m) => sum + msgLen(m), 0);
  if (total > inputBudgetChars && fittedMessages.length > 0) {
    const systemChars = fittedSystem.length;
    const availableForMessages = Math.max(2_000, inputBudgetChars - systemChars);
    const perMessageBudget = Math.max(1_000, Math.floor(availableForMessages / fittedMessages.length));
    fittedMessages = fittedMessages.map((m, idx) => {
      const current = contentCharLength(m?.content);
      const budget = idx === fittedMessages.length - 1 ? Math.max(perMessageBudget, availableForMessages - perMessageBudget * (fittedMessages.length - 1)) : perMessageBudget;
      return current > budget ? trimMessageContent(m, budget) : m;
    });
  }

  total = fittedSystem.length + fittedMessages.reduce((sum, m) => sum + msgLen(m), 0);
  if (total > inputBudgetChars) {
    const spareForSystem = Math.max(8_000, inputBudgetChars - fittedMessages.reduce((sum, m) => sum + msgLen(m), 0));
    fittedSystem = shortenTextMiddle(fittedSystem, spareForSystem);
  }

  const estimatedInputTokens = estimateTokensFromChars(fittedSystem.length + fittedMessages.reduce((sum, m) => sum + msgLen(m), 0));
  if (estimatedInputTokens + maxTokens > OPENAI_CONTEXT_WINDOW_TOKENS - 1_000) {
    console.warn(`[openai-context] request near limit after trimming: input≈${estimatedInputTokens}, completion=${maxTokens}`);
  }
  return { system: fittedSystem, messages: fittedMessages, maxTokens };
}

// Safety net: keep total input chars within the model's context budget.
// ~4 chars ≈ 1 token; 460k chars ≈ 115k tokens, leaving safe headroom for 8192 completion
// under gpt-4o-mini's 128k limit.  Two-pass: first drop old messages, then truncate the
// system prompt if it alone blows the budget (large agent_folders / contextSummary).
export function trimToFit(
  messages: any[],
  system: string,
  maxInputChars = 460_000,
  minKeep = 4,
): { messages: any[]; system: string } {
  const msgs = [...messages];
  let msgsLen = msgs.reduce((s: number, m: any) => s + JSON.stringify(m).length, 0);
  let totalLen = system.length + msgsLen;

  // Pass 1: drop oldest messages until under budget or at minKeep
  while (msgs.length > minKeep && totalLen > maxInputChars) {
    const dropped = msgs.shift()!;
    const dLen = JSON.stringify(dropped).length;
    msgsLen -= dLen;
    totalLen -= dLen;
  }

  // Pass 2: if still over budget (system prompt is enormous), truncate system to fit
  let trimmedSystem = system;
  if (totalLen > maxInputChars && system.length > 500) {
    const allowedSysLen = Math.max(500, maxInputChars - msgsLen - 300);
    trimmedSystem =
      system.slice(0, allowedSysLen) +
      "\n\n[... system context truncated to fit model token limit ...]";
  }

  return { messages: msgs, system: trimmedSystem };
}

// CRUD write intent — create/update/delete/link a real app record (quest,
// skill, journal, etc). Deliberately narrower than toolDispatch.ts's
// hasActionIntent (which also covers research, A2A consults, video
// posting...) so this only catches the class of request the operator
// asked to route to Claude for: writes that need to get every field right
// (e.g. linked_skill_ids, real_world_mapping) on the first try, not request
// shapes that merely imply SOME action.
const CRUD_VERBS = "create|add|make|new|update|edit|modify|change|set|link|unlink|relink|delete|remove|complete|finish|mark|award|log|unlock";
const CRUD_NOUNS = "quest|sub ?quest|skill|sub ?skill|pathway|task|habit|journal|vault|council|ally|allies|inventory|item|transformation|form|ranking|store|energy|calendar|event|meeting|goal|contact|note|ritual|loot|reward|buff|debuff|stat|xp|codex point";
const CRUD_INTENT_RE = new RegExp(`\\b(${CRUD_VERBS})\\b[^.!?]{0,40}\\b(${CRUD_NOUNS})s?\\b`, "i");
export function hasCrudIntent(message: string): boolean {
  return CRUD_INTENT_RE.test(message ?? "");
}

export function routeToProvider(mode: string, message: string): Provider {
  const m = mode?.toUpperCase();
  if (["ARCH", "CODEX", "SOVEREIGN"].includes(m)) return "claude";
  // AGENT mode runs the autonomous/agentic tool-use loop -- the same
  // precision-over-speed tradeoff as CRUD writes below, every time.
  if (m === "AGENT") return "claude";
  if (["WATCHTOWER", "COURT"].includes(m)) return "grok";
  // CRUD writes (quest/skill/journal/etc create, update, delete, link) go to
  // Claude for the same reason ARCH/CODEX/SOVEREIGN do: these need to follow
  // a field schema exactly (real ids, never invented) more than they need to
  // be fast, and Claude has been the more reliable of the two at that in
  // this app's own routing design already.
  if (hasCrudIntent(message)) return "claude";
  const lower = message?.toLowerCase() ?? "";
  const realtimeTriggers = [
    "what's happening", "latest news", "breaking", "right now", "today",
    "this week", "current events", "market", "trending", "stock", "crypto",
    "election", "weather",
  ];
  if (realtimeTriggers.some((t) => lower.includes(t))) return "grok";
  if (m === "DEEP") return "gemini"; // thinking mode stays on Gemini
  return "openai";
}

// ============================================================
// PROVIDER ADAPTERS
// Throw ProviderUnavailableError on credit/quota/auth failures
// so the cascade can move to the next provider.
// ============================================================
export class ProviderUnavailableError extends Error {
  constructor(public providerName: string, public reason: string, public status: number) {
    super(`${providerName} unavailable (${status}): ${reason}`);
  }
}

export function isUnfundedStatus(status: number, body: string): boolean {
  if ([401, 402, 403, 429].includes(status)) return true;
  const b = body.toLowerCase();
  return b.includes("credit") || b.includes("quota") || b.includes("billing") || b.includes("payment") || b.includes("insufficient");
}

export async function callOpenAI(messages: any[], system: string, key: string, model = "gpt-4o-mini"): Promise<string> {
  const fitted = fitOpenAIRequest(system, messages);
  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model,
      messages: [{ role: "system", content: fitted.system }, ...fitted.messages],
      max_tokens: fitted.maxTokens,
      temperature: 0.85,
    }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) {
    const errText = await res.text();
    if (isUnfundedStatus(res.status, errText) || res.status === 400) {
      throw new ProviderUnavailableError("openai", errText.slice(0, 200), res.status);
    }
    throw new Error(`OpenAI ${res.status}: ${errText}`);
  }
  const d = await res.json();
  return d.choices?.[0]?.message?.content ?? "";
}

async function callClaudeOnce(messages: any[], system: string, key: string, model: string, useThinking = false): Promise<string> {
  // Anthropic requires strictly alternating user/assistant roles. Merge consecutive
  // same-role messages so a bad history never causes an unrecoverable 400.
  const merged: any[] = [];
  for (const m of messages) {
    if (merged.length > 0 && merged[merged.length - 1].role === m.role) {
      merged[merged.length - 1] = { role: m.role, content: merged[merged.length - 1].content + "\n\n" + (typeof m.content === "string" ? m.content : JSON.stringify(m.content)) };
    } else {
      merged.push({ role: m.role, content: m.content });
    }
  }
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": key,
      "anthropic-version": "2023-06-01",
      "anthropic-beta": useThinking
        ? "prompt-caching-2024-07-31,interleaved-thinking-2025-05-14"
        : "prompt-caching-2024-07-31",
    },
    body: JSON.stringify({
      model,
      max_tokens: useThinking ? 16000 : 8192,
      ...(useThinking ? { thinking: { type: "enabled", budget_tokens: 8000 } } : {}),
      system,
      messages: merged.map((m: any) => ({ role: m.role, content: m.content })),
    }),
    signal: AbortSignal.timeout(useThinking ? 60_000 : 45_000),
  });
  if (!res.ok) {
    const errText = await res.text();
    // Treat 400 "bad request" as cascadable (same as quota errors) — bad message format
    // should cascade to the next provider rather than blow up with a 500.
    if (isUnfundedStatus(res.status, errText) || res.status === 400) {
      throw new ProviderUnavailableError("claude", errText.slice(0, 200), res.status);
    }
    throw new Error(`Claude ${res.status}: ${errText}`);
  }
  const d = await res.json();
  // Filter out thinking blocks — return only text content blocks
  const blocks: any[] = Array.isArray(d.content) ? d.content : [];
  return blocks.filter((b: any) => b.type === "text").map((b: any) => b.text).join("") || "";
}

// Preferred Claude model per job (see _shared/modelRegistry.ts). Callers that pass their own model keep it; if it is retired
// the wrappers below move to the next model for the same job instead of failing.
export const CLAUDE_FAST = MODELS.claude.fast[0];
export const CLAUDE_SMART = MODELS.claude.smart[0];
export const CLAUDE_DEEP = MODELS.claude.deep[0];

export function callClaude(messages: any[], system: string, key: string, model = "claude-haiku-4-5-20251001", useThinking = false): Promise<string> {
  return withModelFallback("claude", model, (m) => callClaudeOnce(messages, system, key, m, useThinking));
}

export function callClaudeStream(messages: any[], system: string, key: string, model = "claude-haiku-4-5-20251001", useThinking = false): Promise<ReadableStream<string>> {
  return withModelFallback("claude", model, (m) => callClaudeStreamOnce(messages, system, key, m, useThinking));
}

export async function callGrok(messages: any[], system: string, key: string, model = "grok-3-mini"): Promise<string> {
  const res = await fetch("https://api.x.ai/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model,
      messages: [{ role: "system", content: system }, ...messages],
      max_tokens: 8192,
      temperature: 0.7,
    }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) {
    const errText = await res.text();
    if (isUnfundedStatus(res.status, errText) || res.status === 400) {
      throw new ProviderUnavailableError("grok", errText.slice(0, 200), res.status);
    }
    throw new Error(`Grok ${res.status}: ${errText}`);
  }
  const d = await res.json();
  return d.choices?.[0]?.message?.content ?? "";
}

// The rolling alias, not a dated/pinned model id — Google has retired every
// pinned version tried here before (gemini-2.0-flash, then -flash-lite), each
// time taking down every caller that had it hardcoded until someone noticed
// the 404s. Exported so every caller (including mavis-agent's own
// tool-calling cascade, which can't use callGemini directly) shares this one
// definition instead of its own copy of the string.
export const GEMINI_DEFAULT_MODEL = "gemini-flash-latest";

export async function callGemini(messages: any[], system: string, key: string, opts: { model?: string; thinking?: boolean; grounding?: boolean; codeExec?: boolean } = {}): Promise<string> {
  const contents = messages.map((m: any) => ({
    role: m.role === "user" ? "user" : "model",
    parts: [{ text: typeof m.content === "string" ? m.content : JSON.stringify(m.content) }],
  }));
  // Use opts.model if provided; thinking requires the 2.5 preview model.
  const geminiModel = opts.thinking
    ? GEMINI_DEFAULT_MODEL
    : (opts.model ?? GEMINI_DEFAULT_MODEL);
  const body: any = {
    systemInstruction: { parts: [{ text: system }] },
    contents,
    generationConfig: { maxOutputTokens: opts.thinking ? 16384 : 4096 },
  };
  if (opts.thinking) body.generationConfig.thinkingConfig = { thinkingBudget: 8192 };
  // Normal requests: switch the default-on "thinking" off. It is billed as output tokens
  // ($2.50/M) and adds seconds of latency before the first word. If this Gemini model
  // rejects the field (400), the loop below drops it and retries once as before.
  else body.generationConfig.thinkingConfig = { thinkingBudget: 0 };
  if (opts.grounding && !opts.thinking) body.tools = [{ googleSearch: {} }];
  else if (opts.codeExec && !opts.thinking) body.tools = [{ codeExecution: {} }];
  // Retry Google's transient server errors before giving up on this tier.
  //
  // 503 is explicitly temporary — the body says so: "This model is currently
  // experiencing high demand. Spikes in demand are usually temporary. Please
  // try again later." It was previously falling through to the generic throw
  // and being treated as a dead tier, which matters more than it sounds: with
  // Groq's model decommissioned and the Lovable gateway at its credit limit,
  // Gemini is currently the ONLY working free tier, so one transient 503 took
  // the whole cascade down to unfunded paid providers and surfaced to the
  // operator as "all AI providers unavailable". Observed live: 2 of 3
  // consecutive persona voice calls failed this way.
  //
  // 429 is deliberately NOT retried here — on the free tier that is a quota
  // signal, and retrying immediately would just burn the budget again. It
  // stays a ProviderUnavailableError so the cascade moves on and the circuit
  // breaker can mark the provider unhealthy.
  const TRANSIENT = new Set([500, 502, 503, 504]);
  const BACKOFF_MS = [600, 1500];
  let lastErr: Error | undefined;

  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${geminiModel}:generateContent?key=${key}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(opts.thinking ? 60_000 : 30_000),
    });

    if (res.ok) {
      const d = await res.json();
      const parts: any[] = d.candidates?.[0]?.content?.parts ?? [];
      return parts.filter((p: any) => p.text && !p.thought).map((p: any) => p.text).join("") || "";
    }

    const errText = await res.text();
    // 402 = prepaid credit depleted. It used to fall through as a plain Error, which the
    // cascade never marked unhealthy, so a dead Gemini was re-tried on every request.
    if (res.status === 429 || res.status === 402 || res.status === 403) throw new ProviderUnavailableError("gemini", errText.slice(0, 200), res.status);

    lastErr = new Error(`Gemini API ${res.status}: ${errText}`);
    if (!TRANSIENT.has(res.status) || attempt >= BACKOFF_MS.length) throw lastErr;

    console.warn(`[gemini] ${res.status} (transient) — retrying in ${BACKOFF_MS[attempt]}ms`);
    await new Promise((r) => setTimeout(r, BACKOFF_MS[attempt]));
  }
}

// ── AI usage log ─────────────────────────────────────────────────────────────
// One row per cascade call in mavis_ai_usage, so "what is spending my credits" is a
// query instead of a guess. Tokens are estimated (chars/4) because the adapters return
// plain text, not provider usage objects. `label` is the first line of the system
// prompt, which identifies the job ("...stalled quest...", "...meeting prep...") without
// touching ~120 call sites. Fire-and-forget; a logging failure never affects a request.
const PRICE_PER_M: Array<[RegExp, number, number]> = [
  [/gpt-?5|openai/i, 0.25, 2.0], [/openai-mini|gpt-4o-mini/i, 0.15, 0.6],
  [/opus/i, 15, 75], // estimate from older Opus list prices; check the Anthropic Console for the real rate
  [/haiku/i, 1, 5], [/sonnet|claude/i, 3, 15],
  [/gemini/i, 0.3, 2.5], [/grok/i, 0.3, 0.5],
  [/groq|gpt-oss|llama/i, 0, 0], [/lovable|gateway/i, 0.3, 2.5],
];
function estimateCostUsd(provider: string, inTok: number, outTok: number): number {
  const row = PRICE_PER_M.find(([re]) => re.test(provider));
  return row ? (inTok * row[1] + outTok * row[2]) / 1_000_000 : 0;
}
export function logAiUsage(e: { lane: string; system?: string; provider: string; ms: number; inChars: number; outChars: number | null; ok: boolean; error?: string; meta?: Record<string, number | string> }): void {
  try {
    const url = Deno.env.get("SUPABASE_URL");
    const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !key) return;
    const inTok = Math.ceil(e.inChars / 4);
    const outTok = e.outChars == null ? null : Math.ceil(e.outChars / 4);
    const write = fetch(`${url}/rest/v1/mavis_ai_usage`, {
      method: "POST",
      headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json", Prefer: "return=minimal" },
      body: JSON.stringify({
        lane: e.lane,
        label: (e.system ?? "").replace(/\s+/g, " ").trim().slice(0, 90) || null,
        provider: e.provider,
        duration_ms: Math.round(e.ms),
        est_in_tokens: inTok,
        est_out_tokens: outTok,
        est_cost_usd: Number(estimateCostUsd(e.provider, inTok, outTok ?? 0).toFixed(6)),
        success: e.ok,
        ...(e.meta ? { meta: e.meta } : {}),
        error: e.error ? e.error.replace(/(sk-|key[=:\s"]*)[A-Za-z0-9_\-*.]{6,}/gi, "$1[redacted]").slice(0, 160) : null,
      }),
      signal: AbortSignal.timeout(3000),
    }).catch(() => {});
    (globalThis as any).EdgeRuntime?.waitUntil?.(write);
  } catch { /* never let logging break a request */ }
}

// Cascade order (operator-set 2026-11-06):
//   1. Groq   (free tier)
//   2. Gemini `gemini-flash-latest` (free tier, mode-specific tools)
//   -  Mode-designated provider (Claude Sonnet for ARCH/CODEX, Grok for WATCHTOWER) — unchanged
//   3. Claude Haiku, then Claude Sonnet
//   4. OpenAI gpt-4o-mini
//   5. Grok
//   6. Lovable AI Gateway (true last resort — spends workspace credits)
async function callWithFallbackInner(
  primary: Provider,
  messages: any[],
  system: string,
  keys: { openai: string; claude: string; grok: string; gemini: string; groq: string; lovable?: string },
  useThinking = false,
  mode = "PRIME",
  /**
   * Try the caller's premium model (tier 2) before the cheap tiers.
   *
   * Defaults to false, which is the right default for the ~90 functions using
   * this cascade: most are background jobs, and paying premium rates for the
   * first paid attempt is not worth it when nobody reads the output as prose.
   * Premium models remain reachable either way — with this off they simply sit
   * at tiers 5 and 6, after gpt-4o-mini and claude-haiku have been tried.
   *
   * Interactive chat surfaces pass true, because response quality is the
   * product there rather than a means to it.
   */
  premiumFirst = false,
): Promise<{ content: string; provider: string }> {
  const mU = mode.toUpperCase();
  await hydrateProviderHealth();

  // Tier 0b — Groq (free tier, ~500 tok/s, no thinking overhead)
  if (keys.groq && mU !== "DEEP" && !isProviderUnhealthy("groq-llama")) {
    try {
      return { content: await callGroq(messages, system, keys.groq), provider: GROQ_MODEL };
    } catch (err: any) {
      if (err instanceof ProviderUnavailableError) markProviderUnhealthy("groq-llama", unfundedCooldownMs(err.status, err.reason), err.reason);
      console.warn(`[fallback] Groq failed (${err.message}) → cascading`);
    }
  }

  // Cost guard. mavis-watchdog sets the "cost-guard" marker (mavis_provider_health) when the rolling 24h
  // spend passes the hard cap. While it is set, background-lane callers (premiumFirst = false: scheduled jobs and
  // work nobody reads as prose) stop here after the free tier instead of spending on paid providers. Interactive
  // callers (chat, voice, council, skills) are never affected. It expires by itself and is re-evaluated each run.
  if (!premiumFirst && isProviderUnhealthy("cost-guard")) {
    throw new Error("Background AI paused by the cost guard (24h spend cap reached); interactive AI is unaffected");
  }

  // Background lane. Callers that did not ask for premiumFirst are scheduled jobs and
  // other work nobody reads as prose (~90 call sites). They take the cheapest paid
  // model right after the free tier: gpt-4o-mini is ~$0.15/1M input and its cost does
  // not hide thinking tokens, unlike Gemini's default-on thinking billed as output.
  // Interactive callers (premiumFirst) keep the order below unchanged.
  if (!premiumFirst && mU !== "DEEP" && keys.openai && !isProviderUnhealthy("openai")) {
    try {
      return { content: await callOpenAI(messages, system, keys.openai, "gpt-4o-mini"), provider: "openai-mini" };
    } catch (err: any) {
      markProviderUnhealthy("openai", unfundedCooldownMs((err as any)?.status, String((err as any)?.reason ?? (err as any)?.message ?? "")), String((err as any)?.message ?? "").slice(0, 120));
      console.warn(`[fallback] OpenAI (background lane) failed (${String(err?.message ?? err).slice(0, 160)}) → cascading`);
    }
  }

  // Tier 0a — Gemini on the rolling `gemini-flash-latest` alias (free tier).
  //
  // This was three consecutive Gemini attempts: gemini-2.0-flash, then
  // gemini-2.0-flash-lite, then this one. Google has retired both pinned
  // versions — verified against production, they answer
  //   404 "This model models/gemini-2.0-flash is no longer available.
  //        Please update your code to use models/gemini-3.6-flash"
  // — so the first two tiers could not succeed, only burn a round trip.
  //
  // The ordering consequence was the expensive part. Those two dead tiers sat
  // above the Lovable gateway, and Groq's pinned model is likewise
  // decommissioned (404 model_not_found), so all three free tiers failed in
  // sequence and every request in the system landed on Lovable and spent
  // workspace credits — while the free Gemini tier that does work sat below it
  // and was never reached. That is the exact inverse of what this cascade
  // exists to do, and it is what exhausted the workspace credit limit
  // ("credit_limit_reached", observed in production).
  //
  // One Gemini tier now, on the alias rather than a pinned version, so it
  // cannot rot silently the next time Google retires a model. Kept above every
  // paid tier, which is the whole point of the ordering.
  if (keys.gemini && !isProviderUnhealthy("gemini")) {
    try {
      const geminiOpts = {
        thinking:  mU === "DEEP",
        grounding: ["WATCHTOWER", "GROUNDED"].includes(mU),
        codeExec:  ["DATA", "CODEX", "RESEARCH"].includes(mU),
      };
      return { content: await callGemini(messages, system, keys.gemini, geminiOpts), provider: geminiOpts.thinking ? "gemini-2.5-thinking" : "gemini-flash-latest" };
    } catch (err: any) {
      if (err instanceof ProviderUnavailableError) markProviderUnhealthy("gemini", unfundedCooldownMs((err as any)?.status, String((err as any)?.reason ?? (err as any)?.message ?? "")), String((err as any)?.message ?? "").slice(0, 120));
      console.warn(`[fallback] Gemini failed (${err.message}) → cascading`);
    }
  }

  // Tier 2 — Mode-designated premium provider, but only when the caller has
  // asked for it. See premiumFirst in AiFallbackOpts.
  //
  // This tier used to run unconditionally, ahead of the cheap tiers below, and
  // 45 of the call sites in this repo pass primary "claude" — so essentially
  // the whole fleet, background crons included, reached for claude-sonnet-4-6
  // at $3.00/1M input as its FIRST paid attempt, with gpt-4o-mini at $0.15/1M
  // sitting unused directly beneath it. At roughly 24k input tokens per call
  // that is $0.072 versus $0.0036 — a 20x difference on work whose output, for
  // a background job, nobody reads as prose.
  //
  // Interactive surfaces still want the premium model: chat quality is the
  // product there. They opt in with premiumFirst.
  if (premiumFirst) {
    if (primary === "claude" && keys.claude && !isProviderUnhealthy("claude")) {
      try {
        return { content: await callClaude(messages, system, keys.claude, CLAUDE_SMART, useThinking), provider: useThinking ? "claude-sonnet-thinking" : "claude-sonnet" };
      } catch (err: any) {
        if (!(err instanceof ProviderUnavailableError)) console.warn(`[fallback] non-quota error, still cascading toward gateway: ${String(err?.message ?? err).slice(0, 200)}`);
        markProviderUnhealthy("claude", unfundedCooldownMs((err as any)?.status, String((err as any)?.reason ?? (err as any)?.message ?? "")), String((err as any)?.message ?? "").slice(0, 120));
        console.warn(`[fallback] claude-sonnet unfunded (${err.status}) → cascading`);
      }
    }
    if (primary === "grok" && keys.grok && !isProviderUnhealthy("grok")) {
      try {
        return { content: await callGrok(messages, system, keys.grok), provider: "grok" };
      } catch (err: any) {
        if (!(err instanceof ProviderUnavailableError)) console.warn(`[fallback] non-quota error, still cascading toward gateway: ${String(err?.message ?? err).slice(0, 200)}`);
        markProviderUnhealthy("grok", unfundedCooldownMs((err as any)?.status, String((err as any)?.reason ?? (err as any)?.message ?? "")), String((err as any)?.message ?? "").slice(0, 120));
        console.warn(`[fallback] grok unfunded (${err.status}) → cascading`);
      }
    }
  }

  // Tier 4 — Claude Haiku (cheap)
  if (keys.claude && !isProviderUnhealthy("claude")) {
    try {
      return { content: await callClaude(messages, system, keys.claude, CLAUDE_FAST), provider: "claude-haiku" };
    } catch (err: any) {
      if (!(err instanceof ProviderUnavailableError)) console.warn(`[fallback] non-quota error, still cascading toward gateway: ${String(err?.message ?? err).slice(0, 200)}`);
      markProviderUnhealthy("claude", unfundedCooldownMs((err as any)?.status, String((err as any)?.reason ?? (err as any)?.message ?? "")), String((err as any)?.message ?? "").slice(0, 120));
      console.warn(`[fallback] Claude Haiku unfunded (${err.status}) → trying Claude Sonnet`);
    }
  }

  // Tier 5 — Claude Sonnet (premium)
  if (keys.claude && !isProviderUnhealthy("claude-sonnet")) {
    try {
      return { content: await callClaude(messages, system, keys.claude, CLAUDE_SMART), provider: "claude-sonnet" };
    } catch (err: any) {
      if (!(err instanceof ProviderUnavailableError)) console.warn(`[fallback] non-quota error, still cascading toward gateway: ${String(err?.message ?? err).slice(0, 200)}`);
      markProviderUnhealthy("claude-sonnet", unfundedCooldownMs((err as any)?.status, String((err as any)?.reason ?? (err as any)?.message ?? "")), String((err as any)?.message ?? "").slice(0, 120));
      console.warn(`[fallback] Claude Sonnet unfunded (${err.status}) → trying OpenAI`);
    }
  }

  // Tier 3 — OpenAI (gpt-4o-mini, cheap)
  if (keys.openai && !isProviderUnhealthy("openai")) {
    try {
      return { content: await callOpenAI(messages, system, keys.openai, "gpt-4o-mini"), provider: "openai-mini" };
    } catch (err: any) {
      if (!(err instanceof ProviderUnavailableError)) console.warn(`[fallback] non-quota error, still cascading toward gateway: ${String(err?.message ?? err).slice(0, 200)}`);
      markProviderUnhealthy("openai", unfundedCooldownMs((err as any)?.status, String((err as any)?.reason ?? (err as any)?.message ?? "")), String((err as any)?.message ?? "").slice(0, 120));
      console.warn(`[fallback] OpenAI unfunded (${err.status}) → trying Grok`);
    }
  }

  // Tier 6 — Grok
  if (keys.grok && !isProviderUnhealthy("grok")) {
    try {
      return { content: await callGrok(messages, system, keys.grok), provider: "grok" };
    } catch (err: any) {
      if (!(err instanceof ProviderUnavailableError)) console.warn(`[fallback] non-quota error, still cascading toward gateway: ${String(err?.message ?? err).slice(0, 200)}`);
      markProviderUnhealthy("grok", unfundedCooldownMs((err as any)?.status, String((err as any)?.reason ?? (err as any)?.message ?? "")), String((err as any)?.message ?? "").slice(0, 120));
      console.warn(`[fallback] Grok unfunded (${err.status}) → trying Lovable gateway`);
    }
  }

  // Tier 7 — Lovable AI Gateway. True last resort: every free tier and every
  // one of the caller's own OpenAI/Anthropic/Grok keys gets a chance before
  // this spends workspace credits. It used to sit at tier 0c, ahead of every
  // paid tier below — so whenever the two free tiers (Gemini, Groq) missed,
  // every request landed here first and the caller's own funded keys sat
  // unused beneath it. Moved down 2026-09-21 after that was traced as the
  // reason non-agent mavis-chat was burning Lovable credits on every message
  // while mavis-agent (which bypasses this cascade and calls Claude directly)
  // never touched Lovable at all.
  if (keys.lovable && !isProviderUnhealthy("lovable")) {
    try {
      return { content: await callLovable(messages, system, keys.lovable, { thinking: mU === "DEEP" }), provider: "lovable-gateway" };
    } catch (err: any) {
      if (err instanceof ProviderUnavailableError) markProviderUnhealthy("lovable", err.status === 429 ? 60_000 : 300_000);
      console.warn(`[fallback] Lovable gateway failed (${err.message})`);
    }
  }

  throw new Error("All AI providers unavailable (no funded keys).");
}

// ============================================================
// STREAMING AI PROVIDER ADAPTERS
// Mirror the non-streaming adapters above but return
// ReadableStream<string> of text tokens for SSE delivery.
// ============================================================

export function oaiSseToTextStream(body: ReadableStream<Uint8Array>): ReadableStream<string> {
  const decoder = new TextDecoder();
  const reader  = body.getReader();
  let buf = "";
  return new ReadableStream<string>({
    async start(controller) {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            // Flush any remaining bytes in the decoder buffer
            const tail = decoder.decode();
            if (tail) buf += tail;
            break;
          }
          buf += decoder.decode(value, { stream: true });
          const lines = buf.split("\n");
          buf = lines.pop() ?? "";
          for (const line of lines) {
            if (!line.startsWith("data: ")) continue;
            const data = line.slice(6).trim();
            if (data === "[DONE]") { controller.close(); return; }
            try {
              const j = JSON.parse(data);
              const t = j.choices?.[0]?.delta?.content;
              if (t) controller.enqueue(t);
            } catch { /* skip malformed */ }
          }
        }
        // Process any leftover buf after stream ends
        if (buf.trim()) {
          const data = buf.startsWith("data: ") ? buf.slice(6).trim() : buf.trim();
          if (data && data !== "[DONE]") {
            try {
              const j = JSON.parse(data);
              const t = j.choices?.[0]?.delta?.content;
              if (t) controller.enqueue(t);
            } catch { /* skip */ }
          }
        }
      } catch (e) {
        controller.error(e);
        return;
      }
      controller.close();
    }
  });
}

export function claudeSseToTextStream(body: ReadableStream<Uint8Array>): ReadableStream<string> {
  const decoder  = new TextDecoder();
  const reader   = body.getReader();
  const textIdxs = new Set<number>();
  let buf = "";

  function processLines(controller: ReadableStreamDefaultController<string>) {
    const lines = buf.split("\n");
    buf = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.startsWith("data: ")) continue;
      try {
        const j = JSON.parse(line.slice(6).trim());
        if (j.type === "content_block_start" && j.content_block?.type === "text") textIdxs.add(j.index);
        if (j.type === "content_block_delta" && j.delta?.type === "text_delta" && textIdxs.has(j.index)) {
          const t = j.delta.text;
          if (t) controller.enqueue(t);
        }
        if (j.type === "message_stop") return true; // signal done
      } catch { /* skip malformed */ }
    }
    return false;
  }

  return new ReadableStream<string>({
    async start(controller) {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            buf += decoder.decode(); // flush remaining bytes
            processLines(controller);
            break;
          }
          buf += decoder.decode(value, { stream: true });
          if (processLines(controller)) break;
        }
      } catch (e) {
        controller.error(e);
        return;
      }
      controller.close();
    }
  });
}

// Two-stage timeout: fail fast if a provider never responds at all (a true
// stall — this is what makes fallback trigger promptly), without risking an
// abort mid-way through a legitimately long streaming reply. A flat short
// timeout would cut off valid long completions; a flat 90s+ timeout means a
// hung provider blocks the whole turn. Several of these stream calls (OpenAI,
// Claude, Groq) had NO timeout at all — an unbounded hang on a dead connection.
export async function fetchStreamWithFailover(
  url: string,
  init: RequestInit,
  { headerTimeoutMs = 15_000, totalTimeoutMs = 60_000 } = {},
): Promise<Response> {
  const controller = new AbortController();
  const headerTimer = setTimeout(() => controller.abort(new Error("no response headers within timeout")), headerTimeoutMs);
  const totalTimer  = setTimeout(() => controller.abort(new Error("total request timeout exceeded")), totalTimeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    clearTimeout(headerTimer); // headers arrived — provider is alive; totalTimer still guards the body read
    return res;
  } catch (err) {
    clearTimeout(headerTimer);
    clearTimeout(totalTimer);
    throw err;
  }
}

export async function callOpenAIStream(messages: any[], system: string, key: string, model = "gpt-4o-mini"): Promise<ReadableStream<string>> {
  const fitted = fitOpenAIRequest(system, messages);
  const res = await fetchStreamWithFailover("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({ model, messages: [{ role: "system", content: fitted.system }, ...fitted.messages], max_tokens: fitted.maxTokens, temperature: 0.85, stream: true }),
  });
  if (!res.ok) {
    const e = await res.text();
    if (isUnfundedStatus(res.status, e)) throw new ProviderUnavailableError("openai", e.slice(0, 200), res.status);
    throw new Error(`OpenAI ${res.status}: ${e}`);
  }
  return oaiSseToTextStream(res.body!);
}

async function callClaudeStreamOnce(messages: any[], system: string, key: string, model: string, useThinking = false): Promise<ReadableStream<string>> {
  const res = await fetchStreamWithFailover("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": key,
      "anthropic-version": "2023-06-01",
      "anthropic-beta": useThinking
        ? "prompt-caching-2024-07-31,interleaved-thinking-2025-05-14"
        : "prompt-caching-2024-07-31",
    },
    body: JSON.stringify({
      model,
      max_tokens: useThinking ? 16000 : 8192,
      ...(useThinking ? { thinking: { type: "enabled", budget_tokens: 8000 } } : {}),
      system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
      messages: messages.map((m: any) => ({ role: m.role, content: m.content })),
      stream: true,
    }),
  });
  if (!res.ok) {
    const e = await res.text();
    if (isUnfundedStatus(res.status, e)) throw new ProviderUnavailableError("claude", e.slice(0, 200), res.status);
    throw new Error(`Claude ${res.status}: ${e}`);
  }
  return claudeSseToTextStream(res.body!);
}

export function geminiSseToTextStream(body: ReadableStream<Uint8Array>, filterThoughts = false): ReadableStream<string> {
  const decoder = new TextDecoder();
  const reader  = body.getReader();
  let buf = "";
  return new ReadableStream<string>({
    async start(controller) {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            const tail = decoder.decode();
            if (tail) buf += tail;
            break;
          }
          buf += decoder.decode(value, { stream: true });
          const lines = buf.split("\n");
          buf = lines.pop() ?? "";
          for (const line of lines) {
            if (!line.startsWith("data: ")) continue;
            const data = line.slice(6).trim();
            if (data === "[DONE]") { controller.close(); return; }
            try {
              const j = JSON.parse(data);
              const rawParts: any[] = j.candidates?.[0]?.content?.parts ?? [];
              for (const p of rawParts) {
                if (!p.text) continue;
                if (filterThoughts && p.thought) continue;
                controller.enqueue(p.text);
              }
            } catch { /* skip malformed */ }
          }
        }
        if (buf.trim()) {
          const data = buf.startsWith("data: ") ? buf.slice(6).trim() : buf.trim();
          if (data && data !== "[DONE]") {
            try {
              const j = JSON.parse(data);
              const rawParts: any[] = j.candidates?.[0]?.content?.parts ?? [];
              for (const p of rawParts) {
                if (!p.text) continue;
                if (filterThoughts && p.thought) continue;
                controller.enqueue(p.text);
              }
            } catch { /* skip */ }
          }
        }
      } catch (e) {
        controller.error(e);
        return;
      }
      controller.close();
    }
  });
}

export async function callGeminiStream(messages: any[], system: string, key: string, opts: { thinking?: boolean; grounding?: boolean; codeExec?: boolean } = {}): Promise<ReadableStream<string>> {
  const contents = messages.map((m: any) => ({
    role: m.role === "user" ? "user" : "model",
    parts: [{ text: typeof m.content === "string" ? m.content : JSON.stringify(m.content) }],
  }));
  const body: any = {
    systemInstruction: { parts: [{ text: system }] },
    contents,
    generationConfig: { maxOutputTokens: opts.thinking ? 16384 : 4096 },
  };
  if (opts.thinking) body.generationConfig.thinkingConfig = { thinkingBudget: 8192 };
  else body.generationConfig.thinkingConfig = { thinkingBudget: 0 }; // see callGemini: thinking is billed as output and slows the first word
  if (opts.grounding && !opts.thinking) body.tools = [{ googleSearch: {} }];
  else if (opts.codeExec && !opts.thinking) body.tools = [{ codeExecution: {} }];
  const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_DEFAULT_MODEL}:streamGenerateContent?key=${key}&alt=sse`;
  const geminiCall = () => fetchStreamWithFailover(geminiUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  let res = await geminiCall();
  if (res.status === 400 && body.generationConfig.thinkingConfig?.thinkingBudget === 0) {
    const peek = await res.clone().text().catch(() => "");
    if (/thinking/i.test(peek)) { delete body.generationConfig.thinkingConfig; res = await geminiCall(); }
  }
  if (!res.ok) {
    const e = await res.text().catch(() => "");
    if (res.status === 429 || res.status === 402 || res.status === 403) throw new ProviderUnavailableError("gemini", e.slice(0, 200), res.status);
    throw new Error(`Gemini stream ${res.status}: ${e.slice(0, 200)}`);
  }
  return geminiSseToTextStream(res.body!, opts.thinking);
}

export async function callGrokStream(messages: any[], system: string, key: string, model = "grok-3-mini"): Promise<ReadableStream<string>> {
  const res = await fetchStreamWithFailover("https://api.x.ai/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({ model, messages: [{ role: "system", content: system }, ...messages], max_tokens: 8192, temperature: 0.7, stream: true }),
  });
  if (!res.ok) {
    const e = await res.text();
    if (isUnfundedStatus(res.status, e)) throw new ProviderUnavailableError("grok", e.slice(0, 200), res.status);
    throw new Error(`Grok ${res.status}: ${e}`);
  }
  return oaiSseToTextStream(res.body!);
}

// ── Groq (~500 tok/s, generous free tier) ─────────────────────────────────
//
// `llama-3.3-70b-versatile` was pinned here and Groq has decommissioned it —
// verified against production, it answers
//   404 {"error":{"message":"The model `llama-3.3-70b-versatile` does not
//        exist or you do not have access to it.","code":"model_not_found"}}
// so this whole tier was dead across every function that uses the cascade.
//
// Unlike Gemini, Groq publishes no rolling `-latest` alias, so a pinned ID is
// unavoidable and will eventually rot again the same way. Reading it from the
// environment means the next decommission is a secret change in the Supabase
// dashboard rather than a redeploy of every function that bundles this module
// — which matters here specifically, because _shared is bundled per-function
// at deploy time and a change to this file does NOT redeploy its dependents.
export const GROQ_MODEL = Deno.env.get("GROQ_MODEL") ?? "llama-3.1-8b-instant";

export async function callGroq(messages: any[], system: string, key: string, model = GROQ_MODEL): Promise<string> {
  const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model,
      messages: [{ role: "system", content: system }, ...messages],
      max_tokens: 8192,
      temperature: 0.7,
    }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) {
    const e = await res.text();
    if (isUnfundedStatus(res.status, e)) throw new ProviderUnavailableError("groq", e.slice(0, 200), res.status);
    throw new Error(`Groq ${res.status}: ${e}`);
  }
  const d = await res.json();
  return d.choices?.[0]?.message?.content ?? "";
}

export async function callGroqStream(messages: any[], system: string, key: string, model = GROQ_MODEL): Promise<ReadableStream<string>> {
  const res = await fetchStreamWithFailover("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({ model, messages: [{ role: "system", content: system }, ...messages], max_tokens: 8192, temperature: 0.7, stream: true }),
  });
  if (!res.ok) {
    const e = await res.text();
    if (isUnfundedStatus(res.status, e)) throw new ProviderUnavailableError("groq", e.slice(0, 200), res.status);
    throw new Error(`Groq ${res.status}: ${e}`);
  }
  return oaiSseToTextStream(res.body!);
}

async function callWithFallbackStreamInner(
  primary: Provider,
  messages: any[],
  system: string,
  keys: { openai: string; claude: string; grok: string; gemini: string; groq: string; lovable?: string },
  useThinking = false,
  mode = "PRIME",
): Promise<{ stream: ReadableStream<string>; provider: string }> {
  const mU = mode.toUpperCase();
  await hydrateProviderHealth();
  // Health-key names match callWithFallback's (non-streaming) so a provider
  // marked unhealthy by one path is also skipped by the other — previously
  // this cascade never consulted or updated provider health at all, so a
  // request could keep re-attempting a provider that had just rate-limited
  // or errored moments earlier on the exact same isolate.
  // Tier 0b — Groq (~500 tok/s)
  if (keys.groq && mU !== "DEEP" && !isProviderUnhealthy("groq-llama")) {
    try { return { stream: await callGroqStream(messages, system, keys.groq), provider: GROQ_MODEL }; }
    catch (e: any) {
      if (e instanceof ProviderUnavailableError) markProviderUnhealthy("groq-llama", unfundedCooldownMs(e.status, e.reason), e.reason);
      console.warn(`[stream-fallback] Groq: ${e.message} → cascading`);
    }
  }
  // Tier 0 — Free Gemini (always attempted first)
  if (keys.gemini && !isProviderUnhealthy("gemini")) {
    try {
      const geminiOpts = {
        thinking: mU === "DEEP",
        grounding: ["WATCHTOWER", "GROUNDED"].includes(mU),
        codeExec: ["DATA", "CODEX", "RESEARCH"].includes(mU),
      };
      return { stream: await callGeminiStream(messages, system, keys.gemini, geminiOpts), provider: geminiOpts.thinking ? "gemini-2.5-thinking" : "gemini-flash-latest" };
    }
    catch (e: any) {
      if (e instanceof ProviderUnavailableError) markProviderUnhealthy("gemini", unfundedCooldownMs((e as any)?.status, String((e as any)?.reason ?? (e as any)?.message ?? "")), String((e as any)?.message ?? "").slice(0, 120));
      console.warn(`[stream-fallback] Gemini 2.5 Flash: ${e.message} → cascading`);
    }
  }
  // Tier 1 — Mode-designated provider
  if (primary === "claude" && keys.claude && !isProviderUnhealthy("claude")) {
    try {
      const stream = await callClaudeStream(messages, system, keys.claude, CLAUDE_SMART, useThinking);
      return { stream, provider: useThinking ? "claude-sonnet-thinking" : "claude-sonnet" };
    } catch (e: any) {
      console.warn(`[stream-fallback] claude: ${String(e?.message ?? e).replace(/(sk-|key[=:\s"]*)[A-Za-z0-9_\-*.]{6,}/gi, "$1[redacted]").slice(0, 240)} → ${e instanceof ProviderUnavailableError ? "cascading" : "cascading (non-quota)"}`);
      if (!(e instanceof ProviderUnavailableError)) console.warn(`[fallback] non-quota error, still cascading toward gateway: ${String(e?.message ?? e).slice(0, 200)}`);
      markProviderUnhealthy("claude", unfundedCooldownMs((e as any)?.status, String((e as any)?.reason ?? (e as any)?.message ?? "")), String((e as any)?.message ?? "").slice(0, 120));
    }
  }
  if (primary === "grok" && keys.grok && !isProviderUnhealthy("grok")) {
    try { return { stream: await callGrokStream(messages, system, keys.grok), provider: "grok" }; }
    catch (e: any) {
      console.warn(`[stream-fallback] grok: ${String(e?.message ?? e).replace(/(sk-|key[=:\s"]*)[A-Za-z0-9_\-*.]{6,}/gi, "$1[redacted]").slice(0, 240)} → ${e instanceof ProviderUnavailableError ? "cascading" : "cascading (non-quota)"}`);
      if (!(e instanceof ProviderUnavailableError)) console.warn(`[fallback] non-quota error, still cascading toward gateway: ${String(e?.message ?? e).slice(0, 200)}`);
      markProviderUnhealthy("grok", unfundedCooldownMs((e as any)?.status, String((e as any)?.reason ?? (e as any)?.message ?? "")), String((e as any)?.message ?? "").slice(0, 120));
    }
  }
  if (keys.claude && !isProviderUnhealthy("claude")) {
    try { return { stream: await callClaudeStream(messages, system, keys.claude, CLAUDE_FAST, false), provider: "claude-haiku" }; }
    catch (e: any) {
      console.warn(`[stream-fallback] claude: ${String(e?.message ?? e).replace(/(sk-|key[=:\s"]*)[A-Za-z0-9_\-*.]{6,}/gi, "$1[redacted]").slice(0, 240)} → ${e instanceof ProviderUnavailableError ? "cascading" : "cascading (non-quota)"}`);
      if (!(e instanceof ProviderUnavailableError)) console.warn(`[fallback] non-quota error, still cascading toward gateway: ${String(e?.message ?? e).slice(0, 200)}`);
      markProviderUnhealthy("claude", unfundedCooldownMs((e as any)?.status, String((e as any)?.reason ?? (e as any)?.message ?? "")), String((e as any)?.message ?? "").slice(0, 120));
    }
  }
  if (keys.openai && !isProviderUnhealthy("openai")) {
    try { return { stream: await callOpenAIStream(messages, system, keys.openai), provider: "openai-mini" }; }
    catch (e: any) {
      console.warn(`[stream-fallback] openai: ${String(e?.message ?? e).replace(/(sk-|key[=:\s"]*)[A-Za-z0-9_\-*.]{6,}/gi, "$1[redacted]").slice(0, 240)} → ${e instanceof ProviderUnavailableError ? "cascading" : "cascading (non-quota)"}`);
      if (!(e instanceof ProviderUnavailableError)) console.warn(`[fallback] non-quota error, still cascading toward gateway: ${String(e?.message ?? e).slice(0, 200)}`);
      markProviderUnhealthy("openai", unfundedCooldownMs((e as any)?.status, String((e as any)?.reason ?? (e as any)?.message ?? "")), String((e as any)?.message ?? "").slice(0, 120));
    }
  }
  if (keys.grok && !isProviderUnhealthy("grok")) {
    try { return { stream: await callGrokStream(messages, system, keys.grok), provider: "grok" }; }
    catch (e: any) {
      console.warn(`[stream-fallback] grok: ${String(e?.message ?? e).replace(/(sk-|key[=:\s"]*)[A-Za-z0-9_\-*.]{6,}/gi, "$1[redacted]").slice(0, 240)} → ${e instanceof ProviderUnavailableError ? "cascading" : "cascading (non-quota)"}`);
      if (!(e instanceof ProviderUnavailableError)) console.warn(`[fallback] non-quota error, still cascading toward gateway: ${String(e?.message ?? e).slice(0, 200)}`);
      markProviderUnhealthy("grok", unfundedCooldownMs((e as any)?.status, String((e as any)?.reason ?? (e as any)?.message ?? "")), String((e as any)?.message ?? "").slice(0, 120));
    }
  }
  // Lovable AI Gateway — true last resort, mirrors callWithFallback. See the
  // comment on that function's Tier 7 for why this moved down from tier 0c.
  if (keys.lovable && !isProviderUnhealthy("lovable")) {
    try { return { stream: await callLovableStream(messages, system, keys.lovable, { thinking: mU === "DEEP" }), provider: "lovable-gateway" }; }
    catch (e: any) {
      if (e instanceof ProviderUnavailableError) markProviderUnhealthy("lovable", e.status === 429 ? 60_000 : 300_000);
      console.warn(`[stream-fallback] Lovable gateway: ${e.message}`);
    }
  }
  console.error("[stream-fallback] every provider failed or was skipped as unhealthy");
  throw new Error("All AI providers unavailable for streaming (no funded keys).");
}

export async function callWithFallback(
  primary: Provider,
  messages: any[],
  system: string,
  keys: { openai: string; claude: string; grok: string; gemini: string; groq: string; lovable?: string },
  useThinking = false,
  mode = "PRIME",
  premiumFirst = false,
): Promise<{ content: string; provider: string }> {
  const t0 = Date.now();
  const inChars = system.length + messages.reduce((n: number, m: any) => n + (typeof m.content === "string" ? m.content.length : JSON.stringify(m.content ?? "").length), 0);
  try {
    const r = await callWithFallbackInner(primary, messages, system, keys, useThinking, mode, premiumFirst);
    logAiUsage({ lane: premiumFirst ? "interactive" : "background", system, provider: r.provider, ms: Date.now() - t0, inChars, outChars: r.content?.length ?? 0, ok: true });
    return r;
  } catch (err: any) {
    logAiUsage({ lane: premiumFirst ? "interactive" : "background", system, provider: "none", ms: Date.now() - t0, inChars, outChars: 0, ok: false, error: String(err?.message ?? err) });
    throw err;
  }
}

export async function callWithFallbackStream(
  primary: Provider,
  messages: any[],
  system: string,
  keys: { openai: string; claude: string; grok: string; gemini: string; groq: string; lovable?: string },
  useThinking = false,
  mode = "PRIME",
): Promise<{ stream: ReadableStream<string>; provider: string }> {
  const t0 = Date.now();
  const inChars = system.length + messages.reduce((n: number, m: any) => n + (typeof m.content === "string" ? m.content.length : JSON.stringify(m.content ?? "").length), 0);
  try {
    const r = await callWithFallbackStreamInner(primary, messages, system, keys, useThinking, mode);
    // ms = time to the first usable stream (provider search included); output length is not known yet.
    logAiUsage({ lane: "stream", system, provider: r.provider, ms: Date.now() - t0, inChars, outChars: null, ok: true });
    return r;
  } catch (err: any) {
    logAiUsage({ lane: "stream", system, provider: "none", ms: Date.now() - t0, inChars, outChars: 0, ok: false, error: String(err?.message ?? err) });
    throw err;
  }
}

// ============================================================
// LOVABLE AI GATEWAY ADAPTER + UNIVERSAL ENTRYPOINT
// Every edge function that needs text completion should call
// `aiComplete` (or `aiCompleteStream`) instead of hitting a
// single provider directly, so one provider outage / 402 / 429
// can never produce a user-facing 500.
// ============================================================

export const LOVABLE_GATEWAY_URL = "https://ai.gateway.lovable.dev/v1/chat/completions";
export const LOVABLE_DEFAULT_MODEL = "google/gemini-3.6-flash";

export interface LovableOpts { model?: string; maxTokens?: number; thinking?: boolean; temperature?: number }

function lovableBody(messages: any[], system: string, opts: LovableOpts, stream: boolean) {
  return JSON.stringify({
    model: opts.model ?? LOVABLE_DEFAULT_MODEL,
    messages: [{ role: "system", content: system }, ...messages],
    max_tokens: opts.maxTokens ?? (opts.thinking ? 8192 : 4096),
    temperature: opts.temperature ?? 0.8,
    ...(stream ? { stream: true } : {}),
  });
}

function lovableHeaders(key: string) {
  return {
    "Content-Type": "application/json",
    // The gateway authenticates on this header — never `Authorization: Bearer`.
    "Lovable-API-Key": key,
    "X-Lovable-AIG-SDK": "fetch",
  };
}

export async function callLovable(messages: any[], system: string, key: string, opts: LovableOpts = {}): Promise<string> {
  // Every other adapter in this file bounds its request (OpenAI/Grok/Groq at
  // 30s, Claude at 45-60s) specifically so a hung provider cascades to the
  // next tier instead of stalling the whole call indefinitely. This one had
  // no timeout at all — the true-last-resort tier (see callWithFallback's
  // Tier 7 comment) could hang the entire request with nothing left to fall
  // back to.
  const res = await fetch(LOVABLE_GATEWAY_URL, {
    method: "POST",
    headers: lovableHeaders(key),
    body: lovableBody(messages, system, opts, false),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) {
    const errText = await res.text();
    if (isUnfundedStatus(res.status, errText)) throw new ProviderUnavailableError("lovable", errText.slice(0, 200), res.status);
    throw new ProviderUnavailableError("lovable", errText.slice(0, 200), res.status);
  }
  const d = await res.json();
  return d.choices?.[0]?.message?.content ?? "";
}

export async function callLovableStream(messages: any[], system: string, key: string, opts: LovableOpts = {}): Promise<ReadableStream<string>> {
  // See callLovable's comment — this streaming variant had the same missing
  // timeout every other streaming adapter in this file already guards against
  // via fetchStreamWithFailover.
  const res = await fetchStreamWithFailover(LOVABLE_GATEWAY_URL, {
    method: "POST",
    headers: lovableHeaders(key),
    body: lovableBody(messages, system, opts, true),
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new ProviderUnavailableError("lovable", errText.slice(0, 200), res.status);
  }
  return oaiSseToTextStream(res.body!);
}

/** Read every provider key this project supports from the function environment. */
export function getProviderKeys(): { openai: string; claude: string; grok: string; gemini: string; groq: string; lovable: string } {
  return {
    gemini:  Deno.env.get("GEMINI_API_KEY") ?? Deno.env.get("GOOGLE_API_KEY") ?? "",
    groq:    Deno.env.get("GROQ_API_KEY") ?? "",
    lovable: Deno.env.get("LOVABLE_API_KEY") ?? "",
    openai:  Deno.env.get("OPENAI_API") ?? Deno.env.get("OPENAI_API_KEY") ?? "",
    claude:  Deno.env.get("ANTHROPIC_API_KEY") ?? "",
    grok:    Deno.env.get("XAI_API_KEY") ?? Deno.env.get("GROK_API_KEY") ?? "",
  };
}

export interface AiCompleteOpts {
  system?: string;
  user?: string;
  messages?: any[];
  mode?: string;
  thinking?: boolean;
  /** Try the Lovable AI Gateway before the project's own free keys. */
  preferLovable?: boolean;
  /**
   * Try the premium model before the cheap paid tiers. Off by default; set it
   * on interactive chat surfaces, where answer quality is the product. Leave
   * it off for background jobs — see callWithFallback's premiumFirst.
   */
  premiumFirst?: boolean;
}

/**
 * Universal free-first text completion.
 * Order: free Gemini 2.0 Flash → Flash-Lite → Groq Llama → Lovable Gateway →
 *        paid Gemini 2.5 → mode provider → OpenAI → Claude → Grok.
 * Throws only when every configured provider is unavailable.
 */
export async function aiComplete(opts: AiCompleteOpts): Promise<{ content: string; provider: string }> {
  const system = opts.system ?? "You are a helpful assistant.";
  const messages = opts.messages ?? [{ role: "user", content: opts.user ?? "" }];
  const mode = opts.mode ?? (opts.thinking ? "DEEP" : "PRIME");
  const keys = getProviderKeys();
  const primary = routeToProvider(mode, typeof messages.at(-1)?.content === "string" ? messages.at(-1).content : "");

  if (opts.preferLovable && keys.lovable && !isProviderUnhealthy("lovable")) {
    try {
      return { content: await callLovable(messages, system, keys.lovable, { thinking: opts.thinking }), provider: "lovable-gateway" };
    } catch (err: any) {
      if (err instanceof ProviderUnavailableError) markProviderUnhealthy("lovable", err.status === 429 ? 60_000 : 300_000);
      console.warn(`[aiComplete] lovable gateway failed (${err.message}) → free cascade`);
    }
  }

  return await callWithFallback(primary, messages, system, keys, !!opts.thinking, mode, !!opts.premiumFirst);
}

/** Streaming variant of `aiComplete`. */
export async function aiCompleteStream(opts: AiCompleteOpts): Promise<{ stream: ReadableStream<string>; provider: string }> {
  const system = opts.system ?? "You are a helpful assistant.";
  const messages = opts.messages ?? [{ role: "user", content: opts.user ?? "" }];
  const mode = opts.mode ?? (opts.thinking ? "DEEP" : "PRIME");
  const keys = getProviderKeys();
  const primary = routeToProvider(mode, typeof messages.at(-1)?.content === "string" ? messages.at(-1).content : "");
  return await callWithFallbackStream(primary, messages, system, keys, !!opts.thinking, mode);
}

// ============================================================
// MEDIA GENERATION HELPERS
// Free/credit-first cascades for image and video generation.
// These are shared so mavis-image-gen, mavis-video-gen, and any
// future media functions all degrade gracefully through the same
// provider tiers. NSFW providers are never silently selected; they
// require an explicit provider:"promptchan" or nsfw:true request.
// ============================================================

export interface ImageGenOpts {
  prompt: string;
  size?: string;
  quality?: string;
  aspect_ratio?: string;
  width?: number;
  height?: number;
  provider?: string; // explicit provider override
  nsfw?: boolean;
}

export interface ImageGenResult {
  url: string;
  provider: string;
  notes: string[];
  revised_prompt?: string;
}

function parseImageDimensions(size?: string, width?: number, height?: number): [number, number] {
  if (width && height) return [width, height];
  const [w, h] = (size ?? "1024x1024").split("x").map(Number);
  return [w || 1024, h || 1024];
}

function normalizeOpenAiImageSize(size?: string): string {
  const allowed = new Set(["1024x1024", "1024x1536", "1536x1024", "auto"]);
  if (size && allowed.has(size)) return size;
  if (size === "1024x1792") return "1024x1536";
  if (size === "1792x1024") return "1536x1024";
  return "1024x1024";
}

function normalizeOpenAiImageQuality(quality?: string): string {
  const normalized = (quality ?? "low").toLowerCase();
  if (["low", "medium", "high", "auto"].includes(normalized)) return normalized;
  if (normalized === "hd") return "high";
  if (normalized === "standard") return "low";
  return "low";
}

function normalizeAspectRatio(size?: string, aspect_ratio?: string): string {
  if (aspect_ratio) return aspect_ratio;
  const [w, h] = parseImageDimensions(size);
  if (w === h) return "1:1";
  if (Math.abs(w / h - 16 / 9) < 0.05) return "16:9";
  if (Math.abs(w / h - 9 / 16) < 0.05) return "9:16";
  if (Math.abs(w / h - 4 / 3) < 0.05) return "4:3";
  if (Math.abs(w / h - 3 / 4) < 0.05) return "3:4";
  return w > h ? "16:9" : "9:16";
}

async function lovableImage(prompt: string): Promise<string | null> {
  const key = getProviderKeys().lovable;
  if (!key) return null;
  try {
    const res = await fetch("https://ai.gateway.lovable.dev/v1/images/generations", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${key}`,
        "X-Lovable-AIG-SDK": "fetch",
      },
      body: JSON.stringify({
        model: "google/gemini-3.1-flash-image",
        messages: [{ role: "user", content: prompt.slice(0, 2000) }],
        modalities: ["image", "text"],
      }),
    });
    if (!res.ok) {
      const err = await res.text().catch(() => "");
      if (isUnfundedStatus(res.status, err)) throw new ProviderUnavailableError("lovable-image", err.slice(0, 200), res.status);
      throw new Error(`Lovable image ${res.status}: ${err.slice(0, 200)}`);
    }
    const data = await res.json();
    const b64 = data?.data?.[0]?.b64_json;
    return b64 ? `data:image/png;base64,${b64}` : null;
  } catch (e) {
    throw e;
  }
}

function pollinationsImage(prompt: string, size?: string): string {
  const [w, h] = parseImageDimensions(size);
  const encoded = encodeURIComponent(prompt.trim().slice(0, 500));
  const seed = Math.floor(Date.now() % 100000);
  return `https://image.pollinations.ai/prompt/${encoded}?width=${w}&height=${h}&model=flux&nologo=true&enhance=true&seed=${seed}`;
}

async function imagen4Image(prompt: string, aspectRatio: string): Promise<string> {
  const key = getProviderKeys().gemini;
  if (!key) throw new ProviderUnavailableError("imagen-4", "GEMINI_API_KEY missing", 400);
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/imagen-4.0-generate-preview-06-06:predict?key=${key}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        instances: [{ prompt: prompt.trim().slice(0, 2000) }],
        parameters: { sampleCount: 1, aspectRatio, safetyFilterLevel: "block_some" },
      }),
    },
  );
  if (!res.ok) {
    const err = await res.text();
    if (res.status === 429 || res.status === 403) throw new ProviderUnavailableError("imagen-4", err.slice(0, 200), res.status);
    throw new Error(`Imagen 4 ${res.status}: ${err.slice(0, 200)}`);
  }
  const data = await res.json();
  const b64 = data?.predictions?.[0]?.bytesBase64Encoded;
  if (!b64) throw new Error("Imagen 4 returned no image data");
  return `data:image/png;base64,${b64}`;
}

async function fluxProImage(prompt: string, size?: string): Promise<string> {
  const key = Deno.env.get("FAL_AI_API_KEY") ?? Deno.env.get("FAL_API_KEY") ?? "";
  if (!key) throw new ProviderUnavailableError("flux-pro", "FAL key missing", 400);
  const [w, h] = parseImageDimensions(size);
  const ratio = normalizeAspectRatio(size);
  const res = await fetch("https://fal.run/fal-ai/flux-pro/v1.1-ultra", {
    method: "POST",
    headers: { Authorization: `Key ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      prompt: prompt.trim().slice(0, 2000),
      aspect_ratio: ratio,
      num_images: 1,
      safety_tolerance: "6",
      output_format: "png",
      raw: false,
      enable_safety_checker: false,
    }),
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`FLUX Pro Ultra ${res.status}: ${err.slice(0, 200)}`);
  }
  const data = await res.json();
  const url = data?.images?.[0]?.url;
  if (!url) throw new Error("FLUX Pro returned no image");
  return url;
}

async function openaiImage(prompt: string, size?: string, quality?: string): Promise<string> {
  const key = getProviderKeys().openai;
  if (!key) throw new ProviderUnavailableError("openai-image", "OpenAI key missing", 400);
  const res = await fetch("https://api.openai.com/v1/images/generations", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model: "gpt-image-1",
      prompt: prompt.trim(),
      n: 1,
      size: normalizeOpenAiImageSize(size),
      quality: normalizeOpenAiImageQuality(quality),
    }),
  });
  if (!res.ok) {
    const err = await res.text();
    if (isUnfundedStatus(res.status, err)) throw new ProviderUnavailableError("openai-image", err.slice(0, 200), res.status);
    throw new Error(`gpt-image-1 ${res.status}: ${err.slice(0, 200)}`);
  }
  const data = await res.json();
  const b64 = data.data?.[0]?.b64_json;
  const url = data.data?.[0]?.url;
  if (b64) return `data:image/png;base64,${b64}`;
  if (url) return url;
  throw new Error("gpt-image-1 returned no image");
}

async function modelsLabImage(prompt: string, size?: string): Promise<string> {
  const key = Deno.env.get("MODELSLAB_API_KEY") ?? "";
  if (!key) throw new ProviderUnavailableError("modelslab", "MODELSLAB_API_KEY missing", 400);
  const [w, h] = parseImageDimensions(size);
  const res = await fetch("https://modelslab.com/api/v6/realtime/text2img", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      key,
      prompt: prompt.trim().slice(0, 2000),
      negative_prompt: "blurry, low quality, watermark, text, deformed",
      width: String(w),
      height: String(h),
      samples: "1",
      safety_checker: "no",
      enhance_prompt: "yes",
    }),
  });
  if (!res.ok) throw new Error(`ModelsLab ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  if (data?.status === "error") throw new Error("ModelsLab returned error status");
  const url = Array.isArray(data?.output) ? data.output[0] : data?.output;
  if (typeof url !== "string") throw new Error("ModelsLab returned no image URL");
  return url;
}

async function stableDiffusionImage(prompt: string, size?: string): Promise<string> {
  const url = Deno.env.get("STABLE_DIFFUSION_URL") ?? "";
  if (!url) throw new ProviderUnavailableError("stable-diffusion", "STABLE_DIFFUSION_URL missing", 400);
  const [w, h] = parseImageDimensions(size);
  const res = await fetch(`${url}/sdapi/v1/txt2img`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      prompt: prompt.slice(0, 1000),
      negative_prompt: "blurry, low quality, watermark, text, deformed, distorted",
      steps: 20,
      width: w,
      height: h,
      cfg_scale: 7,
      sampler_name: "DPM++ 2M",
      n_iter: 1,
      batch_size: 1,
    }),
  });
  if (!res.ok) throw new Error(`Stable Diffusion ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  const b64 = data.images?.[0];
  if (!b64) throw new Error("Stable Diffusion returned no image");
  return `data:image/png;base64,${b64}`;
}

async function promptchanImage(prompt: string): Promise<string> {
  const key = Deno.env.get("PROMPTCHAN_API_KEY") ?? "";
  const base = Deno.env.get("PROMPTCHAN_API_BASE") ?? "https://prod.aicloudnetservices.com";
  if (!key) throw new ProviderUnavailableError("promptchan", "PROMPTCHAN_API_KEY missing", 400);
  const res = await fetch(`${base}/api/external/create`, {
    method: "POST",
    headers: { "x-api-key": key, "Content-Type": "application/json" },
    body: JSON.stringify({ prompt: prompt.trim().slice(0, 2000), style: "Hyperanime" }),
  });
  if (!res.ok) throw new Error(`PromptChan ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  const b64 = data?.image;
  if (!b64) throw new Error("PromptChan returned no image data");
  return `data:image/png;base64,${b64}`;
}

/** Image generation cascade. Free/credit providers first, then paid fallbacks, then guaranteed-free Pollinations. */
export async function generateImageCascade(opts: ImageGenOpts): Promise<ImageGenResult> {
  const notes: string[] = [];
  const explicit = typeof opts.provider === "string" ? opts.provider.toLowerCase() : undefined;

  // Helper that catches ProviderUnavailableError and records a note, returning null.
  // fn may itself resolve to null — several image providers return null rather
  // than throwing when they have nothing to give. Declaring the parameter as
  // `() => Promise<string>` made every one of those call sites a type error
  // while the runtime handled them fine (the `if (url)` below already covers
  // null). Widened to match what the callers actually pass.
  const tryProvider = async (name: string, fn: () => Promise<string | null>): Promise<string | null> => {
    try {
      const url = await fn();
      if (url) return url;
      notes.push(`${name}: returned empty`);
      return null;
    } catch (e: any) {
      notes.push(`${name}: ${e.message ?? String(e)}`);
      return null;
    }
  };

  // Explicit provider override is honoured first, but if it fails we still
  // fall through to the cascade so a UI selection never becomes a hard failure.
  if (explicit && explicit !== "auto") {
    if (explicit === "lovable" || explicit === "gemini-image") {
      const url = await tryProvider("lovable", () => lovableImage(opts.prompt));
      if (url) return { url, provider: "lovable-ai", notes };
    } else if (explicit === "flux-pro" || explicit === "flux") {
      const url = await tryProvider("flux-pro", () => fluxProImage(opts.prompt, opts.size));
      if (url) return { url, provider: "flux-pro", notes };
    } else if (explicit === "imagen-4" || explicit === "imagen") {
      const url = await tryProvider("imagen-4", () => imagen4Image(opts.prompt, normalizeAspectRatio(opts.size, opts.aspect_ratio)));
      if (url) return { url, provider: "imagen-4", notes };
    } else if (explicit === "openai" || explicit === "gpt-image-1" || explicit === "dalle") {
      const url = await tryProvider("openai", () => openaiImage(opts.prompt, opts.size, opts.quality));
      if (url) return { url, provider: "openai-gpt-image-1", notes };
    } else if (explicit === "modelslab" || explicit === "seedream") {
      const url = await tryProvider("modelslab", () => modelsLabImage(opts.prompt, opts.size));
      if (url) return { url, provider: "modelslab", notes };
    } else if (explicit === "stable-diffusion" || explicit === "sd") {
      const url = await tryProvider("stable-diffusion", () => stableDiffusionImage(opts.prompt, opts.size));
      if (url) return { url, provider: "stable-diffusion", notes };
    } else if (explicit === "promptchan" || explicit === "nsfw") {
      const url = await tryProvider("promptchan", () => promptchanImage(opts.prompt));
      if (url) return { url, provider: "promptchan", notes };
    } else if (explicit === "pollinations") {
      return { url: pollinationsImage(opts.prompt, opts.size), provider: "pollinations-flux", notes };
    }
    notes.push(`${explicit}: unknown explicit provider; falling back to cascade`);
  }

  // Tier 1: Lovable AI Gateway (workspace-credit backed, high quality).
  const lovableUrl = await tryProvider("lovable", () => lovableImage(opts.prompt));
  if (lovableUrl) return { url: lovableUrl, provider: "lovable-ai", notes };

  // Tier 2: Free Gemini/Imagen when a direct free key is available.
  const geminiUrl = await tryProvider("imagen-4", () => imagen4Image(opts.prompt, normalizeAspectRatio(opts.size, opts.aspect_ratio)));
  if (geminiUrl) return { url: geminiUrl, provider: "imagen-4", notes };

  // Tier 3: Pollinations is always free and requires no keys.
  const pollinationsUrl = await tryProvider("pollinations", () => Promise.resolve(pollinationsImage(opts.prompt, opts.size)));
  if (pollinationsUrl) return { url: pollinationsUrl, provider: "pollinations-flux", notes };

  // Tier 4: Paid fallbacks (only attempted if their keys are configured).
  const fluxUrl = await tryProvider("flux-pro", () => fluxProImage(opts.prompt, opts.size));
  if (fluxUrl) return { url: fluxUrl, provider: "flux-pro", notes };

  const openaiUrl = await tryProvider("openai", () => openaiImage(opts.prompt, opts.size, opts.quality));
  if (openaiUrl) return { url: openaiUrl, provider: "openai-gpt-image-1", notes };

  const modelslabUrl = await tryProvider("modelslab", () => modelsLabImage(opts.prompt, opts.size));
  if (modelslabUrl) return { url: modelslabUrl, provider: "modelslab", notes };

  const sdUrl = await tryProvider("stable-diffusion", () => stableDiffusionImage(opts.prompt, opts.size));
  if (sdUrl) return { url: sdUrl, provider: "stable-diffusion", notes };

  // Tier 5: NSFW-capable explicit opt-in only.
  if (opts.nsfw) {
    const pcUrl = await tryProvider("promptchan", () => promptchanImage(opts.prompt));
    if (pcUrl) return { url: pcUrl, provider: "promptchan", notes };
  }

  throw new Error("All image providers unavailable. No LOVABLE_API_KEY, GEMINI_API_KEY, or paid keys configured, and no explicit provider succeeded.");
}

// ============================================================
// VIDEO GENERATION HELPERS
// ============================================================

export type VideoAspectRatio = "16:9" | "9:16" | "1:1";

export interface VideoGenOpts {
  prompt: string;
  duration?: number;
  aspect_ratio?: string;
  provider?: string;
  image_url?: string;
  model?: string;
}

export interface VideoGenResult {
  status: "processing" | "complete";
  url?: string;
  request_id?: string;
  operation_name?: string;
  poll_url?: string;
  provider: string;
  notes: string[];
  attempts?: Array<{ provider: string; error: string }>;
  /** Percent complete, when the provider reports it (promptchan does). */
  progress?: number;
}

function videoAspectRatio(aspect_ratio?: string): VideoAspectRatio {
  if (aspect_ratio === "16:9" || aspect_ratio === "9:16" || aspect_ratio === "1:1") return aspect_ratio;
  return "16:9";
}

async function veoVideoSubmit(prompt: string, aspect_ratio: VideoAspectRatio): Promise<{ operation_name: string; provider: string }> {
  const key = getProviderKeys().gemini;
  if (!key) throw new ProviderUnavailableError("veo", "GEMINI_API_KEY missing", 400);
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/veo-3.0-generate-001:predictLongRunning?key=${key}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ instances: [{ prompt }], parameters: { aspectRatio: aspect_ratio, sampleCount: 1 } }),
    },
  );
  if (!res.ok) {
    const err = await res.text();
    if (res.status === 429 || res.status === 403) throw new ProviderUnavailableError("veo", err.slice(0, 200), res.status);
    throw new Error(`Veo submit ${res.status}: ${err.slice(0, 200)}`);
  }
  const data = await res.json();
  const operation_name: string = data.name;
  if (!operation_name) throw new Error("Veo returned no operation name");
  return { operation_name, provider: "veo" };
}

export async function veoVideoPoll(operation_name: string): Promise<VideoGenResult> {
  const key = getProviderKeys().gemini;
  if (!key) throw new Error("GEMINI_API_KEY missing for Veo poll");
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/${operation_name}?key=${key}`,
    { headers: { "Content-Type": "application/json" } },
  );
  if (!res.ok) throw new Error(`Veo poll ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  if (data.done) {
    if (data.error) throw new Error(`Veo operation failed: ${JSON.stringify(data.error)}`);
    const videoUri = data.response?.predictions?.[0]?.video?.uri ?? data.response?.predictions?.[0]?.videoUri;
    if (!videoUri) throw new Error("Veo operation done but no video URI found");
    return { status: "complete", url: videoUri, provider: "veo", notes: [] };
  }
  return { status: "processing", operation_name, provider: "veo", notes: [] };
}

async function falVideoSubmit(prompt: string, duration: number, aspect_ratio: VideoAspectRatio, model?: string): Promise<{ request_id: string; poll_url: string; provider: string }> {
  const key = Deno.env.get("FAL_API_KEY") ?? Deno.env.get("FAL_AI_API_KEY") ?? "";
  if (!key) throw new ProviderUnavailableError("fal", "FAL key missing", 400);
  const falModel = model ?? "fal-ai/veo3";
  const endpoint = `https://queue.fal.run/${falModel}`;
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { Authorization: `Key ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ prompt, duration, aspect_ratio }),
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`fal.ai submit ${res.status}: ${err.slice(0, 200)}`);
  }
  const data = await res.json();
  const request_id: string = data.request_id;
  if (!request_id) throw new Error("fal.ai returned no request_id");
  return { request_id, poll_url: `https://queue.fal.run/${falModel}/${request_id}`, provider: "fal" };
}

export async function falVideoPoll(request_id: string, model?: string): Promise<VideoGenResult> {
  const key = Deno.env.get("FAL_API_KEY") ?? Deno.env.get("FAL_AI_API_KEY") ?? "";
  const falModel = model ?? "fal-ai/veo3";
  const res = await fetch(`https://queue.fal.run/${falModel}/${request_id}`, { headers: { Authorization: `Key ${key}` } });
  if (!res.ok) throw new Error(`fal.ai poll ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  if (data.status === "COMPLETED" || data.video?.url) {
    const url = data.video?.url ?? data.output?.video?.url;
    if (!url) throw new Error("fal.ai job complete but no video URL found");
    return { status: "complete", url, provider: "fal", notes: [] };
  }
  if (data.status === "FAILED" || data.error) throw new Error(`fal.ai job failed: ${data.error ?? "unknown error"}`);
  return { status: "processing", request_id, provider: "fal", notes: [] };
}

async function klingVideoSubmit(prompt: string, duration: number, aspect_ratio: VideoAspectRatio): Promise<{ request_id: string; provider: string }> {
  const key = Deno.env.get("FAL_API_KEY") ?? Deno.env.get("FAL_AI_API_KEY") ?? "";
  if (!key) throw new ProviderUnavailableError("kling", "FAL key missing", 400);
  const res = await fetch("https://queue.fal.run/fal-ai/kling-video/v2.1/standard/text-to-video", {
    method: "POST",
    headers: { Authorization: `Key ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      prompt: prompt.slice(0, 2500),
      duration: String(Math.min(duration, 10)),
      aspect_ratio,
      negative_prompt: "blurry, low quality, watermark, text overlay, distorted",
    }),
  });
  if (!res.ok) throw new Error(`Kling submit ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  if (!data.request_id) throw new Error("Kling returned no request_id");
  return { request_id: data.request_id, provider: "kling" };
}

export async function klingVideoPoll(request_id: string): Promise<VideoGenResult> {
  const key = Deno.env.get("FAL_API_KEY") ?? Deno.env.get("FAL_AI_API_KEY") ?? "";
  const res = await fetch(
    `https://queue.fal.run/fal-ai/kling-video/v2.1/standard/text-to-video/${request_id}`,
    { headers: { Authorization: `Key ${key}` }, signal: AbortSignal.timeout(10_000) },
  );
  if (!res.ok) throw new Error(`Kling poll ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  if (data.status === "COMPLETED" || data.video?.url) {
    const url = data.video?.url ?? data.output?.video?.url;
    if (!url) throw new Error("Kling complete but no video URL");
    return { status: "complete", url, provider: "kling", notes: [] };
  }
  if (data.status === "FAILED") throw new Error(`Kling job failed: ${data.error ?? "unknown"}`);
  return { status: "processing", request_id, provider: "kling", notes: [] };
}

async function runwayVideoSubmit(prompt: string, aspect_ratio: VideoAspectRatio, image_url?: string): Promise<{ request_id: string; provider: string }> {
  const key = Deno.env.get("FAL_API_KEY") ?? Deno.env.get("FAL_AI_API_KEY") ?? "";
  if (!key) throw new ProviderUnavailableError("runway", "FAL key missing", 400);
  const ratioMap: Record<VideoAspectRatio, string> = { "16:9": "1280:720", "9:16": "720:1280", "1:1": "960:960" };
  const res = await fetch("https://queue.fal.run/fal-ai/runway-gen3/turbo/image-to-video", {
    method: "POST",
    headers: { Authorization: `Key ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      prompt: prompt.slice(0, 1000),
      ratio: ratioMap[aspect_ratio] ?? "1280:720",
      ...(image_url ? { image_url } : {}),
    }),
  });
  if (!res.ok) throw new Error(`Runway submit ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  if (!data.request_id) throw new Error("Runway returned no request_id");
  return { request_id: data.request_id, provider: "runway" };
}

export async function runwayVideoPoll(request_id: string): Promise<VideoGenResult> {
  const key = Deno.env.get("FAL_API_KEY") ?? Deno.env.get("FAL_AI_API_KEY") ?? "";
  const res = await fetch(
    `https://queue.fal.run/fal-ai/runway-gen3/turbo/image-to-video/${request_id}`,
    { headers: { Authorization: `Key ${key}` }, signal: AbortSignal.timeout(10_000) },
  );
  if (!res.ok) throw new Error(`Runway poll ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  if (data.status === "COMPLETED" || data.video?.url) {
    const url = data.video?.url ?? data.output?.url;
    if (!url) throw new Error("Runway complete but no video URL");
    return { status: "complete", url, provider: "runway", notes: [] };
  }
  if (data.status === "FAILED") throw new Error(`Runway job failed: ${data.error ?? "unknown"}`);
  return { status: "processing", request_id, provider: "runway", notes: [] };
}

async function modelsLabVideoSubmit(prompt: string, duration: number, aspect_ratio: VideoAspectRatio): Promise<VideoGenResult> {
  const key = Deno.env.get("MODELSLAB_API_KEY") ?? "";
  if (!key) throw new ProviderUnavailableError("modelslab", "MODELSLAB_API_KEY missing", 400);
  const ratioMap: Record<VideoAspectRatio, [number, number]> = {
    "16:9": [1024, 576],
    "9:16": [576, 1024],
    "1:1": [768, 768],
  };
  const [width, height] = ratioMap[aspect_ratio] ?? [1024, 576];
  const res = await fetch("https://modelslab.com/api/v6/video/text2video", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      key,
      prompt: prompt.slice(0, 2000),
      negative_prompt: "blurry, low quality, watermark, distorted",
      width,
      height,
      num_frames: Math.min(Math.max(duration * 8, 16), 64),
      num_inference_steps: 20,
      guidance_scale: 7,
      output_type: "mp4",
    }),
  });
  if (!res.ok) throw new Error(`ModelsLab submit ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  if (data?.status === "success") {
    const url = Array.isArray(data.output) ? data.output[0] : data.output;
    return { status: "complete", url, provider: "modelslab", notes: [] };
  }
  if (data?.status === "processing") {
    return { status: "processing", request_id: String(data.id ?? data.fetch_result ?? ""), provider: "modelslab", notes: [] };
  }
  throw new Error(`ModelsLab error: ${data?.message ?? JSON.stringify(data).slice(0, 200)}`);
}

export async function modelsLabVideoPoll(request_id: string): Promise<VideoGenResult> {
  const key = Deno.env.get("MODELSLAB_API_KEY") ?? "";
  const fetchUrl = request_id.startsWith("http") ? request_id : `https://modelslab.com/api/v6/video/fetch/${request_id}`;
  const res = await fetch(fetchUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ key }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`ModelsLab poll ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  if (data?.status === "success") {
    const url = Array.isArray(data.output) ? data.output[0] : data.output;
    return { status: "complete", url, provider: "modelslab", notes: [] };
  }
  if (data?.status === "processing") return { status: "processing", request_id, provider: "modelslab", notes: [] };
  throw new Error(`ModelsLab failed: ${data?.message ?? "unknown"}`);
}

async function promptchanVideoSubmit(prompt: string, aspect_ratio: VideoAspectRatio): Promise<{ request_id: string; provider: string }> {
  const key = Deno.env.get("PROMPTCHAN_API_KEY") ?? "";
  const base = Deno.env.get("PROMPTCHAN_API_BASE") ?? "https://prod.aicloudnetservices.com";
  if (!key) throw new ProviderUnavailableError("promptchan", "PROMPTCHAN_API_KEY missing", 400);
  const aspectMap: Record<VideoAspectRatio, string> = { "16:9": "Landscape", "9:16": "Portrait", "1:1": "Square" };
  const res = await fetch(`${base}/api/external/video_v4/submit`, {
    method: "POST",
    headers: { "x-api-key": key, "Content-Type": "application/json" },
    body: JSON.stringify({ prompt: prompt.trim(), aspect: aspectMap[aspect_ratio] ?? "Portrait" }),
  });
  if (!res.ok) throw new Error(`PromptChan video submit ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  if (!data.request_id) throw new Error("PromptChan returned no request_id");
  return { request_id: data.request_id, provider: "promptchan" };
}

export async function promptchanVideoPoll(request_id: string): Promise<VideoGenResult> {
  const key = Deno.env.get("PROMPTCHAN_API_KEY") ?? "";
  const base = Deno.env.get("PROMPTCHAN_API_BASE") ?? "https://prod.aicloudnetservices.com";
  const statusRes = await fetch(`${base}/api/external/video_v4/status_with_logs/${encodeURIComponent(request_id)}`, {
    headers: { "x-api-key": key },
    signal: AbortSignal.timeout(15_000),
  });
  if (!statusRes.ok) throw new Error(`PromptChan video status ${statusRes.status}: ${(await statusRes.text()).slice(0, 200)}`);
  const statusData = await statusRes.json();
  const progress = Number(statusData?.progress ?? 0);
  const queueLength = Number(statusData?.current_queue_length ?? 0);
  if (queueLength > 0 && progress < 100) return { status: "processing", request_id, provider: "promptchan", notes: [], progress };

  const resultRes = await fetch(`${base}/api/external/video_v4/result/${encodeURIComponent(request_id)}`, {
    headers: { "x-api-key": key },
    signal: AbortSignal.timeout(15_000),
  });
  if (resultRes.ok) {
    const resultData = await resultRes.json();
    const url = Array.isArray(resultData?.video) ? resultData.video[0] : undefined;
    if (resultData?.status === "success" && url) return { status: "complete", url, provider: "promptchan", notes: [] };
  }
  return { status: "processing", request_id, provider: "promptchan", notes: [] };
}

/** Video generation cascade. Free Gemini Veo first, then paid fallbacks. */
export async function submitVideoCascade(opts: VideoGenOpts): Promise<VideoGenResult> {
  const attempts: Array<{ provider: string; error: string }> = [];
  const notes: string[] = [];
  const duration = opts.duration ?? 5;
  const aspect = videoAspectRatio(opts.aspect_ratio);
  const explicit = typeof opts.provider === "string" ? opts.provider.toLowerCase() : undefined;

  const tryProvider = async (name: string, fn: () => Promise<VideoGenResult>): Promise<VideoGenResult | null> => {
    try {
      const result = await fn();
      if (result.status === "complete" || result.status === "processing") return result;
      attempts.push({ provider: name, error: "empty result" });
      return null;
    } catch (e: any) {
      const msg = e instanceof Error ? e.message : String(e);
      attempts.push({ provider: name, error: msg });
      notes.push(`${name}: ${msg}`);
      return null;
    }
  };

  // If a provider is explicitly chosen, try it first, but still fall through on failure.
  if (explicit && explicit !== "auto") {
    if (explicit === "veo") {
      const r = await tryProvider("veo", async () => {
        const { operation_name } = await veoVideoSubmit(opts.prompt, aspect);
        return { status: "processing", operation_name, provider: "veo", notes: [] };
      });
      if (r) return { ...r, attempts };
    } else if (explicit === "fal") {
      const r = await tryProvider("fal", async () => {
        const { request_id, poll_url } = await falVideoSubmit(opts.prompt, duration, aspect, opts.model);
        return { status: "processing", request_id, poll_url, provider: "fal", notes: [] };
      });
      if (r) return { ...r, attempts };
    } else if (explicit === "kling") {
      const r = await tryProvider("kling", async () => {
        const { request_id } = await klingVideoSubmit(opts.prompt, duration, aspect);
        return { status: "processing", request_id, provider: "kling", notes: [] };
      });
      if (r) return { ...r, attempts };
    } else if (explicit === "runway") {
      const r = await tryProvider("runway", async () => {
        const { request_id } = await runwayVideoSubmit(opts.prompt, aspect, opts.image_url);
        return { status: "processing", request_id, provider: "runway", notes: [] };
      });
      if (r) return { ...r, attempts };
    } else if (explicit === "modelslab") {
      const r = await tryProvider("modelslab", async () => modelsLabVideoSubmit(opts.prompt, duration, aspect));
      if (r) return { ...r, attempts };
    } else if (explicit === "promptchan") {
      const r = await tryProvider("promptchan", async () => {
        const { request_id } = await promptchanVideoSubmit(opts.prompt, aspect);
        return { status: "processing", request_id, provider: "promptchan", notes: [] };
      });
      if (r) return { ...r, attempts };
    } else {
      notes.push(`${explicit}: unknown video provider; falling back to cascade`);
    }
  }

  // Tier 1: Free Gemini Veo (long-running, no per-request cost with free key).
  const veoResult = await tryProvider("veo", async () => {
    const { operation_name } = await veoVideoSubmit(opts.prompt, aspect);
    return { status: "processing", operation_name, provider: "veo", notes: [] };
  });
  if (veoResult) return { ...veoResult, attempts };

  // Tier 2: Paid credit-backed providers (fal.ai handles Veo, Kling, Runway).
  const falResult = await tryProvider("fal", async () => {
    const { request_id, poll_url } = await falVideoSubmit(opts.prompt, duration, aspect, opts.model);
    return { status: "processing", request_id, poll_url, provider: "fal", notes: [] };
  });
  if (falResult) return { ...falResult, attempts };

  const klingResult = await tryProvider("kling", async () => {
    const { request_id } = await klingVideoSubmit(opts.prompt, duration, aspect);
    return { status: "processing", request_id, provider: "kling", notes: [] };
  });
  if (klingResult) return { ...klingResult, attempts };

  const runwayResult = await tryProvider("runway", async () => {
    const { request_id } = await runwayVideoSubmit(opts.prompt, aspect, opts.image_url);
    return { status: "processing", request_id, provider: "runway", notes: [] };
  });
  if (runwayResult) return { ...runwayResult, attempts };

  // Tier 3: Subscription/key-gated providers.
  const modelsLabResult = await tryProvider("modelslab", async () => modelsLabVideoSubmit(opts.prompt, duration, aspect));
  if (modelsLabResult) return { ...modelsLabResult, attempts };

  const promptchanResult = await tryProvider("promptchan", async () => {
    const { request_id } = await promptchanVideoSubmit(opts.prompt, aspect);
    return { status: "processing", request_id, provider: "promptchan", notes: [] };
  });
  if (promptchanResult) return { ...promptchanResult, attempts };

  throw new Error("All video providers unavailable. No GEMINI_API_KEY, FAL_API_KEY, MODELSLAB_API_KEY, or PROMPTCHAN_API_KEY configured.");
}

// Mapping of provider names to poll functions for callers that need to poll long-running jobs.
export const videoPollHandlers: Record<string, (id: string, model?: string) => Promise<VideoGenResult>> = {
  veo: (id) => veoVideoPoll(id),
  fal: (id, model) => falVideoPoll(id, model),
  kling: (id) => klingVideoPoll(id),
  runway: (id) => runwayVideoPoll(id),
  modelslab: (id) => modelsLabVideoPoll(id),
  promptchan: (id) => promptchanVideoPoll(id),
};

