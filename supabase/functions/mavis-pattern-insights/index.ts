// MAVIS Pattern Insights
// Proactive pattern detection — runs weekly (cron) or on-demand.
// For each user in profiles, queries the last 30 days of behavioural data,
// calls GPT-4o-mini to surface 3-5 actionable insights, and upserts them
// into mavis_insights. Optionally notifies via Telegram.

import { operatorServe } from "../_shared/guard.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { callWithFallback } from "../_shared/providers.ts";
import { quietTelegram } from "../_shared/quiet.ts";
quietTelegram();

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false } },
);

const BOT_TOKEN  = Deno.env.get("TELEGRAM_BOT_TOKEN") ?? "";
const PROVIDER_KEYS = {
  openai: Deno.env.get("OPENAI_API") ?? Deno.env.get("OPENAI_API_KEY") ?? "",
  claude: Deno.env.get("ANTHROPIC_API_KEY") ?? "",
  grok:   Deno.env.get("GROK_API_KEY") ?? Deno.env.get("XAI_API_KEY") ?? "",
  gemini: Deno.env.get("GEMINI_API_KEY") ?? "",
  groq:   Deno.env.get("GROQ_API_KEY") ?? "",
};
const HAS_ANY_PROVIDER_KEY = !!(PROVIDER_KEYS.gemini || PROVIDER_KEYS.groq || PROVIDER_KEYS.claude || PROVIDER_KEYS.openai || PROVIDER_KEYS.grok);

// ─────────────────────────────────────────────────────────────
// Telegram helper
// ─────────────────────────────────────────────────────────────

async function sendTelegram(chatId: string, text: string): Promise<void> {
  if (!BOT_TOKEN || !chatId) return;
  const payload = text.length > 4096 ? text.slice(0, 4056) + "\n…[truncated]" : text;
  await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text: payload }),
  }).catch(() => {});
}

// ─────────────────────────────────────────────────────────────
// Per-user pattern analysis
// ─────────────────────────────────────────────────────────────

async function analyzeUser(userId: string): Promise<number> {
  const now     = new Date();
  const ago30   = new Date(now.getTime() - 30 * 86400_000).toISOString();

  // Parallel fetch of all needed data
  const [ritualsRes, tasksRes, journalRes, energyRes, tacitRes] = await Promise.all([
    supabase
      .from("rituals")
      .select("name, streak, completed, created_at")
      .eq("user_id", userId)
      .gte("created_at", ago30)
      .limit(60),

    supabase
      .from("tasks")
      .select("title, status, completed_count, streak")
      .eq("user_id", userId)
      .neq("recurrence", "once")
      .gte("created_at", ago30)
      .limit(60),

    supabase
      .from("journal_entries")
      .select("mood, created_at")
      .eq("user_id", userId)
      .gte("created_at", ago30)
      .order("created_at", { ascending: false })
      .limit(30),

    supabase
      .from("energy_systems")
      .select("type, current_value, max_value")
      .eq("user_id", userId),

    supabase
      .from("mavis_tacit")
      .select("category, key, value")
      .eq("user_id", userId)
      .in("category", ["correction", "hard_rule"])
      .limit(20),
  ]);

  const rituals = (ritualsRes.data ?? []) as any[];
  const tasks   = (tasksRes.data ?? []) as any[];
  const journal = (journalRes.data ?? []) as any[];
  const energy  = (energyRes.data ?? []) as any[];
  const tacit   = (tacitRes.data ?? []) as any[];

  // Build compact summary
  const ritualSummary = rituals.length
    ? `Rituals (${rituals.length}): ` +
      rituals.map((r: any) => `${r.name}(streak=${r.streak},completed=${r.completed})`).join("; ")
    : "No ritual data";

  const taskSummary = tasks.length
    ? `Recurring tasks (${tasks.length}): ` +
      tasks.map((t: any) => `${t.title}(status=${t.status},streak=${t.streak ?? 0},completions=${t.completed_count ?? 0})`).join("; ")
    : "No recurring task data";

  const moodSummary = journal.length
    ? `Mood entries (${journal.length}): ` +
      journal.map((j: any) => `${j.created_at?.slice(0, 10)}:${j.mood}`).join(", ")
    : "No journal mood data";

  const energySummary = energy.length
    ? `Energy systems: ` +
      energy.map((e: any) => `${e.type}(${e.current_value}/${e.max_value})`).join(", ")
    : "No energy data";

  const tacitSummary = tacit.length
    ? `Known rules/corrections: ` + tacit.map((t: any) => `[${t.category}] ${t.value}`).join("; ")
    : "No tacit rules recorded";

  const dataBlock = [ritualSummary, taskSummary, moodSummary, energySummary, tacitSummary].join("\n");

  if (!HAS_ANY_PROVIDER_KEY) {
    console.warn("[mavis-pattern-insights] No AI provider key set, skipping AI analysis");
    return 0;
  }

  const prompt = `You are MAVIS analyzing operator behavioral patterns. Based on this data, identify 3-5 actionable insights about patterns, correlations, or risks the operator should know. Focus on: habit completion trends, energy patterns, journal mood correlations, stalled streaks, and overlooked areas.

DATA:
${dataBlock}

Return ONLY a valid JSON array with no prose:
[{"title": "...", "insight": "...", "category": "habit|energy|mood|streak|opportunity", "severity": "info|warning|critical"}]`;

  let rawContent = "";
  try {
    rawContent = (await callWithFallback("claude", [{ role: "user", content: prompt }], "", PROVIDER_KEYS)).content;
  } catch (err) {
    console.error("[mavis-pattern-insights] AI provider error:", err);
    return 0;
  }

  // Parse the JSON array from AI response
  const jsonMatch = rawContent.match(/\[[\s\S]*\]/);
  if (!jsonMatch) {
    console.error("[mavis-pattern-insights] AI returned non-JSON:", rawContent.slice(0, 200));
    return 0;
  }

  let insights: any[];
  try {
    insights = JSON.parse(jsonMatch[0]);
  } catch {
    console.error("[mavis-pattern-insights] JSON parse error");
    return 0;
  }

  if (!Array.isArray(insights) || insights.length === 0) return 0;

  const generatedAt = new Date().toISOString();
  let inserted = 0;

  for (const ins of insights) {
    if (!ins.title || !ins.insight) continue;

    const title = String(ins.title).slice(0, 200);
    // No unique key on (user_id,title) exists, so upsert's onConflict always errored. Skip a title already stored.
    const { data: existing } = await supabase.from("mavis_insights").select("id").eq("user_id", userId).eq("title", title).limit(1);
    if (existing?.length) continue;
    const { error } = await supabase.from("mavis_insights").insert({
      user_id:      userId,
      title,
      content:      String(ins.insight).slice(0, 1000),
      category:     ins.category ?? "opportunity",
      severity:     ins.severity ?? "info",
      source:       "pattern_detection",
      generated_at: generatedAt,
    });

    if (!error) inserted++;
    else console.error("[mavis-pattern-insights] upsert error:", error.message);
  }

  return inserted;
}

// ─────────────────────────────────────────────────────────────
// Main handler
// ─────────────────────────────────────────────────────────────

const serve = operatorServe();
serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    // Fetch all user profiles
    const { data: profiles, error: profilesErr } = await supabase
      .from("profiles")
      .select("id")
      .limit(200);

    if (profilesErr) throw profilesErr;
    if (!profiles?.length) {
      return new Response(
        JSON.stringify({ ok: true, users_processed: 0, insights_generated: 0 }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    let totalInsights = 0;
    const results: { userId: string; insights: number }[] = [];

    for (const profile of profiles as any[]) {
      try {
        const count = await analyzeUser(profile.id);
        results.push({ userId: profile.id, insights: count });
        totalInsights += count;

        // Notify via Telegram if user has a chat_id configured and we got insights
        // profiles has no telegram column; only the operator has a configured chat.
        const opChat = Deno.env.get("TELEGRAM_OPERATOR_CHAT_ID");
        if (count > 0 && opChat && profile.id === Deno.env.get("TELEGRAM_OPERATOR_USER_ID")) {
          await sendTelegram(
            opChat,
            `MAVIS Pattern Report\n\n${count} new insight${count !== 1 ? "s" : ""} detected from your last 30 days.\n\nOpen the app to review them under Insights.`,
          );
        }
      } catch (userErr: any) {
        console.error(`[mavis-pattern-insights] user ${profile.id} failed:`, userErr?.message);
      }
    }

    return new Response(
      JSON.stringify({
        ok:               true,
        users_processed:  profiles.length,
        insights_generated: totalInsights,
        results,
      }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  } catch (err: any) {
    console.error("[mavis-pattern-insights]", err?.message ?? err);
    return new Response(
      JSON.stringify({ error: err?.message ?? "Unknown error" }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  }
});
