// Direct Claude calls (the ones that go to api.anthropic.com themselves) used to leave no trace in mavis_ai_usage, so a burst
// of expensive calls could not be traced. This logs one row per call with the model, the real token counts Anthropic
// reported, and the duration. It never logs message bodies or keys, never blocks a request, and never throws.
/** The family label the usage log prices by: opus, sonnet or haiku. */
export function claudeFamily(model: string): string {
  if (/opus/i.test(model)) return "claude-opus";
  if (/sonnet/i.test(model)) return "claude-sonnet";
  if (/haiku/i.test(model)) return "claude-haiku";
  return "claude";
}

/** What a usage row needs. The caller passes providers.ts logAiUsage as the writer (kept out of this file so it stays plain code). */
export interface UsageEntry { lane: string; system?: string; provider: string; ms: number; inChars: number; outChars: number | null; ok: boolean; error?: string; meta?: Record<string, number | string> }
export type UsageWriter = (e: UsageEntry) => void;

export interface ClaudeLogArgs {
  /** The job's system prompt (only its first line is kept, as with every other usage row). */
  system?: unknown;
  model: string;
  requestChars: number;
  res: Response;
  ms: number;
}

/** Fire-and-forget. Reads the real token usage from a clone of the response, so the caller's body is untouched. */
export function logClaudeCall(a: ClaudeLogArgs, write: UsageWriter): void {
  try {
    const system = typeof a.system === "string" ? a.system : Array.isArray(a.system) ? a.system.map((b: { text?: string }) => b?.text ?? "").join(" ") : "";
    const base = { lane: "claude-direct", system, provider: claudeFamily(a.model), ms: a.ms, ok: a.res.ok };
    a.res.clone().json().then((d: { usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number } }) => {
      const inTok = Number(d?.usage?.input_tokens ?? 0) + Number(d?.usage?.cache_read_input_tokens ?? 0);
      const outTok = Number(d?.usage?.output_tokens ?? 0);
      write({ ...base, inChars: inTok * 4, outChars: outTok * 4, meta: { model: a.model, input_tokens: inTok, output_tokens: outTok } });
    }).catch(() => {
      write({ ...base, inChars: a.requestChars, outChars: null, error: a.res.ok ? undefined : `HTTP ${a.res.status}`, meta: { model: a.model } });
    });
  } catch { /* logging must never affect a request */ }
}

/**
 * Sends a request with each model in turn until one is accepted. Only a 400 or 404 moves on to the next model (a model that is
 * unknown, retired, or rejects what we send); credit, rate-limit and server errors are returned as they are.
 */
export async function postWithModelFallback(models: string[], send: (model: string) => Promise<Response>): Promise<{ res: Response; model: string }> {
  let last: { res: Response; model: string } | null = null;
  for (const model of models) {
    const res = await send(model);
    last = { res, model };
    if (res.ok || (res.status !== 400 && res.status !== 404)) return last;
  }
  return last!;
}
