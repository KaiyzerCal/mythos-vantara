// SKILL: code-deploy
// Writes a one-page site from the request and puts it online, via the deploy_page action.

import { registerSkill } from "../_registry";
import type { SkillHandler } from "../_registry";
import { supabase as _supabase } from "@/integrations/supabase/client";
const supabase = _supabase as any;

const handler: SkillHandler = async (_ctx, input) => {
  const brief = input?.replace(/^(code deploy|deploy)\s*:?\s*/i, "").trim();
  if (!brief) {
    return { skillName: "code-deploy", output: "Describe the page to put online. Example: 'deploy: a one-page menu for my coffee cart'" };
  }
  try {
    const { data, error } = await supabase.functions.invoke("mavis-actions", {
      body: { actions: [{ type: "deploy_page", params: { title: brief.slice(0, 60), brief } }] },
    });
    if (error) throw error;
    const result = data?.results?.[0];
    if (!result?.success) throw new Error(result?.error || "Unknown error");
    return { skillName: "code-deploy", output: `🚀 Published: ${result.data.url}` };
  } catch (err) {
    return { skillName: "code-deploy", output: `Deploy error: ${err instanceof Error ? err.message : String(err)}` };
  }
};

registerSkill({
  name: "code-deploy",
  description: "Writes a one-page website from a description and puts it online",
  keywords: ["code deploy", "deploy code", "deploy a page", "put a page online"],
}, handler);
