// OpenAI Realtime, GA flow. OpenAI retired the beta session endpoint (POST /v1/realtime/sessions answers 403 for our key),
// so a voice session is now: (1) the server mints an ephemeral key with POST /v1/realtime/client_secrets, (2) the browser
// sends its WebRTC offer to POST /v1/realtime/calls with that key. Shapes below were confirmed against the live API
// (see mavis-capability-checkup), not copied from memory.

export const DEFAULT_REALTIME_MODEL = "gpt-realtime-2.1";

export function buildRealtimeSessionBody(opts: { model: string; instructions: string; tools: unknown[]; voice?: string }) {
  return {
    session: {
      type: "realtime",
      model: opts.model,
      instructions: opts.instructions,
      audio: {
        output: { voice: opts.voice ?? "alloy" },
        input: {
          transcription: { model: "whisper-1" },
          turn_detection: { type: "server_vad", threshold: 0.5, prefix_padding_ms: 300, silence_duration_ms: 600 },
        },
      },
      tools: opts.tools,
      tool_choice: "auto",
    },
  };
}

export interface MintResult { ok: boolean; status: number; value?: string; expires_at?: number; error?: string }

/** Mints an ephemeral client secret. The key value is returned only to the caller that needs it. */
export async function mintRealtimeSecret(apiKey: string, body: unknown): Promise<MintResult> {
  const res = await fetch("https://api.openai.com/v1/realtime/client_secrets", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  if (!res.ok) return { ok: false, status: res.status, error: text.replace(/ek_[A-Za-z0-9_-]+/g, "ek_<redacted>").slice(0, 300) };
  try {
    const j = JSON.parse(text);
    if (typeof j.value === "string" && j.value) return { ok: true, status: res.status, value: j.value, expires_at: j.expires_at };
  } catch { /* fall through */ }
  return { ok: false, status: res.status, error: "OpenAI answered 200 but no client secret was in the response" };
}
