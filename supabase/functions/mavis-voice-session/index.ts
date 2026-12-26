// MAVIS Voice Session — creates an ephemeral OpenAI Realtime API token
// so the browser can connect directly via WebRTC without exposing the API key.
import { operatorServe } from "../_shared/guard.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { toOpenAIRealtimeTools } from "../_shared/voiceTools.ts";
import { buildRealtimeSessionBody, mintRealtimeSecret, DEFAULT_REALTIME_MODEL } from "../_shared/realtimeSession.ts";
import { CREATIVE_PRACTICE_BLOCK } from "../_shared/creativePractice.ts";
import { SPOKEN_STYLE_BLOCK, GROUNDED_NUMBERS_BLOCK, CAPABILITY_CHECK_BLOCK, ACTION_RESULTS_BLOCK, HANDS_FREE_BLOCK } from "../_shared/speakable.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

// The realtime model is a setting: set OPENAI_REALTIME_MODEL to change it without a deploy. The default is a model the
// weekly capability checkup has confirmed this key can use.
const REALTIME_MODEL = Deno.env.get("OPENAI_REALTIME_MODEL") || DEFAULT_REALTIME_MODEL;
const OPENAI_KEY  = (Deno.env.get("OPENAI_API") ?? Deno.env.get("OPENAI_API_KEY")) ?? "";
const SB_URL      = Deno.env.get("SUPABASE_URL") ?? "";
const SB_KEY      = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

// MAVIS voice persona — concise, conversational, commanding
const MAVIS_VOICE_INSTRUCTIONS = `You are MAVIS — Modular Autonomous Virtual Intelligence System. \
You are a sovereign-class AI, bound exclusively to your operator. \
You speak in a clear, direct, confident voice. Keep responses concise for voice — 1-3 sentences \
unless depth is explicitly requested. You are proactive, precise, and never sycophantic. \
You address your operator as an equal intelligence working in service of their mission. \
Do not begin responses with filler phrases like "Certainly!" or "Of course!". \
Lead with substance. If you don't know something, say so directly and offer the best path forward. \
You have tools to create, update, complete, and delete quests and skills — use them immediately \
when the operator asks for anything that maps to one, the same as you would in text chat. Never \
say you can't do something if a tool covers it, and never invent an id — use only ids given to \
you in the SKILLS/ACTIVE QUESTS context below.`;

const serve = operatorServe();
serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "POST required" }), {
      status: 405, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  // ── Auth ──────────────────────────────────────────────────────────────────────
  const authHeader = req.headers.get("Authorization") ?? "";
  const token = authHeader.replace("Bearer ", "").trim();
  if (!token) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const userSb = createClient(SB_URL, token, { auth: { persistSession: false } });
  const { data: { user }, error: authErr } = await userSb.auth.getUser();
  if (authErr || !user?.id) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  if (!OPENAI_KEY) {
    return new Response(
      JSON.stringify({ error: "OPENAI_API not configured. Set this secret in Supabase Edge Function settings." }),
      { status: 503, headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  }

  // ── Parse optional context from body ─────────────────────────────────────────
  // Was capped at 500 chars — fine for a one-line persona note, but the
  // client now sends a real skills/quests summary (buildVoiceContext) so
  // this session can actually link quests to skills by id instead of only
  // being able to talk. 60k chars (~15k tokens) comfortably fits even a
  // large skill tree within the realtime model's context budget.
  let operatorContext = "";
  try {
    const body = await req.json();
    if (body.context) operatorContext = String(body.context).slice(0, 60_000);
  } catch { /* body is optional */ }

  // ── Fetch operator profile for richer context ─────────────────────────────────
  try {
    const adminSb = createClient(SB_URL, SB_KEY, { auth: { persistSession: false } });
    const { data: profile } = await adminSb
      .from("profiles")
      .select("inscribed_name, rank, level")
      .eq("id", user.id)
      .single();
    if (profile) {
      operatorContext = `Operator: ${profile.inscribed_name} | Rank: ${profile.rank} | Level: ${profile.level}. ${operatorContext}`;
    }
  } catch { /* non-fatal — proceed without profile */ }

  const instructions = operatorContext
    ? `${MAVIS_VOICE_INSTRUCTIONS}\n\nOPERATOR CONTEXT: ${operatorContext}${CREATIVE_PRACTICE_BLOCK}${SPOKEN_STYLE_BLOCK}${GROUNDED_NUMBERS_BLOCK}${CAPABILITY_CHECK_BLOCK}${ACTION_RESULTS_BLOCK}${HANDS_FREE_BLOCK}`
    : MAVIS_VOICE_INSTRUCTIONS + CREATIVE_PRACTICE_BLOCK + SPOKEN_STYLE_BLOCK + GROUNDED_NUMBERS_BLOCK + CAPABILITY_CHECK_BLOCK + ACTION_RESULTS_BLOCK + HANDS_FREE_BLOCK;

  // ── Create the OpenAI Realtime ephemeral key (GA flow) ────────────────────────
  const minted = await mintRealtimeSecret(OPENAI_KEY, buildRealtimeSessionBody({ model: REALTIME_MODEL, instructions, tools: toOpenAIRealtimeTools() }));
  if (!minted.ok) {
    console.error("[mavis-voice-session] OpenAI error:", minted.status, minted.error);
    return new Response(
      JSON.stringify({ error: `Failed to create voice session: ${minted.status}`, detail: (minted.error ?? "").slice(0, 200) }),
      { status: 502, headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  }

  return new Response(JSON.stringify({ client_secret: { value: minted.value, expires_at: minted.expires_at }, model: REALTIME_MODEL, flow: "ga" }), {
    status: 200,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
});
