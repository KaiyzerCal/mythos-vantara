// One place that says which model does which job, and what to fall back to when a model is retired.
//
// Why this exists: model names used to be hardcoded in 100+ places. Google retired gemini-2.0-flash and its lite
// version and every call 404'd until someone found and changed each one. Now a call that is told "that model is gone"
// remembers it, tries the next model for the same job, and the operator never sees the error.
//
// Order matters: the first entry is the preferred (newest) model, the rest are backups. Embeddings are NOT here:
// changing an embedding model makes every stored vector unusable, so those stay pinned on purpose.
// No "deep" (Opus) role: the operator wants Sonnet or Haiku, and to be asked before anything uses Opus.
export type ModelRole = "fast" | "smart";

export const MODELS = {
  claude: {
    fast:  ["claude-haiku-5-5", "claude-haiku-4-5-20251001"],
    smart: ["claude-sonnet-5-6", "claude-sonnet-5-5", "claude-sonnet-4-6"],
  },
  // Single entries for now: they use rolling aliases or have no newer id confirmed. The weekly model check (next step)
  // fills these in from each provider's own model list instead of guessing.
  openai: { fast: ["gpt-4o-mini"], smart: ["gpt-4o"] },
  gemini: { fast: ["gemini-flash-latest"] },
  grok:   { fast: ["grok-3-mini"] },
} as const;

export type ModelProvider = keyof typeof MODELS;

const DEAD_TTL_MS = 6 * 3600_000;
const dead = new Map<string, number>(); // model id -> time it may be tried again

export function markModelDead(model: string, reason: string, now = Date.now(), ttlMs = DEAD_TTL_MS): void {
  dead.set(model, now + ttlMs);
  console.warn(`[models] ${model} marked unusable for ${Math.round(ttlMs / 3600_000)}h: ${reason.slice(0, 160)}`);
}
export const isModelDead = (model: string, now = Date.now()): boolean => (dead.get(model) ?? 0) > now;
export const resetDeadModels = (): void => dead.clear();

/**
 * The models to try, in order, for a call that asked for `model`: the requested one first, then the other models for the
 * same job. Dead models are skipped; if every one is dead the whole list is tried again rather than fail without a try.
 */
export function candidatesFor(provider: ModelProvider, model: string, now = Date.now()): string[] {
  const roles = MODELS[provider] as Record<string, readonly string[]>;
  const list = Object.values(roles).find((l) => l.includes(model));
  if (!list) return [model];
  const ordered = [model, ...list.filter((m) => m !== model)];
  const alive = ordered.filter((m) => !isModelDead(m, now));
  return alive.length > 0 ? alive : ordered;
}

/** True when a provider's error means "this model is not available" (retired, unknown, or rejects what we send it). */
export function isModelUnusable(status: number | undefined, body: string): boolean {
  const b = (body || "").toLowerCase();
  if (/no longer available|has been (deprecated|retired|discontinued)|is deprecated|is retired|model_not_found|does not exist|not_found_error/.test(b)) return true;
  if (status === 404 && /model/.test(b)) return true;
  if (status === 400 && /model/.test(b) && /(not supported|unsupported|invalid model|unknown model|not found)/.test(b)) return true;
  // A newer model can reject a parameter an older one accepted (for example a thinking or sampling setting).
  if (status === 400 && /(thinking|temperature|top_p|top_k|budget_tokens)/.test(b) && /(not supported|unsupported|deprecated|no longer|invalid)/.test(b)) return true;
  return false;
}

function errorFacts(err: unknown): { status: number | undefined; body: string } {
  const e = err as { status?: number; reason?: string; message?: string } | null;
  const message = String(e?.message ?? err ?? "");
  const status = typeof e?.status === "number" ? e.status : Number(message.match(/\b([45]\d{2})\b/)?.[1]) || undefined;
  return { status, body: `${e?.reason ?? ""} ${message}` };
}

/**
 * Runs `call` with the requested model, and on a "model is gone" error moves to the next model for the same job.
 * Any other error (rate limit, credit, network) is thrown unchanged so the caller's own provider cascade still works.
 */
export async function withModelFallback<T>(provider: ModelProvider, model: string, call: (model: string) => Promise<T>): Promise<T> {
  const tried = candidatesFor(provider, model);
  let last: unknown;
  for (const m of tried) {
    try {
      return await call(m);
    } catch (err) {
      const { status, body } = errorFacts(err);
      if (!isModelUnusable(status, body)) throw err;
      markModelDead(m, `${status ?? "?"} ${body}`);
      last = err;
    }
  }
  throw last;
}
