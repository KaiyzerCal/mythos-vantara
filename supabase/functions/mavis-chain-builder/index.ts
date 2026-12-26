// MAVIS Chain Builder — AI-powered quest and skill chain linking.
// Uses Claude to detect correlating quests/skills and group them into
// ordered progression chains. Also supports manual chain CRUD.
//
// Actions:
//   auto_link_quest_chains  — AI analyzes all quests → creates chains
//   auto_link_skill_chains  — AI analyzes all skills → creates chains
//   get_quest_chains        — fetch all chains + items for a user
//   get_skill_chains        — fetch all chains + items for a user
//   create_quest_chain      — manual chain creation
//   create_skill_chain      — manual chain creation
//   update_quest_chain      — update chain title/description/category
//   update_skill_chain      — update chain title/description/category
//   delete_quest_chain      — delete chain (cascade deletes items)
//   delete_skill_chain      — delete chain
//   add_quest_to_chain      — add a quest to an existing chain
//   add_skill_to_chain      — add a skill to an existing chain
//   remove_from_chain       — remove an item by id (quest or skill chain item)
//
// Requires: ANTHROPIC_API_KEY

import { operatorServe } from "../_shared/guard.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { callWithFallback } from "../_shared/providers.ts";
import { fetchAllRows } from "../_shared/pagination.ts";
import { planLadders, generalCandidates } from "../_shared/skillChainPlan.ts";

const SB_URL  = Deno.env.get("SUPABASE_URL")!;
const SB_SRK  = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const PROVIDER_KEYS = {
  openai: Deno.env.get("OPENAI_API") ?? Deno.env.get("OPENAI_API_KEY") ?? "",
  claude: Deno.env.get("ANTHROPIC_API_KEY") ?? "",
  grok:   Deno.env.get("GROK_API_KEY") ?? Deno.env.get("XAI_API_KEY") ?? "",
  gemini: Deno.env.get("GEMINI_API_KEY") ?? "",
  groq:   Deno.env.get("GROQ_API_KEY") ?? "",
};

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

async function callClaude(system: string, user: string): Promise<string> {
  return (await callWithFallback("claude", [{ role: "user", content: user }], system, PROVIDER_KEYS)).content.trim();
}


const serve = operatorServe();
serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const body = await req.json();
    const { userId, action, ...p } = body as Record<string, unknown>;
    if (!userId) throw new Error("userId required");
    if (!action)  throw new Error("action required");

    const sb = createClient(SB_URL, SB_SRK, { auth: { persistSession: false } });
    let result: unknown;

    switch (action as string) {

      // ── AUTO LINK QUEST CHAINS ───────────────────────────────────────────────
      case "auto_link_quest_chains": {
        // Default is additive: only quests not already in any chain get sent
        // to the LLM, and nothing existing is touched — so clicking "AI
        // Generate" repeatedly fills gaps instead of destroying every chain
        // (including manually built ones) on each click. Pass
        // replace_existing:true for the old wipe-and-rebuild-everything
        // behavior, which the UI now gates behind an explicit confirmation.
        const replaceExisting = p.replace_existing === true;
        const quests = await fetchAllRows(sb, "quests", "id,title,description,type,category,status", userId);
        if (!quests?.length) { result = { chains_created: 0, message: "No quests found" }; break; }

        const existingChainIds = (await sb.from("quest_chains").select("id").eq("user_id", userId)).data?.map((r: any) => r.id) ?? [];

        let candidateQuests = quests as any[];
        if (replaceExisting) {
          if (existingChainIds.length) {
            await sb.from("quest_chain_items").delete().in("chain_id", existingChainIds);
            await sb.from("quest_chains").delete().eq("user_id", userId);
          }
        } else if (existingChainIds.length) {
          const { data: existingItems } = await sb.from("quest_chain_items").select("quest_id").in("chain_id", existingChainIds);
          const alreadyChained = new Set((existingItems ?? []).map((i: any) => i.quest_id));
          candidateQuests = candidateQuests.filter((q: any) => !alreadyChained.has(q.id));
        }

        if (candidateQuests.length === 0) {
          result = { chains_created: 0, quests_analyzed: 0, message: "Every quest is already in a chain. Pass replace_existing:true to rebuild from scratch." };
          break;
        }

        // Build title→id map (lowercase for matching)
        const titleToId: Record<string, string> = {};
        const questList = candidateQuests.map((q: any) => {
          titleToId[q.title.toLowerCase().trim()] = q.id;
          return `- ${q.title} [${q.type}/${q.category || "misc"}/${q.status}]`;
        }).join("\n");

        const raw = await callClaude(
          `You are a life-optimization AI. Group quests into logical progression chains where quests build on each other. Use EXACT quest titles from the list. Reply ONLY with valid JSON, no markdown, no prose.`,
          `Quests:\n${questList}\n\nReturn a JSON array of chains. Use EXACT titles from the list above:\n[\n  {\n    "title": "Chain Name",\n    "description": "What this chain achieves",\n    "category": "category",\n    "quest_titles": ["Exact Title 1", "Exact Title 2"]\n  }\n]\n\nRules: minimum 2 quests per chain, maximum 6. Only group genuinely related quests. Order foundational to advanced.`
        );

        // Extract JSON array — handle markdown code fences and leading text
        let suggested: any[] = [];
        try {
          const cleaned = raw.replace(/```(?:json)?/gi, "").replace(/```/g, "").trim();
          const arrMatch = cleaned.match(/\[[\s\S]*\]/);
          if (arrMatch) suggested = JSON.parse(arrMatch[0]);
        } catch { /* falls through with empty array */ }

        let chainsCreated = 0;
        for (const chain of suggested) {
          // Accept titles array OR indices array as fallback
          const rawTitles: string[] = Array.isArray(chain.quest_titles) ? chain.quest_titles : [];
          const rawIndices: number[] = Array.isArray(chain.indices ?? chain.quest_indices)
            ? (chain.indices ?? chain.quest_indices).map(Number) : [];

          // Resolve quest IDs by title match (case-insensitive, trimmed)
          const questIds: string[] = rawTitles
            .map((t: string) => titleToId[t.toLowerCase().trim()])
            .filter(Boolean);

          // Fallback: if titles produced < 2 hits, try indices against the ordered array
          if (questIds.length < 2 && rawIndices.length >= 2) {
            const ordered = candidateQuests;
            for (const idx of rawIndices) {
              const q = ordered[idx - 1]; // 1-based
              if (q) questIds.push(q.id);
            }
          }

          if (questIds.length < 2) continue;

          const { data: chainRow, error: chainErr } = await sb.from("quest_chains").insert({
            user_id: userId,
            title: String(chain.title ?? "Quest Chain").slice(0, 120),
            description: String(chain.description ?? "").slice(0, 500),
            category: String(chain.category ?? "").slice(0, 80),
            status: "active",
          }).select("id").single();

          if (chainErr || !chainRow) continue;
          await sb.from("quest_chain_items").insert(
            [...new Set(questIds)].map((qid: string, pos: number) => ({ chain_id: chainRow.id, quest_id: qid, position: pos }))
          );
          chainsCreated++;
        }

        result = { chains_created: chainsCreated, quests_analyzed: candidateQuests.length, chains_suggested: suggested.length, mode: replaceExisting ? "replace" : "additive" };
        break;
      }

      // ── AUTO LINK SKILL CHAINS ───────────────────────────────────────────────
      case "auto_link_skill_chains": {
        // Additive by default — see the matching comment on
        // auto_link_quest_chains above for why.
        const replaceExisting = p.replace_existing === true;
        const skills = await fetchAllRows(sb, "skills", "id,name,description,category,tier,proficiency,parent_skill_id", userId);
        if (!skills?.length) { result = { chains_created: 0, message: "No skills found" }; break; }

        const existing = (await sb.from("skill_chains").select("id, title").eq("user_id", userId)).data ?? [];
        const existingChainIds = existing.map((r: any) => r.id);

        let alreadyChained = new Set<string>();
        if (replaceExisting) {
          if (existingChainIds.length) {
            await sb.from("skill_chain_items").delete().in("chain_id", existingChainIds);
            await sb.from("skill_chains").delete().eq("user_id", userId);
          }
        } else if (existingChainIds.length) {
          const { data: existingItems } = await sb.from("skill_chain_items").select("skill_id").in("chain_id", existingChainIds);
          alreadyChained = new Set((existingItems ?? []).map((i: any) => i.skill_id));
        }

        // Beyonder pathways are chains already (Seq.9 up to Seq.0): build them from structure, no model call.
        const ladders = planLadders(skills as any[], replaceExisting ? new Set() : new Set<string>(existing.map((r: any) => r.title)));
        let ladderChains = 0;
        for (const ladder of ladders) {
          const { data: lr, error: le } = await sb.from("skill_chains").insert({ user_id: userId, title: ladder.title.slice(0, 120), description: ladder.description.slice(0, 500), category: ladder.category }).select("id").single();
          if (le || !lr) continue;
          await sb.from("skill_chain_items").insert(ladder.skillIds.map((sid: string, pos: number) => ({ chain_id: lr.id, skill_id: sid, position: pos })));
          ladderChains++;
        }

        // The model only groups general skills (no Beyonder, no abilities, no canary).
        const candidateSkills = generalCandidates(skills as any[], alreadyChained) as any[];
        if (candidateSkills.length === 0) {
          result = { chains_created: ladderChains, ladders_created: ladderChains, skills_analyzed: 0, message: ladderChains ? "Pathway chains built; every general skill is already in a chain." : "Every skill is already in a chain. Pass replace_existing:true to rebuild from scratch." };
          break;
        }

        // Build name→id map (lowercase for matching)
        const titleToSkillId: Record<string, string> = {};
        const skillList = candidateSkills.map((s: any) => {
          titleToSkillId[s.name.toLowerCase().trim()] = s.id;
          return `- ${s.name} [${s.category || "misc"}/Tier${s.tier}/${s.proficiency}%]`;
        }).join("\n");

        const raw = await callClaude(
          `You are a skill development AI. Analyze skills and identify mastery chains — groups that build from foundational to advanced. Use EXACT skill names from the list. Reply ONLY with valid JSON, no markdown, no prose.`,
          `Skills:\n${skillList}\n\nReturn a JSON array of chains. Use EXACT names from the list above:\n[\n  {\n    "title": "Chain Name",\n    "description": "What this chain develops",\n    "category": "category",\n    "skill_titles": ["Exact Name 1", "Exact Name 2"]\n  }\n]\n\nRules: minimum 2 skills per chain, maximum 8. Only group genuinely related skills. Order foundational to advanced.`
        );

        // Extract JSON array — handle markdown code fences and leading text
        let suggested: any[] = [];
        try {
          const cleaned = raw.replace(/```(?:json)?/gi, "").replace(/```/g, "").trim();
          const arrMatch = cleaned.match(/\[[\s\S]*\]/);
          if (arrMatch) suggested = JSON.parse(arrMatch[0]);
        } catch { /* falls through with empty array */ }

        let chainsCreated = 0;
        for (const chain of suggested) {
          // Accept titles array OR indices array as fallback
          const rawTitles: string[] = Array.isArray(chain.skill_titles) ? chain.skill_titles : [];
          const rawIndices: number[] = Array.isArray(chain.indices ?? chain.skill_indices)
            ? (chain.indices ?? chain.skill_indices).map(Number) : [];

          // Resolve skill IDs by name match (case-insensitive, trimmed)
          const skillIds: string[] = rawTitles
            .map((t: string) => titleToSkillId[t.toLowerCase().trim()])
            .filter(Boolean);

          // Fallback: if names produced < 2 hits, try indices against the ordered array
          if (skillIds.length < 2 && rawIndices.length >= 2) {
            const ordered = candidateSkills;
            for (const idx of rawIndices) {
              const s = ordered[idx - 1]; // 1-based
              if (s) skillIds.push(s.id);
            }
          }

          if (skillIds.length < 2) continue;

          const { data: chainRow, error: chainErr } = await sb.from("skill_chains").insert({
            user_id: userId,
            title: String(chain.title ?? "Skill Chain").slice(0, 120),
            description: String(chain.description ?? "").slice(0, 500),
            category: String(chain.category ?? "").slice(0, 80),
          }).select("id").single();

          if (chainErr || !chainRow) continue;
          await sb.from("skill_chain_items").insert(
            [...new Set(skillIds)].map((sid: string, pos: number) => ({ chain_id: chainRow.id, skill_id: sid, position: pos }))
          );
          chainsCreated++;
        }

        result = { chains_created: chainsCreated + ladderChains, ladders_created: ladderChains, skills_analyzed: candidateSkills.length, chains_suggested: suggested.length, mode: replaceExisting ? "replace" : "additive" };
        break;
      }

      // ── GET QUEST CHAINS ─────────────────────────────────────────────────────
      case "get_quest_chains": {
        const { data: chains } = await sb.from("quest_chains").select("*").eq("user_id", userId).order("created_at", { ascending: false });
        if (!chains?.length) { result = { chains: [] }; break; }

        const chainIds = chains.map((c: any) => c.id);
        const { data: items } = await sb.from("quest_chain_items")
          .select("chain_id,quest_id,position,quests(id,title,status,type,difficulty,xp_reward,progress_current,progress_target)")
          .in("chain_id", chainIds)
          .order("position", { ascending: true });

        const itemsByChain: Record<string, any[]> = {};
        for (const item of items ?? []) {
          if (!itemsByChain[item.chain_id]) itemsByChain[item.chain_id] = [];
          itemsByChain[item.chain_id].push(item);
        }

        result = {
          chains: chains.map((c: any) => ({
            ...c,
            items: (itemsByChain[c.id] ?? []).sort((a: any, b: any) => a.position - b.position),
          })),
        };
        break;
      }

      // ── GET SKILL CHAINS ─────────────────────────────────────────────────────
      case "get_skill_chains": {
        const { data: chains } = await sb.from("skill_chains").select("*").eq("user_id", userId).order("created_at", { ascending: false });
        if (!chains?.length) { result = { chains: [] }; break; }

        const chainIds = chains.map((c: any) => c.id);
        const { data: items } = await sb.from("skill_chain_items")
          .select("chain_id,skill_id,position,skills(id,name,category,tier,proficiency,energy_type)")
          .in("chain_id", chainIds)
          .order("position", { ascending: true });

        const itemsByChain: Record<string, any[]> = {};
        for (const item of items ?? []) {
          if (!itemsByChain[item.chain_id]) itemsByChain[item.chain_id] = [];
          itemsByChain[item.chain_id].push(item);
        }

        result = {
          chains: chains.map((c: any) => ({
            ...c,
            items: (itemsByChain[c.id] ?? []).sort((a: any, b: any) => a.position - b.position),
          })),
        };
        break;
      }

      // ── CREATE QUEST CHAIN ───────────────────────────────────────────────────
      case "create_quest_chain": {
        const questIds: string[] = Array.isArray(p.quest_ids) ? p.quest_ids as string[] : [];
        const { data: chainRow, error } = await sb.from("quest_chains").insert({
          user_id: userId,
          title: String(p.title ?? "Quest Chain"),
          description: String(p.description ?? ""),
          category: String(p.category ?? ""),
          status: "active",
        }).select("id").single();
        if (error) throw new Error(error.message);

        if (questIds.length) {
          await sb.from("quest_chain_items").insert(
            questIds.map((qid, pos) => ({ chain_id: chainRow.id, quest_id: qid, position: pos }))
          );
        }
        result = { chain_id: chainRow.id, quest_count: questIds.length };
        break;
      }

      // ── CREATE SKILL CHAIN ───────────────────────────────────────────────────
      case "create_skill_chain": {
        const skillIds: string[] = Array.isArray(p.skill_ids) ? p.skill_ids as string[] : [];
        const { data: chainRow, error } = await sb.from("skill_chains").insert({
          user_id: userId,
          title: String(p.title ?? "Skill Chain"),
          description: String(p.description ?? ""),
          category: String(p.category ?? ""),
        }).select("id").single();
        if (error) throw new Error(error.message);

        if (skillIds.length) {
          await sb.from("skill_chain_items").insert(
            skillIds.map((sid, pos) => ({ chain_id: chainRow.id, skill_id: sid, position: pos }))
          );
        }
        result = { chain_id: chainRow.id, skill_count: skillIds.length };
        break;
      }

      // ── UPDATE QUEST CHAIN ───────────────────────────────────────────────────
      case "update_quest_chain": {
        const chainId = String(p.chain_id ?? "");
        if (!chainId) throw new Error("chain_id required");
        await sb.from("quest_chains").update({
          ...(p.title       && { title:       String(p.title) }),
          ...(p.description && { description: String(p.description) }),
          ...(p.category    && { category:    String(p.category) }),
          ...(p.status      && { status:      String(p.status) }),
          updated_at: new Date().toISOString(),
        }).eq("id", chainId).eq("user_id", userId);
        result = { chain_id: chainId, updated: true };
        break;
      }

      // ── UPDATE SKILL CHAIN ───────────────────────────────────────────────────
      case "update_skill_chain": {
        const chainId = String(p.chain_id ?? "");
        if (!chainId) throw new Error("chain_id required");
        await sb.from("skill_chains").update({
          ...(p.title       && { title:       String(p.title) }),
          ...(p.description && { description: String(p.description) }),
          ...(p.category    && { category:    String(p.category) }),
          updated_at: new Date().toISOString(),
        }).eq("id", chainId).eq("user_id", userId);
        result = { chain_id: chainId, updated: true };
        break;
      }

      // ── DELETE QUEST CHAIN ───────────────────────────────────────────────────
      case "delete_quest_chain": {
        const chainId = String(p.chain_id ?? "");
        if (!chainId) throw new Error("chain_id required");
        await sb.from("quest_chain_items").delete().eq("chain_id", chainId);
        await sb.from("quest_chains").delete().eq("id", chainId).eq("user_id", userId);
        result = { deleted: true };
        break;
      }

      // ── DELETE SKILL CHAIN ───────────────────────────────────────────────────
      case "delete_skill_chain": {
        const chainId = String(p.chain_id ?? "");
        if (!chainId) throw new Error("chain_id required");
        await sb.from("skill_chain_items").delete().eq("chain_id", chainId);
        await sb.from("skill_chains").delete().eq("id", chainId).eq("user_id", userId);
        result = { deleted: true };
        break;
      }

      // ── ADD TO CHAIN ─────────────────────────────────────────────────────────
      case "add_quest_to_chain": {
        const { chain_id, quest_id, position } = p as any;
        if (!chain_id || !quest_id) throw new Error("chain_id and quest_id required");
        const pos = position !== undefined ? Number(position) :
          ((await sb.from("quest_chain_items").select("position").eq("chain_id", chain_id).order("position", { ascending: false }).limit(1)).data?.[0]?.position ?? -1) + 1;
        await sb.from("quest_chain_items").upsert({ chain_id, quest_id, position: pos }, { onConflict: "chain_id,quest_id" });
        result = { added: true, position: pos };
        break;
      }

      case "add_skill_to_chain": {
        const { chain_id, skill_id, position } = p as any;
        if (!chain_id || !skill_id) throw new Error("chain_id and skill_id required");
        const pos = position !== undefined ? Number(position) :
          ((await sb.from("skill_chain_items").select("position").eq("chain_id", chain_id).order("position", { ascending: false }).limit(1)).data?.[0]?.position ?? -1) + 1;
        await sb.from("skill_chain_items").upsert({ chain_id, skill_id, position: pos }, { onConflict: "chain_id,skill_id" });
        result = { added: true, position: pos };
        break;
      }

      // ── REMOVE FROM CHAIN ────────────────────────────────────────────────────
      case "remove_from_chain": {
        const { item_id, chain_type } = p as any;
        if (!item_id) throw new Error("item_id required");

        // chain_type hint lets callers be explicit; otherwise try quest first then skill
        let deleted = false;
        if (!chain_type || chain_type === "quest") {
          const { error, count } = await sb.from("quest_chain_items").delete({ count: "exact" }).eq("id", item_id);
          if (!error && (count ?? 0) > 0) deleted = true;
        }
        if (!deleted && (!chain_type || chain_type === "skill")) {
          const { error, count } = await sb.from("skill_chain_items").delete({ count: "exact" }).eq("id", item_id);
          if (!error && (count ?? 0) > 0) deleted = true;
        }

        if (!deleted) throw new Error(`No chain item found with id ${item_id}`);
        result = { removed: true, item_id };
        break;
      }

      default:
        throw new Error(`Unknown action: ${action}`);
    }

    return new Response(JSON.stringify(result), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return new Response(JSON.stringify({ error: msg }), { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  }
});
