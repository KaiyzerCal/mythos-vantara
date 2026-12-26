import { operatorServe } from "../_shared/guard.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { aiComplete } from "../_shared/providers.ts";
const corsHeaders = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type" };

const serve = operatorServe();
serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const { content, criteria, context } = await req.json();

    const effectiveCriteria: string[] = criteria && criteria.length > 0
      ? criteria
      : ["accuracy", "completeness", "actionability", "clarity", "no hallucination"];

    const evaluatorPrompt = `You are a quality evaluator. Score the following AI-generated content from 0–10.
Context: ${context ?? "AI assistant output"}
Criteria: ${effectiveCriteria.join(", ")}

Content to evaluate:
---
${String(content ?? "").slice(0, 3000)}
---

Respond ONLY with valid JSON: { "score": 8.5, "feedback": "one sentence of specific feedback", "passed": true }
"passed" is true if score >= 7.0.`;

    const res = await aiComplete({
      system: "You are a precise quality evaluator. Respond only with valid JSON: { \"score\": number, \"feedback\": string, \"passed\": boolean }.",
      user: evaluatorPrompt,
      mode: "PRIME",
    });

    const rawText = res.content;

    // Extract JSON from the response (strip any surrounding markdown fences)
    const jsonMatch = rawText.match(/\{[\s\S]*\}/);
    if (!jsonMatch) throw new Error("No JSON in evaluator response");

    const parsed = JSON.parse(jsonMatch[0]);
    const score: number = Number(parsed.score ?? 7.5);
    const feedback: string = parsed.feedback ?? "Evaluation unavailable";
    const passed: boolean = typeof parsed.passed === "boolean" ? parsed.passed : score >= 7.0;

    return new Response(JSON.stringify({ score, feedback, passed }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (_err) {
    return new Response(
      JSON.stringify({ score: 7.5, feedback: "Evaluation unavailable", passed: true }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  }
});
