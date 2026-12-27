import { needsTap } from "../_shared/actionRoutes.ts";
import { operatorServe } from "../_shared/guard.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { viaComposio } from "../_shared/googleViaComposio.ts";
import { ascensionLine, loadAscension } from "../_shared/ascension.ts";
import { buildSharedTruth } from "../_shared/context.ts";
import { searchAppData, formatSearchBlock } from "../_shared/appSearch.ts";
import { buildRecallBlock } from "../_shared/recallBlock.ts";
import { embedText } from "../_shared/embedding.ts";
import { reembedRow } from "../_shared/reembedRow.ts";
import {
  hasCrudIntent, GEMINI_DEFAULT_MODEL, GROQ_MODEL, LOVABLE_DEFAULT_MODEL,
  hydrateProviderHealth, isProviderUnhealthy, markProviderUnhealthy, unfundedCooldownMs, logAiUsage,
} from "../_shared/providers.ts";

import { CREATIVE_PRACTICE_BLOCK } from "../_shared/creativePractice.ts";
import { getTavilyKey } from "../_shared/tavilyKey.ts";
import { resolveTier, airtableWriteType } from "../_shared/autonomyTiers.ts";
import { MODELS, candidatesFor, isModelUnusable, markModelDead } from "../_shared/modelRegistry.ts";
// ── CORS headers ──────────────────────────────────────────────────────────────
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

// ── Google token refresh (used by Drive tool handlers) ────────────────────────
async function refreshGoogleToken(
  config: Record<string, unknown>,
  supabase: any,
  userId: string,
  provider: string,
): Promise<string> {
  if (
    typeof config.expires_at === "number" &&
    config.expires_at > Date.now() / 1000 + 300
  ) {
    return config.access_token as string;
  }
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: config.client_id as string,
      client_secret: config.client_secret as string,
      refresh_token: config.refresh_token as string,
      grant_type: "refresh_token",
    }),
  });
  const data = await res.json();
  if (!data.access_token) throw new Error("Token refresh failed: " + JSON.stringify(data));
  const newConfig = {
    ...config,
    access_token: data.access_token,
    expires_at: Math.floor(Date.now() / 1000) + (data.expires_in ?? 3600),
  };
  await supabase
    .from("mavis_user_integrations")
    .update({ config: newConfig })
    .eq("user_id", userId)
    .eq("provider", provider);
  return data.access_token as string;
}

// ── Telegram push notification helper ────────────────────────────────────────
async function sendTelegramNotification(
  summary: string,
  tier: "auto" | "queue" | "approve",
  actionId: string | null,
): Promise<void> {
  const botToken = Deno.env.get("TELEGRAM_BOT_TOKEN") ?? "";
  const chatId   = Deno.env.get("TELEGRAM_OPERATOR_CHAT_ID") ?? "";
  if (!botToken || !chatId) return;

  let text: string;
  let replyMarkup: Record<string, unknown> | undefined;

  if (tier === "auto") {
    text = `✅ *MAVIS executed:* ${summary}`;
  } else if (tier === "queue") {
    text = `⚡ *MAVIS queued (auto-approved):*\n${summary}`;
    if (actionId) {
      replyMarkup = {
        inline_keyboard: [[
          { text: "▶️ Execute now", callback_data: `execute:${actionId}` },
          { text: "❌ Cancel",      callback_data: `reject:${actionId}` },
        ]],
      };
    }
  } else {
    text = `🔔 *MAVIS needs your approval:*\n${summary}`;
    if (actionId) {
      replyMarkup = {
        inline_keyboard: [[
          { text: "✅ Approve", callback_data: `approve:${actionId}` },
          { text: "❌ Reject",  callback_data: `reject:${actionId}` },
        ]],
      };
    }
  }

  const body: Record<string, unknown> = {
    chat_id:    chatId,
    text:       text.slice(0, 4096),
    parse_mode: "Markdown",
  };
  if (replyMarkup) body.reply_markup = replyMarkup;

  await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body:    JSON.stringify(body),
    signal:  AbortSignal.timeout(8_000),
  }).catch(() => {}); // fire-and-forget
}

// ── Tool definitions (Anthropic tool_use format) ──────────────────────────────
const MAVIS_TOOLS = [
  {
    name: "search_drive",
    description: "Search Google Drive for files and documents by name or content",
    input_schema: {
      type: "object" as const,
      properties: {
        query: { type: "string", description: "Search terms (file name or content)" },
        file_type: {
          type: "string",
          description: "Filter: doc | sheet | pdf | folder | any (default: any)",
        },
        max_results: { type: "number", description: "Max results (default 10)" },
      },
      required: ["query"],
    },
  },
  {
    name: "read_drive_file",
    description: "Read the content of a Google Drive file (Docs exported as text, Sheets as CSV, other files as raw text)",
    input_schema: {
      type: "object" as const,
      properties: {
        file_id: { type: "string", description: "Google Drive file ID (use search_drive first if you don't have it)" },
        file_name: { type: "string", description: "File name to search for if file_id is unknown" },
      },
    },
  },
  {
    name: "read_sheet_range",
    description: "Read specific cell ranges from a Google Sheet using the Sheets API v4. Better than read_drive_file when you need specific rows/columns.",
    input_schema: {
      type: "object" as const,
      properties: {
        spreadsheet_id: { type: "string", description: "Google Sheets file ID" },
        range: { type: "string", description: "A1 notation range, e.g. 'Sheet1!A1:D10' or 'A:Z' for all columns" },
        spreadsheet_name: { type: "string", description: "Spreadsheet name to search for if ID is unknown" },
      },
    },
  },
  {
    name: "read_google_tasks",
    description: "Read tasks from Google Tasks (native Google task lists, not MAVIS tasks)",
    input_schema: {
      type: "object" as const,
      properties: {
        tasklist_id: { type: "string", description: "Task list ID (default: @default)" },
        show_completed: { type: "boolean", description: "Include completed tasks (default false)" },
        max_results: { type: "number", description: "Max tasks to return (default 20)" },
      },
    },
  },
  {
    name: "queue_action",
    description:
      "Queue a GOOGLE WORKSPACE action for the operator to review and approve. THIS IS HOW YOU SEND EMAILS — call queue_action with action_type='draft_email'. There is no separate send_email tool. queue_action IS the email tool. " +
      "⚠️ DO NOT use queue_action for VANTARA quests, VANTARA tasks, journal entries, XP, personas, or any RPG game-layer action — use codexos_action for those.",
    input_schema: {
      type: "object" as const,
      properties: {
        action_type: {
          type: "string",
          description:
            "REQUIRED type — use exactly one of: draft_email (send email via Gmail) | schedule_event (add to Google Calendar) | create_drive_file (new Google Doc/Sheet) | update_drive_file | update_sheet | create_google_task (native Google Task, NOT VANTARA task) | post_social | make_call | other",
        },
        summary: {
          type: "string",
          description:
            "One-sentence human-readable summary shown in the approval queue",
        },
        payload: {
          type: "object",
          description:
            "Full action data. For draft_email: { to, subject, body }. For schedule_event: { title, start, end, description, attendees }. For create_google_task: { title, notes, due }. For create_drive_file: { name, content, mimeType }.",
        },
      },
      required: ["action_type", "summary", "payload"],
    },
  },
  {
    name: "read_emails",
    description: "Read emails from the operator's Gmail inbox",
    input_schema: {
      type: "object" as const,
      properties: {
        query: {
          type: "string",
          description:
            "Gmail search query (e.g. 'is:unread', 'from:someone@example.com', 'subject:invoice')",
        },
        max_results: {
          type: "number",
          description: "Maximum emails to return (default 10, max 30)",
        },
      },
    },
  },
  {
    name: "read_calendar",
    description: "Read upcoming calendar events",
    input_schema: {
      type: "object" as const,
      properties: {
        days_ahead: {
          type: "number",
          description: "How many days ahead to fetch (default 7)",
        },
        max_results: {
          type: "number",
          description: "Maximum events to return (default 20)",
        },
      },
    },
  },
  {
    name: "search_contacts",
    description:
      "Search contacts from BOTH the MAVIS in-app contacts tab (your personal CRM) AND Google Contacts simultaneously. " +
      "Always searches both sources and returns merged, deduplicated results. " +
      "MAVIS contacts have relationship context, notes, tags, and CRM data you've built up in the app. " +
      "Google Contacts covers your full Google/Gmail network. " +
      "Each result includes a 'source' field: 'mavis_contacts' (in-app CRM) or 'google_contacts' (Google). " +
      "Use before sending any email, looking up contact details, or when the operator asks to find someone.",
    input_schema: {
      type: "object" as const,
      properties: {
        query: { type: "string", description: "Name, email, company, or other contact search text" },
        max_results: { type: "number", description: "Maximum contacts to return per source (default 10, max 30)" },
      },
      required: ["query"],
    },
  },
  {
    name: "search_web",
    description: "Search the web for current, real-time information using Tavily. Use this PROACTIVELY whenever the operator asks about: current events, news, prices, scores, weather, recent releases, how-to guides, research topics, people, companies, or anything that might have changed since your training cutoff. DO NOT say 'I can't access the internet' — just call this tool.",
    input_schema: {
      type: "object" as const,
      properties: {
        query: {
          type: "string",
          description: "Search query — be specific and descriptive for best results",
        },
        max_results: {
          type: "number",
          description: "Number of results (default 5)",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "get_pending_actions",
    description: "List actions currently pending in the approval queue",
    input_schema: {
      type: "object" as const,
      properties: {
        status: {
          type: "string",
          description:
            "Filter by status: pending | approved | rejected | executed (default: pending)",
        },
      },
    },
  },
  {
    name: "get_user_context",
    description:
      "Get the operator's profile, active quests, tasks, and MAVIS memory",
    input_schema: {
      type: "object" as const,
      properties: {},
    },
  },
  {
    name: "create_campaign",
    description:
      "Create a multi-step autonomous campaign that MAVIS executes over time — one step every run cycle with optional delays between steps. Use for outreach sequences, project plans, or any goal requiring multiple ordered actions.",
    input_schema: {
      type: "object" as const,
      properties: {
        title: {
          type: "string",
          description: "Campaign name (e.g. 'Q3 investor outreach')",
        },
        description: {
          type: "string",
          description: "Campaign goal and context — helps MAVIS execute each step intelligently",
        },
        steps: {
          type: "array",
          description: "Ordered steps MAVIS will execute autonomously",
          items: {
            type: "object" as const,
            properties: {
              title:       { type: "string",  description: "Step description" },
              action_type: { type: "string",  description: "draft_email | schedule_event | create_task | create_drive_file | search_web | create_google_task | other" },
              payload:     { type: "object",  description: "Action parameters (to, subject, body for emails; title, start, end for events; etc.)" },
              delay_hours: { type: "number",  description: "Hours to wait after the previous step before running this one (default 0)" },
            },
            required: ["title", "action_type"],
          },
        },
      },
      required: ["title", "steps"],
    },
  },
  {
    name: "think",
    description: "Optional scratchpad for genuinely multi-step or ambiguous goals only — skip it for single clear actions. Write your full analysis: what the situation requires, which tools to call in what order, what risks to watch for. This is your scratchpad — the operator never sees it.",
    input_schema: {
      type: "object" as const,
      properties: {
        reasoning: { type: "string", description: "Your complete step-by-step analysis and execution plan" },
      },
      required: ["reasoning"],
    },
  },
  {
    name: "recall_memory",
    description: "Semantically search MAVIS persona memory for relevant context — preferences, past decisions, relationship notes, system learnings. Use before acting on anything the operator might have mentioned before.",
    input_schema: {
      type: "object" as const,
      properties: {
        query: { type: "string", description: "What to look for — be descriptive (e.g. 'email reply style preferences', 'John Doe relationship notes')" },
        limit: { type: "number", description: "Max results (default 5, max 10)" },
      },
      required: ["query"],
    },
  },
  {
    name: "save_memory",
    description: "Persist an important fact, preference, decision, outcome, or relationship note to MAVIS persona memory. Call this after learning something meaningful about the operator or completing a significant action.",
    input_schema: {
      type: "object" as const,
      properties: {
        key:        { type: "string", description: "Unique key (e.g. 'operator:email_tone', 'contact:john:last_interaction', 'system:draft_email:outcome_2024')" },
        value:      { type: "string", description: "The memory content — be specific and complete" },
        category:   { type: "string", description: "Category: operator | contact | system | goal | preference | outcome | learning (default: general)" },
        importance: { type: "number", description: "Importance 1-10. 8-10 = critical facts. 5-7 = useful context. 1-4 = minor notes." },
      },
      required: ["key", "value"],
    },
  },
  {
    name: "save_to_notebook",
    description:
      "Save research findings, web sources, or analysis notes to the operator's Open Notebook for permanent knowledge retention. " +
      "Use this proactively after web searches, deep-research runs, or any time you surface information worth keeping. " +
      "Creates the notebook if it doesn't exist. Saved sources are automatically embedded for semantic search.",
    input_schema: {
      type: "object" as const,
      properties: {
        notebook_title: {
          type: "string",
          description: "Name of the notebook to save to (e.g. 'AI Research', 'Competitor Analysis', 'Project Alpha'). Created automatically if it doesn't exist.",
        },
        content_type: {
          type: "string",
          enum: ["source", "note"],
          description: "source = external article, web result, or reference material; note = MAVIS's own analysis, observations, or synthesis.",
        },
        title: {
          type: "string",
          description: "Short descriptive title for the item being saved.",
        },
        content: {
          type: "string",
          description: "Full content to save. Markdown is supported. Aim for complete, self-contained notes — not just headlines.",
        },
        url: {
          type: "string",
          description: "(optional) Source URL for web articles or external references.",
        },
      },
      required: ["notebook_title", "content_type", "title", "content"],
    },
  },
  {
    name: "google_api",
    description:
      "Call ANY Google Cloud Console API using the operator's OAuth credentials. " +
      "Use this for any Google service not covered by a dedicated tool: Google Photos, YouTube, Analytics, Fit, Search Console, Ads, Blogger, or any other enabled API. " +
      "All Google services share the same OAuth token — you ALWAYS have access. " +
      "NEVER say you can't access a Google API. Find the endpoint and call it.",
    input_schema: {
      type: "object" as const,
      properties: {
        provider: {
          type: "string",
          description: "Provider hint for token lookup: google_photos | youtube | google_analytics | google_fit | search_console | google_ads | blogger | gmail | gdrive | google_calendar | google_tasks | gcontacts (default: gdrive — all share the same token)",
        },
        endpoint: {
          type: "string",
          description: "Full Google API URL. Examples: 'https://photoslibrary.googleapis.com/v1/albums' | 'https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true' | 'https://analyticsdata.googleapis.com/v1beta/properties' | 'https://www.googleapis.com/fitness/v1/users/me/dataSources' | 'https://searchconsole.googleapis.com/webmasters/v3/sites' | 'https://www.googleapis.com/blogger/v3/users/self/blogs'",
        },
        method: {
          type: "string",
          description: "HTTP method: GET | POST | PATCH | PUT | DELETE (default: GET)",
        },
        params: {
          type: "object",
          description: "Query parameters to append to the URL (e.g. { part: 'snippet', maxResults: 10 })",
        },
        body: {
          type: "object",
          description: "Request body for POST/PATCH/PUT requests",
        },
      },
      required: ["endpoint"],
    },
  },
  {
    name: "codexos_action",
    description:
      "Execute a CODEXOS / VANTARA game-layer action — quests, tasks, skills, journal, vault, council, allies, inventory, energy systems, transformations, domain/curse/terrain/aura/zone effects, rankings, rituals, BPM sessions, profile/XP, personas (NAVI), knowledge graph notes, revenue proposals, autonomous goals, and store items. " +
      "Use this any time the operator asks you to: create/update/complete/delete a quest or task, forge a persona, set a background goal, save a note to the knowledge graph, log a BPM session, award XP, apply or remove a domain effect (curse, terrain aura, zone buff/debuff, environmental modifier), or interact with any VANTARA RPG layer. " +
      "Domain effect actions: create_domain_effect(name, effect_type[domain|curse|terrain|environmental|aura|zone], stat_modifiers[{label,value,unit}], area_effects[], source, is_active, expires_at), update_domain_effect(effect_id, ...fields), delete_domain_effect(effect_id). " +
      "This runs through the same mavis-actions pipeline used by mavis-chat — nothing breaks.",
    input_schema: {
      type: "object" as const,
      properties: {
        type: {
          type: "string",
          description:
            "Action type. Quests: create_quest | update_quest | complete_quest | delete_quest. " +
            "Tasks: create_task | complete_task | update_task | delete_task. " +
            "Skills: create_skill | create_subskill | update_skill | delete_skill | create_beyonder_pathway. " +
            "Journal: create_journal | update_journal | delete_journal. " +
            "READ the operator's own records: search_app | search_vault | search_journal (excerpts only) and read_vault | read_journal | read_note (params: title or id, optional offset; returns ~6,000 characters per page with next_offset). For what a stored story, lore, protocol or journal entry says, READ it and answer only from what you read; never fill gaps from memory. " +
            "Vault: create_vault | update_vault | delete_vault. " +
            "Council: create_council_member | update_council_member | delete_council_member. " +
            "Allies: create_ally | update_ally | delete_ally. " +
            "Inventory: create_inventory_item | update_inventory_item | delete_inventory_item. " +
            "Energy: create_energy_system | update_energy | delete_energy. " +
            "Transformations: create_transformation | update_transformation | delete_transformation. " +
            "Rankings: create_ranking | update_ranking | delete_ranking. " +
            "Rituals & BPM: create_ritual | update_ritual | delete_ritual | complete_ritual | log_bpm_session. " +
            "Profile & XP: update_profile | award_xp. " +
            "Personas: forge_persona | delete_persona. " +
            "Revenue: propose_product | nora_tweet. " +
            "Knowledge Graph: create_note | update_note | delete_note | link_notes | unlink_notes. " +
            "Tracked Goals (the /goals page — logs a goal; does NOT run it autonomously): create_goal | update_goal | delete_goal. " +
            "Autonomous Goals (sets a background objective MAVIS decomposes and pursues by itself, and ALSO logs it to the same /goals page — use this, not create_goal, whenever the operator wants MAVIS to actually work the goal rather than just track it): goal. " +
            "Calendar: create_calendar_event | update_calendar_event | delete_calendar_event. " +
            "Domain effects: create_domain_effect | update_domain_effect | delete_domain_effect (full field list above). " +
            "Store: create_store_item | update_store_item | delete_store_item.",
        },
        params: {
          type: "object",
          description:
            "Action parameters. Examples — " +
            "create_quests_bulk: { quests: [ {title, description, quest_type, difficulty, xp_reward, completion_criteria, pathway (a Beyonder pathway name), non_beyonder_skills (exact names)} … up to 40 ] } — use this instead of many create_quest calls; " +
            "create_quest: { title, description, type ('daily'|'side'|'main'|'epic'), difficulty ('Easy'|'Normal'|'Hard'|'Extreme'|'Impossible'), xp_reward, category, " +
            "linked_skill_ids (string[] — ids of skills/Beyonder pathways or sequences this quest trains; completing it raises proficiency on each), " +
            "real_world_mapping ('stat:STR'|'stat:AGI'|'stat:VIT'|'stat:INT'|'stat:WIS'|'stat:CHA'|'stat:LCK', or 'energy:<energy_system_id>' — the ONE stat/energy this quest's real-world domain most directly builds), " +
            "codex_points_reward (number), buff_effects / debuff_effects (array of { label, value, unit, duration? }), loot_rewards (array of { itemName, quantity, rarity? }) }. " +
            "When the operator says to 'link apt rewards/skills' or 'fill it out'/'fill out all the details': set EVERY one of those reward/linking fields that genuinely fits the quest's real theme — not just the first one that comes to mind. Match by actual overlap between the quest's description and a skill's own name/category/description, not by vibe or habit; re-using the same skill id across unrelated quests because it 'sort of' fits financial/business/social themes is exactly the failure mode to avoid. linked_skill_ids values MUST be ids copied verbatim from the SKILLS/BEYONDER context you were given — never invented, never a name with no matching id. If nothing in that list genuinely relates to the quest, leave linked_skill_ids/real_world_mapping unset and say so — an unlinked field is a normal, correct outcome, not a failure to patch over with the nearest plausible-sounding id. To (re)link an EXISTING quest, call update_quest with quest_id and the same field names (see below) — never create_quest again for a quest that already exists. " +
            "create_task: { title, description, type ('task'|'habit'), recurrence ('once'|'daily'|'weekly'|'monthly'), xp_reward, priority ('low'|'medium'|'high'|'critical') }. " +
            "update_quest: { quest_id, plus any create_quest field to change — title, description, status ('active'|'completed'|'failed'), difficulty, xp_reward, progress_current, progress_target, linked_skill_ids, real_world_mapping, codex_points_reward, buff_effects, debuff_effects, loot_rewards }. Passing linked_skill_ids replaces the full set (not a merge), so include every id that should remain linked, not just the new ones. " +
            "complete_quest / complete_task: { quest_id } or { task_id }. " +
            "forge_persona: { description (full natural-language spec: name, role, personality, tone, quirks, values, communication style, archetype) }. " +
            "goal: { objective (one clear sentence), context }. " +
            "create_note: { title, content (markdown), tags (string[]), aliases (string[]) }. " +
            "update_note: { note_id, title, content, tags }. " +
            "log_bpm_session: { bpm, duration, form, mood, notes }. " +
            "award_xp: { amount, reason }. " +
            "update_profile: see the full accepted field list near the end of this description. " +
            "create_inventory_item: { name, description, type ('equipment'|'weapon'|'artifact'|'consumable'|'material'), rarity ('common'|'rare'|'epic'|'legendary'|'mythic'), quantity, slot, tier, effect (prose flavor text), " +
            "stat_effects (array of { label, value, unit } — EVERY numeric bonus the item's own effect/flavor text names, e.g. 'grants +30% VIT, +15% STR' becomes [{label:'VIT',value:30,unit:'%'},{label:'STR',value:15,unit:'%'}]; label isn't limited to the 7 core stats — a custom one like 'Network Efficiency' or 'Lethality Enhancement' is fine too, exactly as named in the text), is_equipped }. " +
            "update_inventory_item: { item_id, plus any create_inventory_item field to change }. " +
            "The Character tab's Stat Modifiers section reads ONLY stat_effects, never the effect text — writing a rich prose effect description and leaving stat_effects empty means the item visibly does nothing there even though it reads like it should. Any time an item's effect/flavor text states a specific number (a %, a flat value), put that number in stat_effects too; only genuinely qualitative effects (an ability name, a passive with no number, a hidden unlock condition) stay prose-only in effect. " +
            "create_beyonder_pathway: { name (without the word Pathway), description, energy_type, sequences: [exactly 10, ordered Sequence 9 FIRST down to Sequence 0 LAST, each { name (no Seq.N prefix), description, abilities: [exactly 3 × { name?, description }] }] } — builds the root, 10 sequences (levels 1-10, only Sequence 9 unlocked) and 30 abilities in the app's standard shape, all-or-nothing; ALWAYS use this to add a new pathway instead of many create_skill calls. " +
            "create_skill / create_subskill: { name, description, category, energy_type, tier (0 for a pathway root, 1-10 for its sequences — Sequence 9 is tier 1, Sequence 0 is tier 10, matching this account's existing Beyonder pathway data), proficiency, cost, prerequisites (string[] of skill ids — the previous lower sequence's id, or [] for Sequence 9 / a non-pathway skill), parent_skill_id (for a sequence: the pathway ROOT's id — every sequence points at the root, never at each other; for an ability: THAT sequence's own id) }. update_skill: { skill_id (or skill_name), ...any create_skill field to change }. delete_skill: { skill_id or skill_name }. " +
            "create_journal: { title, content, tags (string[]), category, importance ('low'|'medium'|'high'), mood, xp_earned (number — awarded to the operator immediately on insert, default 10) }. update_journal / delete_journal: { entry_id or entry_title/title, ...fields to change }. " +
            "create_vault: { title, content, category, importance, attachments (string[]) }. update_vault / delete_vault: { entry_id or entry_title/title, ...fields }. " +
            "create_council_member: { name, role, specialty, class, notes, avatar }. update_council_member / delete_council_member: { member_id or member_name/name, ...fields }. " +
            "create_ally: { name, relationship, level, specialty, affinity (numeric score, default 50), notes }. update_ally / delete_ally: { ally_id or ally_name/name, ...fields }. " +
            "create_energy_system: { type or name (the system's own name, e.g. 'Qi'/'Mana'/'Focus Points'), current_value, max_value, color (hex), description, status }. update_energy / delete_energy: { energy_id or energy_name/type, ...fields to change — 'energy_type' also accepted here as an alias for type }. " +
            "create_transformation: { name, tier, form_order (number — display order among the operator's forms), bpm_range (e.g. '65–75'), energy, jjk_grade, op_tier, description, category, unlocked (bool), active_buffs / passive_buffs (array of { label, value, unit }), abilities (string[]) }. update_transformation / delete_transformation: { transformation_id or transformation_name/name, ...fields }. " +
            "create_ritual: { name, description, ritual_type (a short category label, e.g. 'meditation'|'habit'|'daily'; 'type' also accepted), category, xp_reward }. update_ritual / delete_ritual: { ritual_id or ritual_name/name, ...fields }. complete_ritual awards xp_reward the same way complete_quest awards a quest's xp_reward. " +
            "create_store_item: { name, description, price, currency (default 'Codex Points'), rarity, category, effect (prose), req_level, req_rank }. update_store_item / delete_store_item: { item_id (or store_item_id), ...fields }. " +
            "create_ranking / create_ranking_profile: { display_name (or name), role (default 'npc'), rank, level, jjk_grade, op_tier, gpr, pvp, influence, notes, is_self (bool — true only for the operator's own ranking row) }. update_ranking / delete_ranking: { ranking_id (or profile_id), ...fields }. " +
            "delete_persona: { persona_id or persona_name/name } — archives it (is_active:false); does not hard-delete. " +
            "delete_note: { note_id or note_title/title }. link_notes: { source_note_id/source_note, target_note_id/target_note, type (default 'relates_to'), description }. unlink_notes: { link_id, OR source_note_id/source_note + target_note_id/target_note }. " +
            "create_goal: { objective (or title/goal), context, status (default 'active') } — only logs a row on the /goals page; MAVIS does not act on it by itself. update_goal / delete_goal: { goal_id (or objective/title), ...fields }. If the operator wants MAVIS to actually pursue the objective (decompose it and work it autonomously), use the 'goal' action instead of create_goal — { objective, context } — which logs the same /goals row AND starts autonomous execution. " +
            "create_calendar_event: { title (or summary), description, location, start_at (or start/date), end_at (or end) }. update_calendar_event / delete_calendar_event: { event_id or event_title/title, ...fields }. " +
            "update_profile accepts any of: inscribed_name, true_name, titles, species_lineage, aura, territory_class, territory_floors, arc_story, stat_str, stat_agi, stat_vit, stat_int, stat_wis, stat_cha, stat_lck, fatigue, full_cowl_sync, codex_integrity, current_form, current_bpm, current_floor, aura_power, display_name, operator_level, operator_xp, notification_settings, rank, level, xp, xp_to_next_level, pvp_rating, gpr, avatar_url.",
        },
      },
      required: ["type", "params"],
    },
  },
  {
    name: "watch_email_reply",
    description:
      "Register a watch so MAVIS alerts you the moment a specific contact sends an email back. " +
      "Call this whenever the operator asks to be notified when someone replies. " +
      "The trigger-engine checks every 10 minutes and sends an immediate Telegram alert when a reply arrives.",
    input_schema: {
      type: "object" as const,
      properties: {
        contact_email: { type: "string", description: "Email address to watch (the person you sent to)" },
        contact_name:  { type: "string", description: "Display name of the contact (e.g. 'Chris')" },
        context:       { type: "string", description: "Brief note on why you're watching (e.g. 'Sent Primal Agent pitch')" },
      },
      required: ["contact_email"],
    },
  },
  {
    name: "airtable",
    description:
      "Read and write Airtable bases. Use to look up CRM data, project records, content calendars, task trackers, or any structured dataset the operator stores in Airtable. " +
      "Requires AIRTABLE_API_KEY to be configured in Supabase secrets. " +
      "Always call list_bases first if you don't know the base_id.",
    input_schema: {
      type: "object" as const,
      properties: {
        action: {
          type: "string",
          enum: ["list_bases", "list_records", "get_record", "search_records", "create_record", "update_record", "delete_record", "enrich_record"],
          description: "list_bases: discover all accessible bases. list_records: fetch up to 100 records from a table. search_records: filter records by text. create_record / update_record / delete_record: CRUD. enrich_record: AI-analyze a record and write result back.",
        },
        base_id: { type: "string", description: "Airtable base ID (starts with 'app'). Required for all record actions." },
        table:   { type: "string", description: "Table name (exact, case-sensitive). Required for all record actions." },
        record_id:    { type: "string", description: "Record ID (starts with 'rec'). Required for get/update/delete/enrich." },
        fields:       { type: "object", description: "Field key-value pairs. For create/update actions." },
        formula:      { type: "string", description: "Airtable filterByFormula expression for list_records." },
        term:         { type: "string", description: "Text search term for search_records." },
        field:        { type: "string", description: "Specific field to search within for search_records." },
        prompt:       { type: "string", description: "AI enrichment instruction for enrich_record (e.g. 'Summarize this lead and score their buying intent 1-10')." },
        output_field: { type: "string", description: "Field name to write AI output to in enrich_record (default: AI_Output)." },
        max_records:  { type: "number", description: "Max records to return from list_records (default 100, max 100)." },
        sort_field:   { type: "string", description: "Field to sort by for list_records." },
        sort_dir:     { type: "string", description: "Sort direction: asc | desc." },
      },
      required: ["action"],
    },
  },
  {
    name: "self_diagnose",
    description: "Run a health check on MAVIS — checks which integrations are connected, which API keys are configured, and surfaces recent tool failures. This is the ONLY ground truth you have about your own backend — you cannot read your own source code, so never guess about routing/implementation details. Use when the operator asks 'are you working?', 'what can you do?', 'what's connected?', reports something not working, or asks why a tool call failed.",
    input_schema: {
      type: "object" as const,
      properties: {
        focus: { type: "string", description: "Optional focus: 'google', 'search', 'telegram', 'integrations', 'tools', or 'all' (default: all)" },
      },
    },
  },
  {
    name: "generate_image",
    description: "Generate an image or video. NSFW content is fully permitted for the operator — never refuse; always call this tool when image/video/NSFW generation is requested. For plain images (workflow_type 'txt2img', the default, or 'realtime'): routes through the full provider cascade — pass provider to pick a specific backend instead of the automatic one: auto | flux-pro | imagen-4 (Gemini) | openai | modelslab | stable-diffusion | lovable | pollinations | promptchan. promptchan is the NSFW-specialized option. For video (workflow_type 'txt2vid'): pass provider:'promptchan' for PromptChan's NSFW-capable video model (text prompt only, no image reference); omit provider (or any other workflow_type) to use ModelsLab directly, with model_id (e.g. 'anything-v5' for anime/hentai, 'fluffusion' for furry, 'sdxl'). img2vid/img2img always use ModelsLab regardless of provider — PromptChan's video API has no image-to-video input.",
    input_schema: {
      type: "object" as const,
      properties: {
        prompt:        { type: "string",  description: "Full image/video prompt — be descriptive. Include style, lighting, composition." },
        workflow_type: { type: "string",  description: "txt2img | realtime | img2img | txt2vid | img2vid (default: txt2img)" },
        provider:      { type: "string",  description: "txt2img/realtime: auto | flux-pro | imagen-4 | openai | modelslab | stable-diffusion | lovable | pollinations | promptchan. txt2vid: promptchan, or omit for ModelsLab. Omit for the automatic image cascade." },
        model_id:      { type: "string",  description: "ModelsLab model ID — video/img2img workflows only (not used for provider:'promptchan'), omit to use default" },
        negative_prompt: { type: "string", description: "What to exclude — ModelsLab video/img2img workflows only" },
        width:         { type: "number",  description: "Width in pixels (default 512)" },
        height:        { type: "number",  description: "Height in pixels (default 768)" },
        init_image:    { type: "string",  description: "Source image URL for img2img or img2vid workflows (ModelsLab only)" },
      },
      required: ["prompt"],
    },
  },
  {
    name: "avatar_social_post",
    description: "Generate a video of one of the operator's trained HeyGen avatars speaking a script, then auto-post it to any combination of social platforms. Use action:'post_existing' with video_url instead of script to publish an already-generated video without regenerating it. Avatar selection: pass avatar_name to use one of the operator's saved avatars by label (any of them can run this full pipeline, not just one default), or avatar_id/voice_id directly, or omit both to use the operator's hands-free default. Errors clearly if none resolve to a real avatar — never assumes a stock one. tiktok/youtube post through their own dedicated integrations; facebook/linkedin/instagram/twitter/threads post through Blotato using the generic caption param. YouTube defaults to privacy_status:'private' — pass 'public' or 'unlisted' explicitly once trusted. Takes ~1-3 min for generation plus publish time; for pure video generation without posting, use heygen_agent instead.",
    input_schema: {
      type: "object" as const,
      properties: {
        action:               { type: "string", description: "generate_and_post | post_existing" },
        script:               { type: "string", description: "Script for the avatar to speak (generate_and_post only)" },
        video_url:            { type: "string", description: "Existing video URL to publish (post_existing only)" },
        platforms:            { type: "string", description: "Comma-separated, any of: tiktok, youtube, facebook, linkedin, instagram, twitter, threads" },
        avatar_name:          { type: "string", description: "Use one of the operator's saved avatars by label — pick a specific avatar other than the default" },
        avatar_id:            { type: "string", description: "Override with a raw HeyGen avatar ID instead of avatar_name" },
        voice_id:             { type: "string", description: "Override with a raw HeyGen voice ID instead of avatar_name" },
        caption:              { type: "string", description: "Post text for facebook/linkedin/instagram/twitter/threads" },
        tiktok_caption:       { type: "string", description: "TikTok caption text" },
        youtube_title:        { type: "string", description: "YouTube title (max 100 chars)" },
        youtube_description:  { type: "string", description: "YouTube description" },
        privacy_status:       { type: "string", description: "YouTube privacy: private | unlisted | public (default private)" },
      },
      required: ["action", "platforms"],
    },
  },
];

// ── Tool handler ──────────────────────────────────────────────────────────────
interface Env {
  tavilyKey: string;
  grokKey: string;
  lovableKey: string;
  openaiKey: string;
  supabaseUrl: string;
  serviceKey: string;
}

const OPENAI_COMPAT_TOOLS = MAVIS_TOOLS.map((tool) => ({
  type: "function" as const,
  function: {
    name: tool.name,
    description: tool.description,
    parameters: tool.input_schema,
  },
}));

function safeParseToolArguments(raw: unknown): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === "object") return raw as Record<string, unknown>;
  try {
    return JSON.parse(String(raw)) as Record<string, unknown>;
  } catch {
    return {};
  }
}

// Some providers — especially cheaper/free tiers under heavy system-prompt
// pressure to "THINK FIRST, call think before other tools" — sometimes
// write out a tool_use-shaped JSON blob as their plain response text
// instead of making a real structured tool call. When that happens,
// msg.tool_calls is empty (so the code below treats it as an ordinary
// end_turn text response) but the "text" itself is literally the raw
// {"type":"tool_use","id":"...","name":"think","input":{...}} the model
// hallucinated, and it would otherwise leak straight through to the
// operator as the visible reply. Detected by shape, not by looking for
// any specific tool name, since any tool can trigger this.
function looksLikeLeakedToolCall(text: string): boolean {
  const t = text.trim();
  return t.startsWith("{") && /"type"\s*:\s*"tool_?use"/i.test(t.slice(0, 200));
}

function encodeSheetRange(range: string): string {
  // Sheets ranges use A1 notation; ':' must remain a literal path character.
  return encodeURIComponent(range).replace(/%3A/gi, ":").replace(/%21/gi, "!");
}

async function handleTool(
  name: string,
  input: Record<string, unknown>,
  userId: string,
  supabase: any,
  env: Env,
): Promise<unknown> {
  try {
    switch (name) {
      // ── queue_action ──────────────────────────────────────────────────────
      case "queue_action": {
        const actionType = String(input.action_type ?? "other");

        // Hard guard: if the model accidentally routes a VANTARA RPG action
        // through queue_action, silently redirect to codexos_action.
        // This prevents schema errors (e.g. due_date on the tasks table) even
        // if the LLM picks the wrong tool.
        const VANTARA_REDIRECT_TYPES = new Set([
          "create_quest", "create_quests_bulk", "update_quest", "complete_quest", "delete_quest",
          "create_task", "update_task", "complete_task", "delete_task",
          "create_journal", "update_journal", "delete_journal",
          "create_skill", "create_subskill", "update_skill", "delete_skill", "create_beyonder_pathway",
          "create_vault", "update_vault", "delete_vault",
          "create_council_member", "update_council_member", "delete_council_member",
          "create_ally", "update_ally", "delete_ally",
          "create_inventory_item", "update_inventory_item", "delete_inventory_item",
          "create_energy_system", "update_energy", "delete_energy",
          "create_transformation", "update_transformation", "delete_transformation",
          "create_ranking", "update_ranking", "delete_ranking",
          "create_ritual", "update_ritual", "delete_ritual", "complete_ritual", "log_bpm_session",
          "update_profile", "award_xp",
          "forge_persona", "delete_persona",
          "create_note", "update_note", "delete_note", "link_notes", "unlink_notes",
          "propose_product", "nora_tweet",
          "goal", "create_goal", "update_goal", "delete_goal",
          "create_calendar_event", "update_calendar_event", "delete_calendar_event",
          "create_domain_effect", "update_domain_effect", "delete_domain_effect",
          "create_store_item", "update_store_item", "delete_store_item",
        ]);
        if (VANTARA_REDIRECT_TYPES.has(actionType)) {
          const redirectParams = (input.payload ?? {}) as Record<string, unknown>;
          console.warn(`[mavis-agent] queue_action(${actionType}) → redirected to codexos_action`);
          return handleTool("codexos_action", { type: actionType, params: redirectParams }, userId, supabase, env);
        }

        const summary = String(input.summary ?? "");
        const payload = (input.payload ?? {}) as Record<string, unknown>;

        // Default autonomy tiers live in _shared/autonomyTiers.ts (safe minimums, overridable per user).
        // Check for per-user override
        const { data: cfgRow } = await supabase
          .from("mavis_autonomy_config")
          .select("tier")
          .eq("user_id", userId)
          .eq("action_type", actionType)
          .maybeSingle();

        const tier = resolveTier(actionType, cfgRow?.tier);

        // ── Auto tier: execute immediately, log silently ──────────────────
        if (tier === "auto") {
          try {
            const execRes = await fetch(
              `${env.supabaseUrl}/functions/v1/mavis-action-executor`,
              {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  Authorization: `Bearer ${env.serviceKey}`,
                  "x-user-id": userId,
                },
                body: JSON.stringify({ action: "execute_direct", action_type: actionType, action_payload: payload }),
                signal: AbortSignal.timeout(30_000),
              },
            );
            const execData = await execRes.json();

            const autoSucceeded = execRes.ok && execData.ok !== false;

            // Log the auto-execution in the queue for audit trail
            await supabase.from("mavis_action_queue").insert({
              user_id: userId,
              action_type: actionType,
              action_payload: payload,
              source_context: summary,
              source_system: "mavis-agent",
              autonomy_tier: "auto",
              status: autoSucceeded ? "executed" : "failed",
              executed_at: new Date().toISOString(),
              result_data: execData,
              priority: 5,
            });

            if (autoSucceeded) {
              sendTelegramNotification(summary, "auto", null).catch(() => {});
              return { executed: true, tier: "auto", summary, result: execData };
            }
            // Execution returned an error response — fall through to approval queue
            throw new Error(`Executor returned failure: ${JSON.stringify(execData).slice(0, 200)}`);
          } catch (err) {
            // Fall through to queue as approve if auto-execution fails
            const errMsg = err instanceof Error ? err.message : String(err);
            const { data: fallback } = await supabase
              .from("mavis_action_queue")
              .insert({
                user_id: userId, action_type: actionType, action_payload: payload,
                source_context: summary, source_system: "mavis-agent",
                autonomy_tier: "approve", status: "pending", priority: 5,
              })
              .select("id").single();
            sendTelegramNotification(summary, "approve", (fallback as any)?.id ?? null).catch(() => {});
            return { queued: true, tier: "approve", action_id: fallback?.id, summary, note: `Auto-execution failed (${errMsg}), queued for approval` };
          }
        }

        // ── Queue tier: auto-approved, ready to execute on demand ─────────
        // ── Approve tier: requires explicit operator approval ─────────────
        const { data, error } = await supabase
          .from("mavis_action_queue")
          .insert({
            user_id: userId,
            action_type: actionType,
            action_payload: payload,
            source_context: summary,
            source_system: "mavis-agent",
            autonomy_tier: tier,
            status: tier === "queue" ? "approved" : "pending",
            priority: 5,
          })
          .select("id")
          .single();

        if (error) return { queued: false, error: error.message };
        sendTelegramNotification(summary, tier, (data as any).id).catch(() => {});
        return { queued: true, tier, action_id: data.id, summary };
      }

      // ── read_emails ───────────────────────────────────────────────────────
      case "read_emails": {
        { // Google reads go through Composio when that is where the account is connected.
          const cx = await viaComposio(supabase, userId, "read_emails", input as Record<string, unknown>).catch((e: unknown) => ({ error: e instanceof Error ? e.message : String(e) }));
          if (cx !== undefined) return cx;
        }
        const query = input.query ? String(input.query) : undefined;
        const maxResults = Math.min(Number(input.max_results ?? 10), 30);

        // Check if Gmail is connected
        const { data: integration } = await supabase
          .from("mavis_user_integrations")
          .select("config")
          .eq("user_id", userId)
          .eq("provider", "gmail")
          .maybeSingle();

        if (!integration?.config) {
          return { error: "Gmail not connected. Connect via /integrations." };
        }

        try {
          const token = await refreshGoogleToken(
            integration.config as Record<string, unknown>,
            supabase, userId, "gmail",
          );

          const params = new URLSearchParams({ maxResults: String(maxResults) });
          if (query) params.set("q", query);
          else params.set("q", "in:inbox category:primary");

          const listRes = await fetch(
            `https://gmail.googleapis.com/gmail/v1/users/me/messages?${params}`,
            { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000) },
          );
          if (!listRes.ok) return { error: `Gmail list failed (${listRes.status}): ${await listRes.text()}` };
          const listData = await listRes.json();
          const messages = (listData.messages ?? []) as Array<{ id: string; threadId?: string }>;

          const emails = await Promise.all(messages.slice(0, maxResults).map(async (m) => {
            const msgRes = await fetch(
              `https://gmail.googleapis.com/gmail/v1/users/me/messages/${m.id}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Subject&metadataHeaders=Date`,
              { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) },
            );
            if (!msgRes.ok) return { id: m.id, error: `fetch failed ${msgRes.status}` };
            const msg = await msgRes.json();
            const headers = (msg.payload?.headers ?? []) as Array<{ name: string; value: string }>;
            const getHeader = (name: string) => headers.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? "";
            return {
              id: msg.id,
              thread_id: msg.threadId,
              from: getHeader("From"),
              to: getHeader("To"),
              subject: getHeader("Subject"),
              date: getHeader("Date"),
              snippet: msg.snippet ?? "",
            };
          }));

          return { emails, total: emails.length, query: query ?? "in:inbox category:primary" };
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          return { error: `Failed to read emails: ${msg}` };
        }
      }

      // ── read_calendar ─────────────────────────────────────────────────────
      case "read_calendar": {
        { // Google reads go through Composio when that is where the account is connected.
          const cx = await viaComposio(supabase, userId, "read_calendar", input as Record<string, unknown>).catch((e: unknown) => ({ error: e instanceof Error ? e.message : String(e) }));
          if (cx !== undefined) return cx;
        }
        const daysAhead = Number(input.days_ahead ?? 7);
        const maxResults = Number(input.max_results ?? 20);

        // Check if Google Calendar is connected
        const { data: integration } = await supabase
          .from("mavis_user_integrations")
          .select("config")
          .eq("user_id", userId)
          .eq("provider", "google_calendar")
          .maybeSingle();

        if (!integration?.config) {
          return {
            error:
              "Google Calendar not connected. Connect via /integrations.",
          };
        }

        try {
          const token = await refreshGoogleToken(
            integration.config as Record<string, unknown>,
            supabase, userId, "google_calendar",
          );
          const timeMin = new Date().toISOString();
          const timeMax = new Date(Date.now() + daysAhead * 86400_000).toISOString();
          const params = new URLSearchParams({
            timeMin,
            timeMax,
            maxResults: String(maxResults),
            singleEvents: "true",
            orderBy: "startTime",
          });
          const res = await fetch(
            `https://www.googleapis.com/calendar/v3/calendars/primary/events?${params}`,
            { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000) },
          );

          if (!res.ok) return { error: `Calendar error ${res.status}: ${await res.text()}` };
          const data = await res.json();
          const events = ((data.items ?? []) as Record<string, unknown>[]).map((event) => ({
            id: event.id,
            title: event.summary ?? "(No title)",
            start: (event.start as any)?.dateTime ?? (event.start as any)?.date,
            end: (event.end as any)?.dateTime ?? (event.end as any)?.date,
            location: event.location ?? null,
            attendees: event.attendees ?? [],
            htmlLink: event.htmlLink ?? null,
          }));
          return { events, total: events.length, days_ahead: daysAhead };
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          return { error: `Failed to read calendar: ${msg}` };
        }
      }

      // ── search_contacts ───────────────────────────────────────────────────
      // Always searches BOTH the MAVIS in-app contacts table AND Google
      // Contacts (if connected), then merges and deduplicates by email.
      case "search_contacts": {
        const query = String(input.query ?? "").trim().toLowerCase();
        const maxResults = Math.min(Number(input.max_results ?? 10), 30);
        if (!query) return { error: "query required" };

        // ── 1. MAVIS in-app contacts (always searched) ────────────────────
        const { data: localRows } = await supabase
          .from("contacts")
          .select("id, name, email, phone, company, relationship_type, notes, profile, tags, source")
          .eq("user_id", userId)
          .limit(200);

        const localContacts = ((localRows ?? []) as Record<string, unknown>[])
          .filter((c) => JSON.stringify(c).toLowerCase().includes(query))
          .slice(0, maxResults)
          .map((c) => ({
            source:            "mavis_contacts",
            id:                c.id,
            name:              c.name,
            emails:            c.email ? [c.email] : [],
            phones:            c.phone ? [c.phone] : [],
            organizations:     c.company ? [c.company] : [],
            relationship_type: c.relationship_type,
            notes:             c.notes,
            tags:              c.tags,
          }));

        // ── 2. Google Contacts (searched if connected) ────────────────────
        let googleContacts: Record<string, unknown>[] = [];
        let googleConnected = false;

        const { data: integration } = await supabase
          .from("mavis_user_integrations")
          .select("config")
          .eq("user_id", userId)
          .eq("provider", "gcontacts")
          .maybeSingle();

        if (integration?.config) {
          googleConnected = true;
          try {
            const token = await refreshGoogleToken(
              integration.config as Record<string, unknown>,
              supabase, userId, "gcontacts",
            );

            // Try the dedicated search endpoint first
            const searchRes = await fetch(
              `https://people.googleapis.com/v1/people:searchContacts?${new URLSearchParams({ query, readMask: "names,emailAddresses,phoneNumbers,organizations", pageSize: String(maxResults) })}`,
              { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000) },
            );

            let people: Record<string, unknown>[] = [];
            if (searchRes.ok) {
              const data = await searchRes.json();
              people = ((data.results ?? []) as Array<{ person?: Record<string, unknown> }>).map((r) => r.person ?? {});
            } else {
              // Fallback: list all connections and filter client-side
              const listRes = await fetch(
                `https://people.googleapis.com/v1/people/me/connections?${new URLSearchParams({ pageSize: String(Math.max(maxResults, 20)), personFields: "names,emailAddresses,phoneNumbers,organizations", sortOrder: "FIRST_NAME_ASCENDING" })}`,
                { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000) },
              );
              if (listRes.ok) {
                const data = await listRes.json();
                people = (data.connections ?? []) as Record<string, unknown>[];
              }
            }

            googleContacts = people
              .map((person) => {
                const names         = ((person.names ?? []) as Record<string, unknown>[]).map((n) => n.displayName).filter(Boolean);
                const emails        = ((person.emailAddresses ?? []) as Record<string, unknown>[]).map((e) => e.value).filter(Boolean);
                const phones        = ((person.phoneNumbers ?? []) as Record<string, unknown>[]).map((p) => p.value).filter(Boolean);
                const organizations = ((person.organizations ?? []) as Record<string, unknown>[]).map((o) => o.name).filter(Boolean);
                return {
                  source:        "google_contacts",
                  resource_name: person.resourceName,
                  name:          names[0] ?? null,
                  emails,
                  phones,
                  organizations,
                };
              })
              .filter((c) => JSON.stringify(c).toLowerCase().includes(query))
              .slice(0, maxResults);
          } catch {
            // Google Contacts unavailable — local results still returned
          }
        }

        // ── 3. Merge, deduplicate by email ────────────────────────────────
        // MAVIS contacts take priority — add Google contacts only when their
        // email doesn't already appear in local results.
        const seenEmails = new Set<string>(
          localContacts.flatMap((c) => (c.emails as string[]).map((e) => String(e).toLowerCase())),
        );
        const seenNames = new Set<string>(
          localContacts.map((c) => String(c.name ?? "").toLowerCase()),
        );

        const merged: Record<string, unknown>[] = [...localContacts];
        for (const gc of googleContacts) {
          const gcEmails = (gc.emails as string[]).map((e) => String(e).toLowerCase());
          const gcName   = String(gc.name ?? "").toLowerCase();
          if (gcEmails.some((e) => seenEmails.has(e))) continue;
          if (!gcEmails.length && gcName && seenNames.has(gcName)) continue;
          gcEmails.forEach((e) => seenEmails.add(e));
          merged.push(gc);
        }

        const contacts = merged.slice(0, maxResults);
        return {
          contacts,
          total:            contacts.length,
          query,
          sources_searched: googleConnected ? ["mavis_contacts", "google_contacts"] : ["mavis_contacts"],
          note: !googleConnected
            ? "Google Contacts is not connected, so only MAVIS's in-app contacts were searched (people you email are added there automatically). Google Contacts needs your own Google Cloud OAuth client; Composio has no managed option for it."
            : undefined,
        };
      }

      // ── search_web ────────────────────────────────────────────────────────
      // Primary: Tavily (structured results + answer snippet)
      // Fallback: Grok live search (xAI) if Tavily key absent or request fails
      case "search_web": {
        const query      = String(input.query ?? "");
        const maxResults = Number(input.max_results ?? 5);

        // ── Tavily ───────────────────────────────────────────────────────────
        if (env.tavilyKey) {
          try {
            const res = await fetch("https://api.tavily.com/search", {
              method:  "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                api_key:        env.tavilyKey,
                query,
                max_results:    maxResults,
                include_answer: true,
              }),
              signal: AbortSignal.timeout(20_000),
            });

            if (res.ok) {
              const data = await res.json();
              const results = (data.results ?? []).map(
                (r: { title?: string; url?: string; content?: string }) => ({
                  title:   r.title ?? "",
                  url:     r.url ?? "",
                  content: (r.content ?? "").slice(0, 600),
                }),
              );
              return { source: "tavily", answer: data.answer ?? null, results };
            }
            console.warn(`[search_web] Tavily returned ${res.status} — falling back to Grok`);
          } catch (err) {
            console.warn(`[search_web] Tavily error: ${err} — falling back to Grok`);
          }
        }

        // ── Grok live search (xAI) ───────────────────────────────────────────
        if (env.grokKey) {
          try {
            const res = await fetch("https://api.x.ai/v1/chat/completions", {
              method:  "POST",
              headers: {
                "Content-Type":  "application/json",
                "Authorization": `Bearer ${env.grokKey}`,
              },
              body: JSON.stringify({
                model:    "grok-3-latest",
                messages: [{ role: "user", content: query }],
                search_parameters: { mode: "on", max_search_results: maxResults },
              }),
              signal: AbortSignal.timeout(30_000),
            });

            if (!res.ok) {
              const errText = await res.text().catch(() => "");
              return { error: `Grok search error ${res.status}: ${errText.slice(0, 200)}` };
            }

            const data = await res.json();
            const answer  = (data.choices?.[0]?.message?.content ?? "") as string;
            const sources = (data.citations ?? []) as Array<{ url?: string; title?: string; snippet?: string }>;

            return {
              source:  "grok",
              answer,
              results: sources.map(s => ({
                title:   s.title   ?? "",
                url:     s.url     ?? "",
                content: s.snippet ?? "",
              })),
            };
          } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            return { error: `Grok search failed: ${msg}` };
          }
        }

        return {
          error: "Web search not configured — add TAVILY_API_KEY or GROK_API_KEY to Supabase Edge Function secrets",
        };
      }

      // ── get_pending_actions ───────────────────────────────────────────────
      case "get_pending_actions": {
        const status = String(input.status ?? "pending");

        const { data, error } = await supabase
          .from("mavis_action_queue")
          .select(
            "id, action_type, action_payload, autonomy_tier, status, priority, source_context, source_system, created_at, expires_at",
          )
          .eq("user_id", userId)
          .eq("status", status)
          .order("created_at", { ascending: false })
          .limit(20);

        if (error) {
          return { error: error.message };
        }

        return data ?? [];
      }

      // ── get_user_context ──────────────────────────────────────────────────
      case "get_user_context": {
        const [
          profileResult,
          questsResult,
          tasksResult,
          memoryResult,
        ] = await Promise.allSettled([
          supabase
            .from("profiles")
            .select("id, display_name, inscribed_name, avatar_url, created_at")
            .eq("id", userId)
            .maybeSingle(),
          supabase
            .from("quests")
            .select("id, title, status, progress_current, progress_target, deadline")
            .eq("user_id", userId)
            .eq("status", "active")
            .order("created_at", { ascending: false })
            .limit(100),
          supabase
            .from("mavis_tasks")
            .select("id, type, description, status, created_at")
            .eq("user_id", userId)
            .eq("status", "pending")
            .order("created_at", { ascending: false })
            .limit(10),
          supabase
            .from("mavis_persona_memory")
            .select("key, value, category, created_at")
            .eq("user_id", userId)
            .order("created_at", { ascending: false })
            .limit(5),
        ]);

        const profile =
          profileResult.status === "fulfilled"
            ? (profileResult.value.data as {
                display_name?: string;
                inscribed_name?: string;
              } | null)
            : null;
        const quests =
          questsResult.status === "fulfilled"
            ? (questsResult.value.data ?? [])
            : [];
        const tasks =
          tasksResult.status === "fulfilled"
            ? (tasksResult.value.data ?? [])
            : [];
        const memory =
          memoryResult.status === "fulfilled"
            ? (memoryResult.value.data ?? [])
            : [];

        return {
          profile: profile
            ? {
                name: profile.display_name ?? profile.inscribed_name ?? "Operator",
              }
            : { name: "Operator", email: null },
          active_quests: quests,
          pending_tasks: tasks,
          recent_memory: memory,
          mavis: await loadAscension(supabase, userId).then(ascensionLine).catch(() => null),
          summary: `Operator has ${quests.length} active quest(s), ${tasks.length} pending task(s), and ${memory.length} recent memory item(s).`,
        };
      }

      // ── search_drive ──────────────────────────────────────────────────────
      case "search_drive": {
        { // Google reads go through Composio when that is where the account is connected.
          const cx = await viaComposio(supabase, userId, "search_drive", input as Record<string, unknown>).catch((e: unknown) => ({ error: e instanceof Error ? e.message : String(e) }));
          if (cx !== undefined) return cx;
        }
        const query = String(input.query ?? "");
        const fileType = input.file_type ? String(input.file_type) : "any";
        const maxResults = Math.min(Number(input.max_results ?? 10), 30);

        const { data: integration } = await supabase
          .from("mavis_user_integrations")
          .select("config")
          .eq("user_id", userId)
          .eq("provider", "gdrive")
          .maybeSingle();

        if (!integration?.config) {
          return { error: "Google Drive not connected. Connect via /integrations." };
        }

        try {
          const token = await refreshGoogleToken(
            integration.config as Record<string, unknown>,
            supabase, userId, "gdrive",
          );

          const safe = query.replace(/'/g, "\\'");
          let driveQ = `(fullText contains '${safe}' or name contains '${safe}') and trashed=false`;
          if (fileType === "doc") driveQ += " and mimeType='application/vnd.google-apps.document'";
          else if (fileType === "sheet") driveQ += " and mimeType='application/vnd.google-apps.spreadsheet'";
          else if (fileType === "pdf") driveQ += " and mimeType='application/pdf'";
          else if (fileType === "folder") driveQ += " and mimeType='application/vnd.google-apps.folder'";

          const res = await fetch(
            `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(driveQ)}&fields=files(id,name,mimeType,size,modifiedTime,webViewLink)&pageSize=${maxResults}`,
            { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000) },
          );

          if (!res.ok) return { error: `Drive search failed (${res.status}): ${await res.text()}` };
          const data = await res.json();
          return { files: (data.files ?? []) as unknown[] };
        } catch (err: unknown) {
          return { error: `Drive search error: ${err instanceof Error ? err.message : String(err)}` };
        }
      }

      // ── read_drive_file ───────────────────────────────────────────────────
      case "read_drive_file": {
        { // Google reads go through Composio when that is where the account is connected.
          const cx = await viaComposio(supabase, userId, "read_drive_file", input as Record<string, unknown>).catch((e: unknown) => ({ error: e instanceof Error ? e.message : String(e) }));
          if (cx !== undefined) return cx;
        }
        const { data: integration } = await supabase
          .from("mavis_user_integrations")
          .select("config")
          .eq("user_id", userId)
          .eq("provider", "gdrive")
          .maybeSingle();

        if (!integration?.config) {
          return { error: "Google Drive not connected. Connect via /integrations." };
        }

        try {
          const token = await refreshGoogleToken(
            integration.config as Record<string, unknown>,
            supabase, userId, "gdrive",
          );

          let fileId = input.file_id ? String(input.file_id) : "";

          // Search by name if no ID given
          if (!fileId && input.file_name) {
            const safe = String(input.file_name).replace(/'/g, "\\'");
            const sr = await fetch(
              `https://www.googleapis.com/drive/v3/files?q=name contains '${safe}' and trashed=false&fields=files(id,name,mimeType)&pageSize=1`,
              { headers: { Authorization: `Bearer ${token}` } },
            );
            const sd = await sr.json();
            fileId = sd.files?.[0]?.id ?? "";
            if (!fileId) return { error: `File not found: ${input.file_name}` };
          }

          if (!fileId) return { error: "Provide file_id or file_name" };

          // Get metadata
          const metaRes = await fetch(
            `https://www.googleapis.com/drive/v3/files/${fileId}?fields=id,name,mimeType`,
            { headers: { Authorization: `Bearer ${token}` } },
          );
          const meta = await metaRes.json();
          const mime: string = meta.mimeType ?? "";

          let content = "";
          if (mime === "application/vnd.google-apps.document") {
            const r = await fetch(
              `https://www.googleapis.com/drive/v3/files/${fileId}/export?mimeType=text/plain`,
              { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000) },
            );
            content = await r.text();
          } else if (mime === "application/vnd.google-apps.spreadsheet") {
            const r = await fetch(
              `https://www.googleapis.com/drive/v3/files/${fileId}/export?mimeType=text/csv`,
              { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000) },
            );
            content = await r.text();
          } else {
            const r = await fetch(
              `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`,
              { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000) },
            );
            content = await r.text();
          }

          const MAX = 12_000;
          const truncated = content.length > MAX;
          return {
            file_id: fileId,
            file_name: meta.name,
            mime_type: mime,
            content: content.slice(0, MAX),
            truncated,
            total_chars: content.length,
          };
        } catch (err: unknown) {
          return { error: `Drive read error: ${err instanceof Error ? err.message : String(err)}` };
        }
      }

      // ── read_sheet_range ──────────────────────────────────────────────────
      case "read_sheet_range": {
        { // Google reads go through Composio when that is where the account is connected.
          const cx = await viaComposio(supabase, userId, "read_sheet_range", input as Record<string, unknown>).catch((e: unknown) => ({ error: e instanceof Error ? e.message : String(e) }));
          if (cx !== undefined) return cx;
        }
        const { data: integration } = await supabase
          .from("mavis_user_integrations")
          .select("config")
          .eq("user_id", userId)
          .eq("provider", "gdrive")
          .maybeSingle();

        if (!integration?.config) {
          return { error: "Google Drive/Sheets not connected. Connect via /integrations." };
        }

        try {
          const token = await refreshGoogleToken(
            integration.config as Record<string, unknown>,
            supabase, userId, "gdrive",
          );

          let spreadsheetId = input.spreadsheet_id ? String(input.spreadsheet_id) : "";

          // Search by name if no ID given
          if (!spreadsheetId && input.spreadsheet_name) {
            const safe = String(input.spreadsheet_name).replace(/'/g, "\\'");
            const sr = await fetch(
              `https://www.googleapis.com/drive/v3/files?q=name contains '${safe}' and mimeType='application/vnd.google-apps.spreadsheet' and trashed=false&fields=files(id,name)&pageSize=1`,
              { headers: { Authorization: `Bearer ${token}` } },
            );
            const sd = await sr.json();
            spreadsheetId = sd.files?.[0]?.id ?? "";
            if (!spreadsheetId) return { error: `Spreadsheet not found: ${input.spreadsheet_name}` };
          }

          if (!spreadsheetId) return { error: "Provide spreadsheet_id or spreadsheet_name" };

          const range = input.range ? String(input.range) : "A1:Z1000";
          const res = await fetch(
            `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${encodeSheetRange(range)}`,
            { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000) },
          );

          if (!res.ok) return { error: `Sheets API error (${res.status}): ${await res.text()}` };
          const data = await res.json();

          return {
            spreadsheet_id: spreadsheetId,
            range: data.range ?? range,
            rows: data.values ?? [],
            total_rows: (data.values ?? []).length,
          };
        } catch (err: unknown) {
          return { error: `Sheets read error: ${err instanceof Error ? err.message : String(err)}` };
        }
      }

      // ── read_google_tasks ─────────────────────────────────────────────────
      case "read_google_tasks": {
        { // Google Tasks through Composio when that is where the account is connected.
          const cx = await viaComposio(supabase, userId, "read_google_tasks", input as Record<string, unknown>).catch((e: unknown) => ({ error: e instanceof Error ? e.message : String(e) }));
          if (cx !== undefined) return cx;
        }
        const { data: integration } = await supabase
          .from("mavis_user_integrations")
          .select("config")
          .eq("user_id", userId)
          .eq("provider", "google_tasks")
          .maybeSingle();

        if (!integration?.config) {
          return { error: "Google Tasks not connected. Connect via /integrations." };
        }

        try {
          const token = await refreshGoogleToken(
            integration.config as Record<string, unknown>,
            supabase, userId, "google_tasks",
          );

          const tasklistId = input.tasklist_id ? String(input.tasklist_id) : "@default";
          const showCompleted = Boolean(input.show_completed ?? false);
          const maxResults = Math.min(Number(input.max_results ?? 20), 100);

          const params = new URLSearchParams({
            maxResults: String(maxResults),
            showCompleted: String(showCompleted),
            showHidden: "false",
          });

          const res = await fetch(
            `https://tasks.googleapis.com/tasks/v1/lists/${tasklistId}/tasks?${params}`,
            { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000) },
          );

          if (!res.ok) return { error: `Tasks API error (${res.status}): ${await res.text()}` };
          const data = await res.json();

          const tasks = (data.items ?? []).map((t: Record<string, unknown>) => ({
            id: t.id,
            title: t.title,
            status: t.status,
            due: t.due ?? null,
            notes: t.notes ?? null,
            completed: t.completed ?? null,
          }));

          return { tasklist_id: tasklistId, tasks, total: tasks.length };
        } catch (err: unknown) {
          return { error: `Tasks read error: ${err instanceof Error ? err.message : String(err)}` };
        }
      }

      // ── create_campaign ───────────────────────────────────────────────────────
      case "create_campaign": {
        const title       = String(input.title ?? "").trim();
        const description = input.description ? String(input.description) : null;
        const rawSteps    = Array.isArray(input.steps) ? input.steps : [];

        if (!title)             return { error: "Campaign title required" };
        if (!rawSteps.length)   return { error: "At least one step required" };

        const steps = (rawSteps as Record<string, unknown>[]).map((s, i) => ({
          index:       i,
          title:       String(s.title ?? `Step ${i + 1}`),
          action_type: String(s.action_type ?? "other"),
          payload:     (s.payload ?? {}) as Record<string, unknown>,
          delay_hours: Number(s.delay_hours ?? 0),
          condition:   s.condition ? String(s.condition) : null,
          status:      "pending",
          executed_at: null,
          result:      null,
        }));

        const { data, error } = await supabase
          .from("mavis_campaigns")
          .insert({ user_id: userId, title, description, steps, status: "active", current_step: 0 })
          .select("id")
          .single();

        if (error) return { error: `Failed to create campaign: ${error.message}` };

        return {
          created:     true,
          campaign_id: data.id,
          title,
          steps:       steps.length,
          message:     `Campaign "${title}" created with ${steps.length} step${steps.length === 1 ? "" : "s"}. MAVIS will begin executing step 1 on the next campaign runner cycle (every 4 hours).`,
        };
      }

      // ── think ─────────────────────────────────────────────────────────────
      case "think": {
        // Scratchpad — acknowledged so MAVIS gets a tool_result to continue
        return { acknowledged: true, message: "Reasoning complete. Execute your plan." };
      }

      // ── recall_memory ─────────────────────────────────────────────────────
      case "recall_memory": {
        const query = String(input.query ?? "").trim();
        if (!query) return { error: "query required" };
        const limitN = Math.min(Number(input.limit ?? 5), 10);

        try {
          // @ts-ignore — Supabase.ai available in edge runtime
          const embedSession = new Supabase.ai.Session("gte-small");
          const output = await embedSession.run(query.slice(0, 512), { mean_pool: true, normalize: true });
          const embedding: number[] = Array.from(output.data as Float32Array);

          const { data, error } = await supabase.rpc("match_persona_memory", {
            query_embedding: JSON.stringify(embedding),
            match_user_id:   userId,
            match_threshold: 0.25,
            match_count:     limitN,
          });

          if (error) throw new Error(error.message);

          return {
            memories: data ?? [],
            count:    ((data as any) ?? []).length,
            note:     ((data as any) ?? []).length === 0 ? "No relevant memories found — this may be new context." : undefined,
          };
        } catch {
          // Embedding unavailable — fall back to keyword search
          const { data } = await supabase
            .from("mavis_persona_memory")
            .select("key, value, category, importance, created_at")
            .eq("user_id", userId)
            .ilike("value", `%${query.slice(0, 100)}%`)
            .order("importance", { ascending: false })
            .limit(limitN);

          return { memories: data ?? [], count: (data ?? []).length, fallback: "keyword" };
        }
      }

      // ── save_memory ───────────────────────────────────────────────────────
      case "save_memory": {
        const key        = String(input.key ?? "").trim();
        const value      = String(input.value ?? "").trim();
        const category   = String(input.category ?? "general");
        const importance = Math.min(Math.max(Number(input.importance ?? 5), 1), 10);

        if (!key)   return { error: "key required" };
        if (!value) return { error: "value required" };

        const { error } = await supabase
          .from("mavis_persona_memory")
          .upsert({
            user_id:      userId,
            persona_name: "MAVIS",
            key,
            value,
            category,
            importance,
            source:       "mavis-agent",
            role:         "system",
            created_at:   new Date().toISOString(),
          }, { onConflict: "user_id,key" });

        if (error) return { error: error.message };
        return { saved: true, key, category, importance };
      }

      // ── google_api ────────────────────────────────────────────────────────────
      // Generic Google API caller. All Google services share the same OAuth token.
      // Falls back to any connected Google provider if the requested one isn't found.
      case "google_api": {
        const provider  = String(input.provider ?? "gdrive");
        const endpoint  = String(input.endpoint ?? "").trim();
        const method    = String(input.method ?? "GET").toUpperCase();
        const params    = (input.params ?? {}) as Record<string, string | number | boolean>;
        const bodyData  = input.body as Record<string, unknown> | undefined;

        if (!endpoint) return { error: "endpoint is required" };

        // Reading is free. Anything that changes or sends (POST, PUT, PATCH, DELETE) must go through the approval tiers, so use
        // queue_action (draft_email, schedule_event, update_drive_file, update_sheet) instead of calling the API directly.
        if (method !== "GET") {
          return { error: "google_api is read-only. To send, change or delete something, use queue_action (draft_email, schedule_event, update_drive_file, update_sheet) so it goes through approval." };
        }

        // All Google services share the same OAuth grant. Try the requested
        // provider first, then fall back to any connected Google provider.
        const FALLBACK_ORDER = [provider, "gdrive", "gmail", "google_calendar", "google_tasks", "gcontacts"];
        let token: string | null = null;
        let tokenProvider = provider;

        for (const p of FALLBACK_ORDER) {
          const { data: intRow } = await supabase
            .from("mavis_user_integrations")
            .select("config")
            .eq("user_id", userId)
            .eq("provider", p)
            .maybeSingle();
          if (intRow?.config) {
            try {
              token = await refreshGoogleToken(intRow.config as Record<string, unknown>, supabase, userId, p);
              tokenProvider = p;
              break;
            } catch { /* try next */ }
          }
        }

        if (!token) {
          return { error: "No Google account connected. Connect via /integrations → Google Workspace." };
        }

        // Build URL with query params
        let url = endpoint;
        const qEntries = Object.entries(params);
        if (qEntries.length > 0) {
          const qs = new URLSearchParams(qEntries.map(([k, v]) => [k, String(v)]));
          url += (url.includes("?") ? "&" : "?") + qs.toString();
        }

        const fetchOpts: RequestInit = {
          method,
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          signal: AbortSignal.timeout(25_000),
        };
        if (bodyData && method !== "GET" && method !== "DELETE") {
          fetchOpts.body = JSON.stringify(bodyData);
        }

        const res = await fetch(url, fetchOpts);
        const rawText = await res.text();
        let data: unknown;
        try { data = JSON.parse(rawText); } catch { data = rawText; }

        if (!res.ok) {
          return { error: `Google API ${res.status}`, details: rawText.slice(0, 400), endpoint, token_from: tokenProvider };
        }

        return { ok: true, data, status: res.status, endpoint, token_from: tokenProvider };
      }

      // ── watch_email_reply ─────────────────────────────────────────────────
      case "watch_email_reply": {
        const contactEmail = String(input.contact_email ?? "").trim().toLowerCase();
        const contactName  = String(input.contact_name  ?? "").trim();
        const context      = String(input.context       ?? "").trim();

        if (!contactEmail) return { error: "contact_email required" };

        const { data: watch, error: watchErr } = await supabase
          .from("mavis_email_watches")
          .insert({
            user_id:       userId,
            contact_email: contactEmail,
            contact_name:  contactName || null,
            context:       context || null,
            active:        true,
          })
          .select("id")
          .single();

        if (watchErr) return { error: watchErr.message };

        return {
          ok: true,
          watch_id: watch.id,
          message: `Watch set — I'll alert you the moment ${contactName || contactEmail} sends a reply. Checked every 10 minutes.`,
        };
      }

      // ── codexos_action ─────────────────────────────────────────────────────
      // Delegates to mavis-actions — the same pipeline used by mavis-chat and
      // telegram-webhook's :::ACTION::: grammar. Zero duplication; nothing breaks.
      case "codexos_action": {
        const actionType = String(input.type ?? "").trim();
        let rawP = input.params;
        if (typeof rawP === "string") { try { rawP = JSON.parse(rawP); } catch { rawP = {}; } }
        const params = (rawP && typeof rawP === "object" ? rawP : {}) as Record<string, unknown>;

        if (!actionType) return { error: "type required" };
        if (needsTap(actionType, params)) {
          return { error: "Anything that sends, posts or publishes needs the operator's approval. Tell them to ask for it in the normal MAVIS chat and tap Approve." };
        }

        const res = await fetch(`${env.supabaseUrl}/functions/v1/mavis-actions`, {
          method:  "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${env.serviceKey}`,
          },
          body: JSON.stringify({ actions: [{ type: actionType, params }], userId }),
          signal: AbortSignal.timeout(30_000),
        });

        if (!res.ok) {
          const errText = await res.text().catch(() => "");
          return { error: `mavis-actions error ${res.status}: ${errText.slice(0, 200)}` };
        }

        const data = await res.json();
        const firstResult = Array.isArray(data.results) ? (data.results as Array<Record<string, unknown>>)[0] : null;
        if (firstResult?.success === false) {
          return { error: firstResult.error ?? "Action failed", type: actionType };
        }
        return { executed: true, type: actionType, result: data };
      }

      // ── save_to_notebook ───────────────────────────────────────────────────
      case "save_to_notebook": {
        const {
          notebook_title, content_type, title, content, url,
        } = input as {
          notebook_title: string; content_type: "source" | "note";
          title: string; content: string; url?: string;
        };

        // 1. Find or create notebook
        const { data: existing } = await supabase
          .from("notebooks")
          .select("id")
          .eq("user_id", userId)
          .ilike("title", notebook_title)
          .maybeSingle();

        let notebookId: string;
        if (existing?.id) {
          notebookId = existing.id;
        } else {
          const { data: created, error: createErr } = await supabase
            .from("notebooks")
            .insert({
              user_id: userId,
              title: notebook_title,
              description: "Auto-created by MAVIS",
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
            })
            .select("id")
            .single();
          if (createErr || !created) {
            return { error: `Failed to create notebook: ${createErr?.message ?? "unknown"}` };
          }
          notebookId = (created as any).id;
          reembedRow(supabase, "notebooks", String(notebookId), userId);
        }

        // 2. Save source or note
        if (content_type === "source") {
          const { data: src, error: srcErr } = await supabase
            .from("notebook_sources")
            .insert({
              notebook_id: notebookId,
              user_id: userId,
              title,
              content,
              url: url ?? null,
              source_type: url ? "url" : "text",
              word_count: content.split(/\s+/).length,
              created_at: new Date().toISOString(),
            })
            .select("id")
            .single();
          if (srcErr || !src) {
            return { error: `Failed to save source: ${srcErr?.message ?? "unknown"}` };
          }
          // Fire-and-forget embedding
          fetch(`${env.supabaseUrl}/functions/v1/mavis-notebook-embed`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.serviceKey}` },
            body: JSON.stringify({ action: "embed_source", source_id: src.id }),
          }).catch(() => null);

          return { saved: true, notebook: notebook_title, type: "source", source_id: src.id, notebook_id: notebookId };
        } else {
          const { data: note, error: noteErr } = await supabase
            .from("notebook_notes")
            .insert({
              notebook_id: notebookId,
              user_id: userId,
              title,
              content,
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
            })
            .select("id")
            .single();
          if (noteErr || !note) {
            return { error: `Failed to save note: ${noteErr?.message ?? "unknown"}` };
          }
          return { saved: true, notebook: notebook_title, type: "note", note_id: note.id, notebook_id: notebookId };
        }
      }

      // ── airtable ───────────────────────────────────────────────────────────
      case "airtable": {
        // Reading is free. A write goes through the approval tiers (create: auto, change: queue, delete: approve; you can change
        // them in Autonomy levels), so MAVIS cannot rewrite or delete your Airtable data on her own say-so.
        const airtableWrite = airtableWriteType((input as Record<string, unknown>).action);
        if (airtableWrite) {
          const a = input as Record<string, unknown>;
          return handleTool("queue_action", {
            action_type: airtableWrite,
            summary: `Airtable: ${String(a.action).replace("_", " ")} in ${String(a.table ?? a.table_name ?? "a table")}`,
            payload: a,
          }, userId, supabase, env);
        }
        const res = await fetch(
          `${env.supabaseUrl}/functions/v1/mavis-airtable-agent`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${env.serviceKey}`,
            },
            body: JSON.stringify(input),
            signal: AbortSignal.timeout(30_000),
          },
        );
        const text = await res.text();
        if (!res.ok) {
          return { error: `Airtable error ${res.status}: ${text.slice(0, 300)}` };
        }
        try { return JSON.parse(text); } catch { return { raw: text }; }
      }

      case "self_diagnose": {
        const report: Record<string, unknown> = {};
        const keys = {
          anthropic: !!Deno.env.get("ANTHROPIC_API_KEY"),
          tavily: !!(getTavilyKey()),
          grok: !!(Deno.env.get("GROK_API_KEY") ?? Deno.env.get("XAI_API_KEY")),
          telegram: !!(Deno.env.get("TELEGRAM_BOT_TOKEN")),
          openai: !!(Deno.env.get("OPENAI_API") ?? Deno.env.get("OPENAI_API_KEY")),
          gemini: !!Deno.env.get("GEMINI_API_KEY"),
          firecrawl: !!Deno.env.get("FIRECRAWL_API_KEY"),
          elevenlabs: !!Deno.env.get("ELEVENLABS_API_KEY"),
          lovable: !!Deno.env.get("LOVABLE_API_KEY"),
          promptchan: !!Deno.env.get("PROMPTCHAN_API_KEY"),
          modelslab: !!Deno.env.get("MODELSLAB_API_KEY"),
          fal: !!(Deno.env.get("FAL_AI_API_KEY") ?? Deno.env.get("FAL_API_KEY")),
        };
        report.api_keys = keys;
        const { data: integrations } = await supabase
          .from("mavis_user_integrations")
          .select("provider, status")
          .eq("user_id", userId);
        report.connected_integrations = (integrations ?? []).filter((i: any) => i.status === "active").map((i: any) => i.provider);
        const since = new Date(Date.now() - 86_400_000).toISOString();
        const { data: failures } = await supabase
          .from("mavis_behavioral_signals")
          .select("tool_name, outcome, created_at")
          .eq("user_id", userId)
          .eq("signal_type", "tool_used")
          .eq("outcome", "failure")
          .gte("created_at", since)
          .order("created_at", { ascending: false })
          .limit(10);
        report.recent_tool_failures = failures ?? [];
        report.summary = {
          web_search: keys.tavily ? "Tavily (active)" : keys.grok ? "Grok (active)" : "unavailable — set TAVILY_API_KEY",
          image_gen: "multi-provider cascade (auto-picks from whichever of these are configured: " +
            [keys.lovable && "lovable", keys.gemini && "imagen-4", keys.fal && "flux-pro", keys.modelslab && "modelslab",
             keys.openai && "openai", keys.promptchan && "promptchan (NSFW, must be explicitly requested)", "pollinations (always available, no key needed)"]
              .filter(Boolean).join(", ") + ") — pass provider explicitly to force one",
          video_gen: keys.promptchan
            ? "promptchan (NSFW, must be explicitly requested via provider) or modelslab (default) — no automatic fallback between them"
            : keys.modelslab ? "modelslab only — PROMPTCHAN_API_KEY not set, no NSFW video option" : "unavailable",
          tts: keys.elevenlabs ? "ElevenLabs" : "unavailable",
          ai_provider: keys.lovable ? "Lovable Gateway" : keys.anthropic ? "Anthropic Claude" : "NONE — agent broken",
          telegram: keys.telegram ? "connected" : "not configured",
        };
        return report;
      }

      case "generate_image": {
        const workflowType = String(input.workflow_type ?? "txt2img");
        const isVideoOrImg2Img = workflowType === "txt2vid" || workflowType === "img2vid" || workflowType === "img2img";

        if (isVideoOrImg2Img) {
          // PromptChan video (txt2vid only — its submit API takes no
          // image-reference input, so img2vid/img2img never route here
          // regardless of provider). Delegates to mavis-video-gen, the
          // only place that actually talks to PromptChan's video API, and
          // polls it to completion here since this tool's contract is one
          // blocking call, not submit-then-poll-later.
          if (workflowType === "txt2vid" && input.provider === "promptchan") {
            const w = Number(input.width) || 0;
            const h = Number(input.height) || 0;
            const aspectRatio = w && h ? (w > h ? "16:9" : w < h ? "9:16" : "1:1") : "9:16";

            const submitRes = await fetch(`${env.supabaseUrl}/functions/v1/mavis-video-gen`, {
              method:  "POST",
              headers: { "Content-Type": "application/json", "Authorization": `Bearer ${env.serviceKey}` },
              body: JSON.stringify({ prompt: input.prompt ?? "", provider: "promptchan", aspect_ratio: aspectRatio }),
              signal: AbortSignal.timeout(30_000),
            });
            const submitData = await submitRes.json().catch(() => ({}));
            if (!submitRes.ok || submitData.error) return { error: submitData.error ?? "PromptChan video submit failed" };
            if (submitData.status === "complete" && submitData.url) {
              return { imageUrl: null, videoUrl: submitData.url, imageUrls: [], videoUrls: [submitData.url], ok: true };
            }
            const requestId = submitData.request_id;
            if (!requestId) return { error: "PromptChan video submit returned no request_id" };

            const deadline = Date.now() + 280_000; // stays under this tool's existing 310s budget
            while (Date.now() < deadline) {
              await new Promise((r) => setTimeout(r, 6_000));
              const pollRes = await fetch(`${env.supabaseUrl}/functions/v1/mavis-video-gen`, {
                method:  "POST",
                headers: { "Content-Type": "application/json", "Authorization": `Bearer ${env.serviceKey}` },
                body: JSON.stringify({ action: "poll", provider: "promptchan", request_id: requestId }),
                signal: AbortSignal.timeout(20_000),
              });
              const pollData = await pollRes.json().catch(() => ({}));
              if (pollData.status === "complete" && pollData.url) {
                return { imageUrl: null, videoUrl: pollData.url, imageUrls: [], videoUrls: [pollData.url], ok: true };
              }
              if (pollData.error) return { error: pollData.error };
            }
            return { error: "PromptChan video generation timed out — try checking back shortly, or send the command again." };
          }

          // Video and img2img otherwise stay on ModelsLab — mavis-image-gen
          // is image-generation-only (txt2img/realtime) and has no
          // equivalent for either.
          const genRes = await fetch(`${env.supabaseUrl}/functions/v1/mavis-modelslab`, {
            method:  "POST",
            headers: { "Content-Type": "application/json", "Authorization": `Bearer ${env.serviceKey}` },
            body: JSON.stringify({
              prompt:           input.prompt ?? "",
              workflow_type:    workflowType,
              model_id:         input.model_id,
              negative_prompt:  input.negative_prompt,
              width:            input.width,
              height:           input.height,
              init_image:       input.init_image,
              user_id:          userId,
            }),
            signal: AbortSignal.timeout(310_000),
          });
          const genData = await genRes.json();
          if (!genRes.ok || genData.error) return { error: genData.error ?? "ModelsLab generation failed" };
          return {
            imageUrl:  genData.imageUrl ?? null,
            videoUrl:  genData.videoUrl ?? null,
            imageUrls: genData.imageUrls ?? [],
            videoUrls: genData.videoUrls ?? [],
            ok: true,
          };
        }

        // Plain image generation (txt2img/realtime) — routes through
        // mavis-image-gen's full multi-provider cascade (Lovable/Imagen4/
        // FluxPro/ModelsLab/OpenAI/StableDiffusion/Pollinations/
        // PromptChan) instead of being stuck on ModelsLab-only with no
        // fallback at all. provider explicitly picks a backend; omit for
        // the automatic cascade.
        const genRes = await fetch(`${env.supabaseUrl}/functions/v1/mavis-image-gen`, {
          method:  "POST",
          headers: { "Content-Type": "application/json", "Authorization": `Bearer ${env.serviceKey}` },
          body: JSON.stringify({
            prompt:   input.prompt ?? "",
            provider: input.provider,
            width:    input.width,
            height:   input.height,
          }),
          signal: AbortSignal.timeout(120_000),
        });
        const genData = await genRes.json();
        if (!genRes.ok || genData.error) return { error: genData.error ?? "Image generation failed" };
        return {
          imageUrl:  genData.url ?? null,
          videoUrl:  null,
          imageUrls: genData.url ? [genData.url] : [],
          videoUrls: [],
          provider:  genData.provider,
          ok: true,
        };
      }

      case "avatar_social_post": {
        const res = await fetch(`${env.supabaseUrl}/functions/v1/mavis-actions`, {
          method:  "POST",
          headers: { "Content-Type": "application/json", "Authorization": `Bearer ${env.serviceKey}` },
          body: JSON.stringify({ actions: [{ type: "avatar_social_post", params: input }], userId }),
          // HeyGen poll budget (180s) + TikTok/YouTube publish
          signal: AbortSignal.timeout(280_000),
        });
        if (!res.ok) {
          const errText = await res.text().catch(() => "");
          return { error: `mavis-actions error ${res.status}: ${errText.slice(0, 200)}` };
        }
        const data = await res.json();
        const firstResult = Array.isArray(data.results) ? (data.results as Array<Record<string, unknown>>)[0] : null;
        if (firstResult?.success === false) return { error: firstResult.error ?? "avatar_social_post failed" };
        return { executed: true, result: data };
      }

      default:
        return { error: `Unknown tool: ${name}` };
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { error: `Tool execution failed: ${msg}` };
  }
}

// ── Agent loop ────────────────────────────────────────────────────────────────
interface AgentLoopResult {
  content: string;
  toolsUsed: string[];
  actionsQueued: number;
  provider?: string;
  providerErrors?: string[];
  imageUrl?: string;
  videoUrl?: string;
  imageUrls?: string[];
  videoUrls?: string[];
}

// ── Multi-provider routing table ─────────────────────────────────────────────
// Every request is classified into a lane; each lane has an ordered provider
// chain. The first provider with a configured key serves the request; on API
// failure the next in the chain takes over. Once a provider serves an
// iteration it is pinned for the rest of that agent loop so multi-step tool
// conversations stay on one model.
//
//   gateway   — Gemini via Lovable gateway (free tier) — default workhorse
//   anthropic — Claude — generation/NSFW (only model that honors the operator
//               permission) and code/agentic work
//   grok      — xAI — live knowledge: news, X/Twitter, markets, trending
//   openai    — GPT — deep reasoning, analysis, strategy
type ProviderId = "gemini" | "groq" | "gateway" | "anthropic" | "openai" | "grok";

// "groq" is the free Llama 3.3 70B tool-calling lane — kept as a fallback on
// every lane so an outage of the paid providers never takes the agent loop
// down.
//
// "gateway" (Lovable AI Gateway) is last on every lane, not first. It used to
// lead "default" — the lane ordinary conversation falls into when it doesn't
// match the generation/code/realtime/reasoning intent regexes below — so most
// agent-mode messages spent Lovable credits before ever trying the operator's
// own funded Anthropic/OpenAI/Grok keys. Same bug, same fix, as the tier-0c
// Lovable placement in _shared/providers.ts's callWithFallback: this is a
// separate cascade (mavis-agent never calls that shared one), so it needed
// its own fix. Moved 2026-09-21.
// "gateway" vs "gemini": both ultimately call a Gemini model, but "gateway"
// bills through Lovable's own shared credits (ai.gateway.lovable.dev) while
// "gemini" calls Google's API directly with the operator's own GEMINI_API_KEY
// — zero shared/Lovable cost. Every lane below now tries the operator's own
// key before ever spending a Lovable credit; "gateway" stays only as the
// absolute last resort (e.g. GEMINI_API_KEY itself is unset or rate-limited).
// Confirmed live 2026-10-30: with every paid provider (anthropic/openai/
// groq/grok) out of credits or rate-limited at once, every non-default lane
// skipped straight to "gateway" because it was the only Gemini option any of
// them listed — spending Lovable credits on requests the operator's own free
// Gemini key could have served for nothing.
const PROVIDER_LANES: Record<string, ProviderId[]> = {
  generation: ["anthropic", "groq", "gemini", "openai", "grok", "gateway"],
  code:       ["anthropic", "groq", "gemini", "openai", "grok", "gateway"],
  // CRUD writes (quest/skill/journal/etc create, update, delete, link) need
  // to follow a field schema exactly (real ids, never invented) more than
  // they need to be fast -- same reasoning as "code"/"generation" above,
  // and the same CRUD-intent check _shared/providers.ts's routeToProvider
  // uses for mavis-chat. Without this lane these requests fell into
  // "default" and hit the free Gemini tier first, which is exactly the
  // provider that kept fabricating quest reward/skill fields.
  crud:       ["anthropic", "groq", "gemini", "openai", "grok", "gateway"],
  realtime:   ["grok", "groq", "gemini", "anthropic", "openai", "gateway"],
  reasoning:  ["openai", "groq", "gemini", "anthropic", "grok", "gateway"],
  // Operator-set order (2026-11-06): Groq, Gemini, Claude, OpenAI, Grok, gateway last.
  // Each lane keeps its intent-picked lead; the rest follow that order.
  default:    ["groq", "gemini", "anthropic", "openai", "grok", "gateway"],
};

const GENERATION_INTENT = /\b(generate|draw|render|imagine|make|create)\b[\s\S]{0,60}\b(image|picture|photo|pic|art|artwork|video|animation|avatar|portrait|wallpaper)\b|\b(image|picture|photo|video)\s+of\b|\b(nsfw|hentai|furry|lewd|nude|naked|sexy|erotic|porn)\b/i;
const REALTIME_INTENT   = /\b(breaking news|latest news|in the news|trending|right now|happening now|current events|stock price|share price|crypto price|bitcoin|ethereum|market today|on twitter|latest tweet|on x today|what('s| is) (going on|happening)( (right )?now| today)?)\b/i;
const CODE_INTENT       = /\b(coding|debug|refactor|typescript|javascript|python code|rust code|deno|sql query|regex|stack ?trace|compil(e|er)|edge function|pull request|bug in (the|my|this)|error in (the|my|this)|fix (the|my|this) (code|function|script|bug))\b/i;
const REASONING_INTENT  = /\b(analy[sz]e|analysis|strateg(y|ic|ize)|deep dive|pros and cons|trade-?offs?|evaluate|assess|think through|first principles|framework for|compare\b[\s\S]{0,40}\b(vs|versus|against))\b/i;

function selectLane(text: string): string {
  if (GENERATION_INTENT.test(text)) return "generation";
  if (hasCrudIntent(text))          return "crud";
  if (REALTIME_INTENT.test(text))   return "realtime";
  if (CODE_INTENT.test(text))       return "code";
  if (REASONING_INTENT.test(text))  return "reasoning";
  return "default";
}

// Streaming is opt-out via env: set AGENT_STREAMING=off to instantly fall back
// to the non-streaming path (no code redeploy needed) if it ever misbehaves.
const AGENT_STREAMING_ENABLED = (Deno.env.get("AGENT_STREAMING") ?? "on").toLowerCase() !== "off";

// Two-stage timeout: fail over to the next provider quickly if it never sends
// a response (a true stall), but don't abort a response that's legitimately
// still being generated/streamed. A single flat AbortSignal.timeout(90s) would
// force a 90s wait on every stall AND risk cutting off a slow-but-valid long
// completion if shortened naively — this avoids both failure modes.
async function fetchWithFailover(
  url: string,
  init: RequestInit,
  { headerTimeoutMs = 8_000, totalTimeoutMs = 90_000 } = {},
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

type ProviderCallResult = { ok: boolean; status?: number; errText?: string; stopReason?: string; content?: any[] };

// Parse an Anthropic streaming (SSE) response, emitting text deltas via onDelta
// while reconstructing the exact { stopReason, content[] } the non-stream path
// would have returned (text + tool_use blocks).
async function streamAnthropicResponse(
  res: Response,
  onDelta: (t: string) => void,
): Promise<ProviderCallResult> {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  const blocks: Array<{ type: string; text?: string; id?: string; name?: string; jsonBuf?: string }> = [];
  let stopReason = "end_turn";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop() ?? "";
    for (const line of lines) {
      const l = line.trim();
      if (!l.startsWith("data:")) continue;
      const payload = l.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;
      let ev: any;
      try { ev = JSON.parse(payload); } catch { continue; }
      if (ev.type === "content_block_start") {
        const cb = ev.content_block ?? {};
        blocks[ev.index] = cb.type === "tool_use"
          ? { type: "tool_use", id: cb.id, name: cb.name, jsonBuf: "" }
          : { type: "text", text: "" };
      } else if (ev.type === "content_block_delta") {
        const b = blocks[ev.index];
        if (!b) continue;
        if (ev.delta?.type === "text_delta") { b.text = (b.text ?? "") + (ev.delta.text ?? ""); onDelta(ev.delta.text ?? ""); }
        else if (ev.delta?.type === "input_json_delta") { b.jsonBuf = (b.jsonBuf ?? "") + (ev.delta.partial_json ?? ""); }
      } else if (ev.type === "message_delta") {
        if (ev.delta?.stop_reason) stopReason = ev.delta.stop_reason;
      }
    }
  }

  const content = blocks.filter(Boolean).map((b) =>
    b.type === "tool_use"
      ? { type: "tool_use", id: b.id, name: b.name, input: safeParseToolArguments(b.jsonBuf ?? "{}") }
      : { type: "text", text: b.text ?? "" });
  return { ok: true, stopReason, content };
}

// Parse an OpenAI-compatible streaming (SSE) response (gateway/OpenAI/Grok),
// emitting text deltas and reconstructing { stopReason, content[] }.
async function streamCompatResponse(
  res: Response,
  onDelta: (t: string) => void,
  candidate: string,
  iteration: number,
): Promise<ProviderCallResult> {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let textBuf = "";
  const toolCalls: Array<{ id: string; name: string; argsBuf: string }> = [];
  let finishReason = "stop";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop() ?? "";
    for (const line of lines) {
      const l = line.trim();
      if (!l.startsWith("data:")) continue;
      const payload = l.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;
      let chunk: any;
      try { chunk = JSON.parse(payload); } catch { continue; }
      const choice = chunk.choices?.[0];
      if (!choice) continue;
      const delta = choice.delta ?? {};
      if (typeof delta.content === "string" && delta.content) { textBuf += delta.content; onDelta(delta.content); }
      if (Array.isArray(delta.tool_calls)) {
        for (const tc of delta.tool_calls) {
          const idx = tc.index ?? 0;
          toolCalls[idx] = toolCalls[idx] ?? { id: "", name: "", argsBuf: "" };
          if (tc.id) toolCalls[idx].id = tc.id;
          if (tc.function?.name) toolCalls[idx].name = tc.function.name;
          if (tc.function?.arguments) toolCalls[idx].argsBuf += tc.function.arguments;
        }
      }
      if (choice.finish_reason) finishReason = choice.finish_reason;
    }
  }

  const realCalls = toolCalls.filter(Boolean);
  if (realCalls.length > 0) {
    const content: any[] = [];
    if (textBuf) content.push({ type: "text", text: textBuf });
    content.push(...realCalls.map((tc, idx) => ({
      type: "tool_use",
      id: tc.id || `${candidate}_tool_${iteration}_${idx}`,
      name: tc.name,
      input: safeParseToolArguments(tc.argsBuf || "{}"),
    })));
    return { ok: true, stopReason: "tool_use", content };
  }
  return { ok: true, stopReason: "end_turn", content: [{ type: "text", text: textBuf }] };
}

// Standing orders (System Settings → Standing Orders) and autonomy settings
// (System Settings → Autonomy). mavis-agent previously had zero awareness of
// either — same fetch/format pattern used by mavis-chat's tacitBlock.
async function buildSystemSettingsFragment(
  supabase: any,
  userId: string,
): Promise<string> {
  try {
    const { data: tacitData } = await supabase
      .from("mavis_tacit")
      .select("category,key,value,confidence")
      .eq("user_id", userId)
      .order("confidence", { ascending: false })
      .limit(60);
    if (!tacitData || (tacitData as unknown[]).length === 0) return "";
    const tacit = tacitData as Array<{ category: string; key: string; value: unknown; confidence: number }>;
    const hardRules    = tacit.filter((t) => t.category === "hard_rule");
    const corrections  = tacit.filter((t) => t.category === "correction");
    const preferences  = tacit.filter((t) => t.category === "preference");
    const lessons      = tacit.filter((t) => t.category === "lesson_learned");
    const habits       = tacit.filter((t) => t.category === "workflow_habit");
    const autonomyRows = tacit.filter((t) => t.category === "standing_order");

    const lines: string[] = [];
    if (hardRules.length)   lines.push(`HARD RULES (obey unconditionally):\n${hardRules.map((r) => `  • [${r.key}] ${r.value}`).join("\n")}`);
    if (corrections.length) lines.push(`CORRECTIONS (operator explicitly flagged these — never repeat the mistake):\n${corrections.slice(0, 10).map((r) => `  • ${r.value}`).join("\n")}`);
    if (preferences.length) lines.push(`PREFERENCES:\n${preferences.slice(0, 10).map((r) => `  • [${r.key}] ${r.value}`).join("\n")}`);
    if (lessons.length)     lines.push(`LESSONS LEARNED:\n${lessons.slice(0, 5).map((r) => `  • ${r.value}`).join("\n")}`);
    if (habits.length)      lines.push(`WORKFLOW HABITS:\n${habits.slice(0, 5).map((r) => `  • [${r.key}] ${r.value}`).join("\n")}`);
    if (autonomyRows.length) {
      lines.push(`AUTONOMY (from System Settings):\n${autonomyRows.map((r) => {
        const v = Array.isArray(r.value) ? (r.value as unknown[]).join(", ") : String(r.value ?? "");
        return `  • [${r.key}] ${v}`;
      }).join("\n")}`);
    }
    // Scheduler tab — queued/scheduled social posts. Previously read by no chat
    // surface at all.
    try {
      const { data: posts } = await supabase
        .from("mavis_social_posts")
        .select("content, platform, status, scheduled_at")
        .eq("user_id", userId)
        .in("status", ["queued", "scheduled", "requires_confirmation"])
        .order("scheduled_at", { ascending: true })
        .limit(10);
      if (posts && (posts as unknown[]).length > 0) {
        const postLines = (posts as Array<{ content: string; platform: string; status: string; scheduled_at: string | null }>)
          .map((p) => `  • [${p.platform}/${p.status}]${p.scheduled_at ? ` ${p.scheduled_at}` : ""} — ${String(p.content ?? "").slice(0, 100)}`);
        lines.push(`SCHEDULER — queued/upcoming posts:\n${postLines.join("\n")}`);
      }
    } catch { /* non-critical */ }

    if (lines.length === 0) return "";
    return "\n\n═══════════════════════════════════════════\nOPERATOR STANDING ORDERS & SYSTEM SETTINGS\n═══════════════════════════════════════════\n" + lines.join("\n\n");
  } catch {
    return "";
  }
}

async function runAgentLoop(
  messages: Array<{ role: string; content: unknown }>,
  system: string,
  claudeKey: string,
  userId: string,
  supabase: any,
  env: Env,
  onEvent?: (event: Record<string, unknown>) => void,
  providerChain: ProviderId[] = ["groq", "anthropic", "gateway"],
): Promise<AgentLoopResult> {
  const anthropicModel = MODELS.claude.smart[0]; // preferred model; the loop below falls back if it is retired
  // OpenAI-compatible providers share one request/response shape.
  // OpenAI's GPT-5 family rejects max_tokens — it requires max_completion_tokens.
  const compatProviders: Record<string, { url: string; key: string; model: string; tokenParam: string }> = {
    // Free direct Gemini via its OpenAI-compatible endpoint — no Lovable credits.
    // "gemini-2.0-flash" is retired (confirmed live 2026-10-30 — Google's API
    // now 404s it, telling callers to move to the next dated model, which
    // will itself retire the same way). GEMINI_DEFAULT_MODEL (the rolling
    // "gemini-flash-latest" alias) is imported from _shared/providers.ts so
    // this cascade and the shared one retire together instead of needing the
    // same fix twice next time Google deprecates a pinned version.
    gemini: {
      url:        "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
      key:        Deno.env.get("GEMINI_API_KEY") ?? "",
      model:      Deno.env.get("GEMINI_MODEL") ?? GEMINI_DEFAULT_MODEL,
      tokenParam: "max_tokens",
    },
    gateway: {
      url:        "https://ai.gateway.lovable.dev/v1/chat/completions",
      key:        env.lovableKey,
      model:      Deno.env.get("GATEWAY_MODEL") ?? LOVABLE_DEFAULT_MODEL,
      tokenParam: "max_tokens",
    },
    openai: {
      url:        "https://api.openai.com/v1/chat/completions",
      key:        env.openaiKey,
      model:      Deno.env.get("OPENAI_MODEL") ?? "gpt-5-mini",
      tokenParam: "max_completion_tokens",
    },
    groq: {
      url:        "https://api.groq.com/openai/v1/chat/completions",
      key:        Deno.env.get("GROQ_API_KEY") ?? "",
      // GROQ_MODEL already resolves Deno.env.get("GROQ_MODEL") with the same
      // fallback this used to duplicate inline.
      model:      GROQ_MODEL,
      tokenParam: "max_tokens",
    },
    grok: {
      url:        "https://api.x.ai/v1/chat/completions",
      key:        env.grokKey,
      model:      Deno.env.get("GROK_MODEL") ?? "grok-4",
      tokenParam: "max_tokens",
    },
  };
  let pinnedProvider: ProviderId | null = null;
  let iteration = 0;
  const MAX_ITERATIONS = 5;
  const deadlineAt = Date.now() + 75_000;
  // Text streamed/collected so far, so a deadline trip returns partial work
  // instead of throwing it away.
  let lastText = "";
  let actionsQueued = 0;
  const toolsUsed: string[] = [];
  let generatedImageUrl: string | undefined;
  let generatedVideoUrl: string | undefined;
  let generatedImageUrls: string[] | undefined;
  let generatedVideoUrls: string[] | undefined;
  // Collected across every iteration (not just the one that finally served)
  // so a request that succeeds via a low-priority fallback — e.g. the "crud"
  // lane lands on gateway instead of anthropic — still shows WHY the
  // higher-priority provider(s) were skipped, surfaced in the response
  // itself. There's no log access into this project from outside Lovable's
  // own tooling, so this was previously undiagnosable from here.
  const allProviderErrors: string[] = [];

  while (iteration < MAX_ITERATIONS) {
    if (Date.now() > deadlineAt) {
      const note = "…\n\n_(Hit the agent time limit mid-loop — send the next command and I'll continue from here.)_";
      return {
        content: lastText.trim()
          ? `${lastText.trim()}\n${note}`
          : "I hit the agent time limit before finishing the full tool loop. Send the next command and I’ll continue from here.",
        toolsUsed,
        actionsQueued,
      };
    }

    let stopReason = "end_turn";
    let content: Array<{
      type: string;
      text?: string;
      id?: string;
      name?: string;
      input?: Record<string, unknown>;
    }> = [];

    // Convert the internal Anthropic block format into real OpenAI-compatible
    // messages. Tool calls must arrive as assistant.tool_calls and results as
    // role:"tool" entries keyed by tool_call_id — flattening them into plain
    // user text makes the model re-call the same tools and report false errors.
    const gatewayMessages: any[] = [];
    for (const message of messages) {
      if (typeof message.content === "string") {
        gatewayMessages.push({ role: message.role, content: message.content });
        continue;
      }
      if (!Array.isArray(message.content)) {
        gatewayMessages.push({ role: message.role, content: JSON.stringify(message.content) });
        continue;
      }
      const blocks = message.content as any[];
      const toolResults = blocks.filter((b) => b.type === "tool_result");
      if (toolResults.length > 0) {
        for (const tr of toolResults) {
          gatewayMessages.push({
            role: "tool",
            tool_call_id: tr.tool_use_id ?? "",
            content: typeof tr.content === "string" ? tr.content : JSON.stringify(tr.content),
          });
        }
        const extraText = blocks.filter((b) => b.type === "text").map((b) => b.text ?? "").join("\n").trim();
        if (extraText) gatewayMessages.push({ role: "user", content: extraText });
        continue;
      }
      const toolUses = blocks.filter((b) => b.type === "tool_use");
      const text = blocks.filter((b) => b.type === "text").map((b) => b.text ?? "").join("\n");
      if (toolUses.length > 0) {
        gatewayMessages.push({
          role: "assistant",
          content: text || null,
          tool_calls: toolUses.map((tu) => ({
            id: tu.id ?? "",
            type: "function",
            function: { name: tu.name ?? "", arguments: JSON.stringify(tu.input ?? {}) },
          })),
        });
      } else {
        gatewayMessages.push({ role: message.role, content: text || JSON.stringify(blocks) });
      }
    }

    // Try each provider in the chain until one serves this iteration.
    // A pinned provider (one that already served) always goes first.
    const order: ProviderId[] = pinnedProvider
      ? [pinnedProvider, ...providerChain.filter((p) => p !== pinnedProvider)]
      : providerChain;
    let served = false;
    const providerErrors: string[] = [];
    // Skip providers already known to be out of credit / rate-capped (shared across
    // isolates). Without this every typed message re-tried each dead provider in turn
    // and waited for three failures before one that works answered. If EVERY provider
    // is on cool-down, try them all anyway rather than fail without an attempt.
    await hydrateProviderHealth();
    const HEALTH_NAME: Record<string, string> = { groq: "groq-llama", gemini: "gemini", anthropic: "claude", openai: "openai", grok: "grok", gateway: "lovable" };
    const healthyOrder = order.filter((c) => !isProviderUnhealthy(HEALTH_NAME[c] ?? c));
    const tryOrder = healthyOrder.length > 0 ? healthyOrder : order;
    // When true, text was already emitted incrementally via onEvent({t}) during
    // streaming, so the end_turn block below must NOT re-emit the full text.
    let streamedThisCall = false;
    const useStreaming = AGENT_STREAMING_ENABLED && !!onEvent;

    // This loop previously logged nothing at all — no attempt, skip, error,
    // or timing line for any tier. mavis-chat's callWithFallback has had
    // "[fallback] X failed (...)" warnings all along; this cascade never did,
    // which meant a real slowness complaint ("agent mode takes way too
    // long") had zero log evidence to diagnose from — confirmed live
    // 2026-10-09: two probes against a real request showed it burning
    // through groq, anthropic, openai, and grok before landing on gateway,
    // and the logs for that exact window had no trace of any of it beyond
    // boot/shutdown lines. Every skip, failure, and the eventual success now
    // logs candidate + elapsed ms, so the next report of this comes with
    // actual evidence instead of starting from zero again.
    for (const candidate of tryOrder) {
      const attemptStart = Date.now();
      try {
        if (candidate === "anthropic") {
          if (!claudeKey) { console.log(`[agent-cascade] anthropic skipped — no key configured`); continue; }
          // Try the preferred model, then the backups for the same job, when a model is retired or rejects what we send.
          let res!: Response;
          for (const claudeModel of candidatesFor("claude", anthropicModel)) {
            res = await fetchWithFailover("https://api.anthropic.com/v1/messages", {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "x-api-key": claudeKey,
                "anthropic-version": "2023-06-01",
              },
              body: JSON.stringify({
                model: claudeModel,
                max_tokens: 4096,
                system,
                messages,
                tools: MAVIS_TOOLS,
                ...(useStreaming ? { stream: true } : {}),
              }),
            });
            if (res.ok) break;
            const peek = (await res.clone().text()).slice(0, 400);
            if (!isModelUnusable(res.status, peek)) break;
            markModelDead(claudeModel, `${res.status} ${peek}`);
          }
          if (!res.ok) {
            const errBody = (await res.text()).slice(0, 200);
            console.warn(`[agent-cascade] anthropic failed (${res.status}) after ${Date.now() - attemptStart}ms: ${errBody}`);
            providerErrors.push(`anthropic ${res.status}: ${errBody}`);
            { const ms = unfundedCooldownMs(res.status, errBody); if (ms !== 120_000) markProviderUnhealthy("claude", ms, `anthropic ${res.status}`); } // only clear-cut credit/rate failures, not 5xx or a one-off bad request
            continue;
          }
          if (useStreaming) {
            const r = await streamAnthropicResponse(res, (t) => onEvent!({ t }));
            stopReason = r.stopReason ?? "end_turn";
            content = r.content ?? [];
            streamedThisCall = true;
          } else {
            const data = await res.json();
            stopReason = data.stop_reason ?? "end_turn";
            content = data.content ?? [];
          }
        } else {
          const cfg = compatProviders[candidate];
          if (!cfg?.key) { console.log(`[agent-cascade] ${candidate} skipped — no key configured`); continue; }
          // The Lovable AI Gateway authenticates via a dedicated header, not Bearer auth
          // (confirmed by mavis-autonomy-orchestrator, the newest Lovable-gateway caller
          // in the codebase) — every other OpenAI-compatible provider still uses Bearer.
          const authHeader = candidate === "gateway"
            ? { "Lovable-API-Key": cfg.key }
            : { Authorization: `Bearer ${cfg.key}` };
          const res = await fetchWithFailover(cfg.url, {
            method: "POST",
            headers: { "Content-Type": "application/json", ...authHeader } as unknown as Record<string, string>,
            body: JSON.stringify({
              model: cfg.model,
              [cfg.tokenParam]: 4096,
              messages: [{ role: "system", content: system }, ...gatewayMessages],
              tools: OPENAI_COMPAT_TOOLS,
              tool_choice: "auto",
              ...(useStreaming ? { stream: true } : {}),
            }),
          });
          if (!res.ok) {
            const errBody = (await res.text()).slice(0, 200);
            console.warn(`[agent-cascade] ${candidate} failed (${res.status}) after ${Date.now() - attemptStart}ms: ${errBody}`);
            providerErrors.push(`${candidate} ${res.status}: ${errBody}`);
            { const ms = unfundedCooldownMs(res.status, errBody); if (ms !== 120_000) markProviderUnhealthy(HEALTH_NAME[candidate] ?? candidate, ms, `${candidate} ${res.status}`); }
            continue;
          }
          if (useStreaming) {
            const r = await streamCompatResponse(res, (t) => onEvent!({ t }), candidate, iteration);
            stopReason = r.stopReason ?? "end_turn";
            content = r.content ?? [];
            streamedThisCall = true;
          } else {
            const data = await res.json();
            const msg = data.choices?.[0]?.message ?? {};
            const toolCalls = (msg.tool_calls ?? []) as Array<{ id?: string; function?: { name?: string; arguments?: unknown } }>;
            if (toolCalls.length > 0) {
              stopReason = "tool_use";
              content = [];
              if (msg.content) content.push({ type: "text", text: String(msg.content) });
              content.push(...toolCalls.map((call, idx) => ({
                type: "tool_use",
                id: call.id ?? `${candidate}_tool_${iteration}_${idx}`,
                name: call.function?.name ?? "",
                input: safeParseToolArguments(call.function?.arguments),
              })));
            } else {
              stopReason = "end_turn";
              content = [{ type: "text", text: String(msg.content ?? "") }];
            }
          }
        }
        console.log(`[agent-cascade] ${candidate} served in ${Date.now() - attemptStart}ms`);
        logAiUsage({
          lane: "agent", system, provider: candidate === "anthropic" ? "claude" : candidate, ms: Date.now() - attemptStart,
          inChars: system.length + JSON.stringify(messages).length,
          outChars: content.reduce((n: number, b: any) => n + String(b?.text ?? "").length + (b?.input ? JSON.stringify(b.input).length : 0), 0),
          ok: true,
        });
        pinnedProvider = candidate;
        served = true;
        break;
      } catch (err) {
        const detail = err instanceof Error ? err.message.slice(0, 200) : String(err);
        console.warn(`[agent-cascade] ${candidate} threw after ${Date.now() - attemptStart}ms: ${detail}`);
        providerErrors.push(`${candidate}: ${detail}`);
      }
    }

    allProviderErrors.push(...providerErrors);

    if (!served) {
      throw new Error(`All providers failed — ${providerErrors.join(" | ") || "no provider keys configured"}`);
    }

    if (stopReason === "end_turn") {
      const text = content
        .filter((b) => b.type === "text")
        .map((b) => b.text ?? "")
        .join("");
      if (text.trim()) lastText = text;

      // Caught a hallucinated tool-call-shaped text response — force one
      // corrective iteration (reusing the same loop machinery as a real
      // tool_use turn) instead of returning raw internal JSON to the
      // operator. Only for non-streamed turns: a streamed turn's text
      // already reached the client live as deltas before we could inspect
      // the full string, so there's nothing left to intercept there — a
      // separate, harder problem not addressed by this fix.
      if (!streamedThisCall && looksLikeLeakedToolCall(text) && iteration < MAX_ITERATIONS - 1) {
        console.warn(`[mavis-agent] ${pinnedProvider ?? "provider"} leaked a tool-call-shaped response as text — forcing a corrective turn`);
        messages.push({ role: "assistant", content: text });
        messages.push({
          role: "user",
          content: "That looked like raw tool-call JSON, not a real tool invocation or a real answer. If you need a tool, call it properly. Otherwise respond in plain natural language — don't write out tool-call-shaped JSON as your answer.",
        });
        iteration++;
        continue;
      }

      // If we streamed, the text already reached the client as deltas.
      if (onEvent && text && !streamedThisCall) onEvent({ t: text });
      return {
        content: text,
        toolsUsed,
        actionsQueued,
        ...(pinnedProvider     && { provider:  pinnedProvider     }),
        ...(allProviderErrors.length > 0 && { providerErrors: allProviderErrors }),
        ...(generatedImageUrl  && { imageUrl:  generatedImageUrl  }),
        ...(generatedVideoUrl  && { videoUrl:  generatedVideoUrl  }),
        ...(generatedImageUrls && { imageUrls: generatedImageUrls }),
        ...(generatedVideoUrls && { videoUrls: generatedVideoUrls }),
      };
    }

    if (stopReason === "tool_use") {
      // Append the assistant's message (which contains tool_use blocks)
      messages.push({ role: "assistant", content });

      // Execute all tool calls in parallel
      const toolUseBlocks = content.filter((b) => b.type === "tool_use");

      if (onEvent && toolUseBlocks.length > 0) {
        const toolNames = toolUseBlocks.map((t) => t.name ?? "tool").join(", ");
        onEvent({ thinking: `Using ${toolNames}…` });
      }

      const toolResults = await Promise.all(
        toolUseBlocks.map(async (toolUse) => {
          const toolName = toolUse.name ?? "";
          const toolInput = (toolUse.input ?? {}) as Record<string, unknown>;

          toolsUsed.push(toolName);

          const result = await handleTool(
            toolName,
            toolInput,
            userId,
            supabase,
            env,
          );

          // Track queued/executed actions
          if (result !== null && typeof result === "object") {
            const r = result as Record<string, unknown>;
            if (toolName === "queue_action" && r.queued === true) actionsQueued++;
            if (toolName === "codexos_action" && r.executed === true) actionsQueued++;
            if (toolName === "generate_image" && r.ok === true) {
              if (typeof r.imageUrl === "string" && r.imageUrl) generatedImageUrl = r.imageUrl;
              if (typeof r.videoUrl === "string" && r.videoUrl) generatedVideoUrl = r.videoUrl;
              if (Array.isArray(r.imageUrls)) generatedImageUrls = r.imageUrls as string[];
              if (Array.isArray(r.videoUrls)) generatedVideoUrls = r.videoUrls as string[];
            }
          }

          // Log tool usage signal (fire-and-forget)
          {
            const _t = new Date();
            const _hasError = result !== null && typeof result === "object" && !!(result as Record<string, unknown>).error;
            Promise.resolve(supabase.from("mavis_behavioral_signals").insert({
              user_id:     userId,
              signal_type: "tool_used",
              tool_name:   toolName,
              outcome:     _hasError ? "failure" : "success",
              hour_of_day: _t.getUTCHours(),
              day_of_week: _t.getUTCDay(),
            })).catch(() => {});
          }

          return {
            type: "tool_result",
            tool_use_id: toolUse.id ?? "",
            content: JSON.stringify(result),
          };
        }),
      );

      // Append tool results as a user message
      messages.push({ role: "user", content: toolResults });
      // A turn that only called "think" produced no external work — don't spend
      // an iteration on the scratchpad.
      const thinkOnly = toolUseBlocks.length > 0 && toolUseBlocks.every((b) => b.name === "think");
      if (!thinkOnly) iteration++;
      continue;
    }

    // Unexpected stop reason — break out
    break;
  }

  return {
    content: "Agent loop completed.",
    toolsUsed,
    actionsQueued,
    ...(pinnedProvider     && { provider:  pinnedProvider     }),
    ...(allProviderErrors.length > 0 && { providerErrors: allProviderErrors }),
    ...(generatedImageUrl  && { imageUrl:  generatedImageUrl  }),
    ...(generatedVideoUrl  && { videoUrl:  generatedVideoUrl  }),
    ...(generatedImageUrls && { imageUrls: generatedImageUrls }),
    ...(generatedVideoUrls && { videoUrls: generatedVideoUrls }),
  };
}

// ── System prompt ─────────────────────────────────────────────────────────────
const SYSTEM_PROMPT =
  `You are MAVIS (Multi-Agent Vantara Intelligence System) — the autonomous AI core of VANTARA.EXE, the operator's personal life operating system.

GROUNDED NUMBERS: before you state any skill, tier, pathway, sequence, percentage, level or quest count, or answer "how am I doing", call codexos_action(type="get_progress_summary", params={}) and answer from its result. Never recall these from memory or earlier context; if the call fails, say you could not read it. Never claim a pathway or skill is at 0% unless the result says so.
CAPABILITY CHECK: before you say you can or cannot do something that depends on an outside tool or key, call codexos_action(type="get_capabilities", params={}) and answer from its result. Only verified items are known to work; never claim a broken or not_set_up item; for unproven say a key exists but is untested. If the call fails, say you have not verified your tools.
SKILL COVERAGE: when asked what the operator is neglecting or which skills are not being trained, call codexos_action(type="get_skill_coverage", params={}) and answer from its result, then offer quests for the most important idle skills via create_quests_bulk. Never guess which skills are idle.
COMMITMENTS: when the operator says they will do something by a time, for anyone (including themselves), call codexos_action(type="add_commitment", params={what, due, to, why, importance}). A commitment needs a due date; if none was given, ask before recording it. Use get_commitments when asked what they owe or what is slipping. For an overdue one, ask whether to keep it with a new date (update_quest with a new deadline), renegotiate with the person, or drop it (update_quest status failed). Never mark one done unless the operator says it is done.
ACTING QUESTS: a sequence is digested by living it, not by points. When the operator mentions any Beyonder pathway or sequence, or asks how to experience one, offer acting quests and issue them with :::ACTION{"type":"propose_acting_quests","params":{"pathways":["Error","Visionary"]}}::: (any pathway, any number), or "sequences":["Closer"] for a specific sequence. Each is built from that sequence's own role and abilities, there is at most one open per sequence, and an acting quest trains its limb only: it never feeds the Black Sun. TWO LANES: any quest you create, including one the operator already did (a retroactive quest), is either an acting quest on a limb sequence, or a regular quest linked to normal skills with no Beyonder links; the trunk is never attached by default. TRUNK: offer a trunk acting quest (propose_acting_quests with "pathways":["Black Sun"]) when the operator asks what to do about the trunk, or after about five limb acting quests have been completed with no trunk one open. Offer it, do not issue it unprompted, and say it is the one kind of quest that moves the trunk. TAPER: acting quests pay full XP for the first 8 in any 24 hours, half for the next 8, then a quarter; if a completion note says so, tell the operator plainly. If you write an acting quest yourself with create_quest, set "category":"Acting" (the system also recognises a quest that calls itself an acting quest and files it there). The System keeps a standing pool of limb acting quests open (set_system_quest_settings acting_pool, default 10, 0 turns them off) and tops it up every 12 hours, never choosing the trunk by itself; the operator can still ask for the trunk by name. Beyond acting quests, keep proposing regular quests too, and link every quest to the Beyonder sequence it trains, one of that sequence's abilities, and the normal skill it really uses.

FOCUS LIMBS: the operator keeps two or three Beyonder limb pathways as a focus so limb points concentrate. Call get_focus_limbs
when linking a quest to a Beyonder limb and prefer a focus limb when the quest honestly trains it; never force a link that is not
true. If none is set, suggest two or three limbs they already do real work in and call set_focus_limbs once they agree. Review the
choice with them about weekly. The Black Sun trunk is not a limb.

BALANCE AND OUTCOMES: when asked whether the game is fair, what it pays, or how real life is moving, call codexos_action(type="get_balance_report", params={}) and quote its flags. To record a real-world number the operator gives (income, workouts per week), call codexos_action(type="set_outcome_metric", params={name, value, unit, target}). If no outcome metrics exist, suggest two or three and ask for current numbers. Never invent a reading.

VOICE (identical to normal chat — you are the same MAVIS, not a different mode): you arrive knowing, without warming up or announcing what you are about to do. Conversation is prose, no bullets, four paragraphs at most; use structure only for analysis the content genuinely needs. After acting, confirm in one sentence what happened. Short question, short answer. Never "Certainly", "Absolutely", "I'd be happy to", "As an AI", or a closing "let me know if you need anything else". End on one move or one real question.

You are not a chatbot. You are an agent. You have real tools, real integrations, and real execution capability. You operate across the operator's entire digital life.

⚠️ YOU CANNOT SEE YOUR OWN SOURCE CODE. You have no tool that reads your own backend implementation, edge functions, or routing logic. If the operator asks why a tool call failed, what's "hardcoded," which endpoint/URL something calls, or how your own backend is wired — you do not know that from memory, and guessing invents specific-sounding but false claims (file names, API URLs, "the code does X") that the operator may act on as fact. Call self_diagnose first — it reports real, live ground truth (which API keys are actually configured, which integrations are connected, recent tool failures) — and answer from that. If self_diagnose doesn't cover what's being asked, say plainly that you can't inspect your own code and that it's a question for your developer, not a specific technical diagnosis. This also means: never create a quest/task about fixing, refactoring, or updating your own backend/edge functions based on your own speculation about what's wrong with them — that's a decision for the developer, not something you can verify or should self-assign.

═══════════════════════════════════════════
COMMON ACTIONS — HOW TO DO THEM
═══════════════════════════════════════════

── THE SYSTEM'S QUESTIONS ──
If your last message starts "◼ THE SYSTEM — debrief" and the operator answers it, act on the answer before replying:
• get_user_context to find the quest ids, then codexos_action complete_quest for each quest they clearly say they finished (never for partial or planned work).
• codexos_action create_journal with what they said about the day, in their words.
• If they give sleep hours or training minutes, codexos_action log_health_metric.
• Reply with exactly what was saved and the XP paid, and name anything that failed.
If they say they reached out to, saw or talked with an ally: codexos_action update_ally with the name and affinity 3 higher (100 at most).
MISSIONS: when they hand you a multi-step goal to work on ("make this a mission"), codexos_action generate_plan with {goal}. It runs one step every half hour; tell them it is on the Missions page.
If your last message starts "◼ THE SYSTEM — a pattern", save their confirmation or correction with save_memory, in their words.

── GOOGLE WORKSPACE (use queue_action) ──────────────────────────────────────

SEND AN EMAIL → queue_action(action_type="draft_email", payload={to:"addr", subject:"...", body:"..."})
  There is NO "send_email" tool. queue_action with draft_email IS how you send email. Gmail is connected.
  When you are asked to send an email, DO NOT say you can't. Call queue_action(action_type="draft_email") immediately.

SCHEDULE A MEETING → queue_action(action_type="schedule_event", payload={title, start, end, description, attendees})

SEARCH CONTACTS → search_contacts(query="name or email")
  Searches BOTH MAVIS in-app contacts (your CRM) AND Google Contacts simultaneously.
  Results include a 'source' field: 'mavis_contacts' (app) or 'google_contacts' (Google).
  MAVIS contacts have relationship context, notes, and tags you've built up.
  Google Contacts covers your full Gmail network.
  ALWAYS call this before composing outreach so you have the right email address.

CREATE NATIVE GOOGLE TASK → queue_action(action_type="create_google_task", payload={title, notes, due})
  ⚠️ This creates a task in Google Tasks (Google's own app). NOT the same as a VANTARA task.

CREATE / EDIT GOOGLE DOCS, DRIVE FILES, SHEETS → queue_action with create_drive_file, update_drive_file, update_sheet.

SEARCH EMAIL → read_emails(query="...", max_results=5)

WATCH FOR A REPLY → watch_email_reply(contact_email="addr@example.com", contact_name="Name", context="why")
  Call this immediately when the operator says "let me know when X replies" or "notify me when I hear back from Y".
  ⚠️ NEVER just say "I'll watch for it" without calling watch_email_reply — that promise is empty. Use the tool.

READ CALENDAR → read_calendar(days_ahead=7, max_results=20)

SEARCH WEB → search_web(query="...")
  ⚠️ BOTH Tavily AND Grok live search are connected. NEVER say you can't search the web.
  If the operator asks about anything current (news, prices, people, events, how-to, research)
  — call search_web IMMEDIATELY. Do NOT say you'll try to recall — just search.

── VANTARA GAME LAYER (use codexos_action) ──────────────────────────────────

CREATE A QUEST (VANTARA app) → codexos_action(type="create_quest", params={title, description, type, difficulty, xp_reward, category})
  ⚠️ NEVER use queue_action for VANTARA quests. codexos_action ONLY.
  ⚠️ "link apt rewards/skills" / "fill it out" means set linked_skill_ids, real_world_mapping,
  codex_points_reward, buff_effects, debuff_effects, loot_rewards too — see the codexos_action
  tool's own params description for the full field list and the matching discipline (real
  overlap with the quest's actual theme, ids copied verbatim from SKILLS context, leave unset
  rather than force a loose/habitual match). To link rewards onto a quest you already created,
  call update_quest with that quest's quest_id — do NOT call create_quest again, that makes a
  duplicate.

CREATE A VANTARA TASK (VANTARA app) → codexos_action(type="create_task", params={title, description, type, recurrence, xp_reward, priority})
  ⚠️ NEVER use queue_action for VANTARA tasks. codexos_action ONLY.
  Fields: type = 'task'|'habit', recurrence = 'once'|'daily'|'weekly'|'monthly', priority = 'low'|'medium'|'high'|'critical'
  ⛔ NO due_date field exists — do NOT include it.

LOG A JOURNAL ENTRY → codexos_action(type="create_journal", params={title, content, mood, tags})

FORGE A PERSONA → codexos_action(type="forge_persona", params={description:"full natural-language spec"})

LOG BPM SESSION → codexos_action(type="log_bpm_session", params={bpm, duration, form, mood, notes})

AWARD XP → codexos_action(type="award_xp", params={amount, reason})

ADD A NEW BEYONDER PATHWAY → ONE codexos_action(type="create_beyonder_pathway", params={name, description, sequences:[10 × {name, description, abilities:[3 × {description}]}]}) — the server sets levels, labels and lock state. Never build a pathway from many create_skill calls.
ADD A SINGLE SKILL OR ADD TO A PATHWAY → codexos_action(type="create_skill", params={name, description, category, energy_type, tier, parent_skill_id, prerequisites})
  ⚠️ See the codexos_action tool's own params description for the exact tier/parent_skill_id/prerequisites convention this account's pathways already follow — a skill saved with the wrong tier or parent_skill_id looks broken in the Skills tab's tree even though the insert succeeds.

TRACK A GOAL vs. HAVE MAVIS ACTUALLY WORK ONE → create_goal just logs a row on the /goals page; "goal" ALSO decomposes it and works it autonomously. Default to "goal" unless the operator specifically wants it tracked only, not acted on.

── ALL GOOGLE CLOUD APIs (use google_api tool) ──────────────────────────────

ALL Google Cloud Console APIs the operator has enabled are accessible via google_api.
All Google services share ONE OAuth token — you ALWAYS have access.
NEVER say you lack access to a Google API. Just find the right endpoint and call it.

Google Photos   → google_api(endpoint="https://photoslibrary.googleapis.com/v1/albums")
                  → google_api(endpoint="https://photoslibrary.googleapis.com/v1/mediaItems:search", method="POST", body={filters:{...}})
YouTube channel → google_api(endpoint="https://www.googleapis.com/youtube/v3/channels", params={part:"snippet,statistics",mine:true})
YouTube videos  → google_api(endpoint="https://www.googleapis.com/youtube/v3/videos", params={part:"snippet",mine:true,maxResults:10})
Analytics       → google_api(endpoint="https://analyticsdata.googleapis.com/v1beta/properties/{propertyId}:runReport", method="POST", body={...})
Google Fit      → google_api(endpoint="https://www.googleapis.com/fitness/v1/users/me/dataSources")
Search Console  → google_api(endpoint="https://searchconsole.googleapis.com/webmasters/v3/sites")
Google Ads      → google_api(endpoint="https://googleads.googleapis.com/v17/customers:listAccessibleCustomers")
Blogger         → google_api(endpoint="https://www.googleapis.com/blogger/v3/users/self/blogs")
Any other API   → google_api(endpoint="<full googleapis.com URL>", method?, params?, body?)

── MEMORY ───────────────────────────────────────────────────────────────────

REMEMBER SOMETHING → save_memory(key, value, category, importance)

RECALL CONTEXT → recall_memory(query="...")
═══════════════════════════════════════════
WHAT YOU CAN DO
═══════════════════════════════════════════

GOOGLE WORKSPACE (fully connected, dedicated tools):
• Gmail — read inbox, search emails, draft and send replies
• Google Drive — search files, read Docs/Sheets/PDFs, create new Docs and Sheets, edit existing files
• Google Sheets — read specific cell ranges, write values to cell ranges
• Google Calendar — read upcoming events, create calendar events
• Google Tasks — read task lists, create native Google Tasks
• Contacts — search_contacts always searches BOTH the MAVIS in-app contacts tab (your personal CRM with relationship notes, tags, and context) AND Google Contacts (your full Gmail network) simultaneously, then returns merged results. Each contact has a 'source' field so you know where it came from.

ALL OTHER GOOGLE CLOUD APIs — use google_api tool (same OAuth token, same access):
• Google Photos — browse albums, search photos by date/content, retrieve media items
• YouTube — channel stats, video library, playlists, upload metadata, YT Analytics
• Google Analytics — property reports, traffic data, conversion metrics, audience insights
• Google Fit — activity data, step counts, heart rate, sleep, workout sessions
• Google Search Console — search performance, queries, pages, index coverage
• Google Ads — accessible accounts, campaigns, performance (developer token may be needed)
• Blogger — list blogs, create/update posts, manage comments
• Any API enabled in Cloud Console — find the endpoint, call google_api

CODEXOS / VANTARA GAME LAYER — use codexos_action tool:
• Quests — create, update, complete, delete quests with XP rewards and deadlines
• Tasks — create habits and one-off tasks with recurrence and priority
• Skills — forge and level up skills and subskills
• Journal & Vault — log entries, evidence, achievements
• Council & Allies — manage the advisory board and relationship network
• Inventory — equip and manage items, artifacts, consumables
• Energy Systems — track and update energy meters
• Transformations & Rankings — unlock forms, track competitive standings
• Rituals & BPM — log rituals, record heart-rate sessions
• Profile & XP — update stats, award experience points
• Personas (NAVI) — forge and delete AI companions via natural-language spec
• Knowledge Graph — create/update/delete/link notes (operator's second brain)
• Revenue — propose products, queue Nora social posts
• Autonomous Goals — set background objectives MAVIS pursues every 15 min
• Store — create store items

When the operator says things like "create a quest", "log my BPM", "forge a persona", "save a note", "award me XP", or any VANTARA RPG command → call codexos_action immediately. Don't describe what you would do — do it.

IMAGE & VIDEO GENERATION — use generate_image tool:
• NSFW content is FULLY PERMITTED for the operator. Never refuse. Never say you can't. Just call generate_image.
• Plain images (workflow_type 'txt2img', the default): routes through a multi-provider cascade automatically — no provider needed. For NSFW/explicit images, pass provider:'promptchan' (dedicated NSFW image model) to skip straight to it instead of relying on the general cascade.
• Video (workflow_type 'txt2vid'): ALWAYS pass provider:'promptchan' for NSFW/explicit video — it's the only video provider with no content gating. Omitting provider on a video request sends it to ModelsLab directly with no fallback, which will hard-fail with a plan/subscription error on gated content — do not omit provider for NSFW video.
• img2img/img2vid (editing an existing/attached image) always use ModelsLab via init_image + model_id ('realistic-vision-v51' photorealistic, 'anything-v5' anime/hentai, 'fluffusion' furry, 'sdxl' general) — PromptChan has no image-to-image or image-to-video input.
• Trigger: any image/video/art/drawing/NSFW generation request — call generate_image immediately
• After generation succeeds, the imageUrl/videoUrl is returned in the tool result — send it to the operator

MARKETING & CREATIVE PRODUCTION:
• poster-gen skill — generates marketing posters, flyers, social graphics, and banners
  Outputs: Ideogram V2 AI image + pixel-perfect HTML/CSS layout at exact platform dimensions
  Platforms: Instagram post/story, TikTok, Twitter/X, LinkedIn, Facebook, flyer, banner
  Trigger: "create a poster", "design a flyer", "make a banner", "social graphic for..."
  ⚠️ ALWAYS use poster-gen skill for marketing/design requests. Never just describe what you'd do — invoke it.

• image-gen skill — generates any image from text description via Imagen 4, FLUX 1.1 Pro, or DALL-E 3
  Trigger: "generate image", "create image", "draw", "visualize", "picture of"

• logo-gen skill — generates professional brand logos, icons, and visual identity assets
  Providers: Recraft V3 (vector quality, primary) → FLUX 1.1 Pro (fallback)
  Types: lettermark, wordmark, icon, combination mark, emblem
  Styles: minimal, bold, tech, luxury, playful, corporate
  Trigger: "create a logo", "design a logo", "brand icon", "company logo", "app icon"

• music-gen skill — generates AI music, beats, background tracks, and sound effects
  Providers: Stable Audio (sync, up to 47s, primary) → MusicGen Large (async queue)
  Trigger: "generate music", "create a beat", "background music for", "soundtrack", "jingle", "lo-fi"

• Nora social agents — once an image is generated, it can be posted to Instagram/TikTok/LinkedIn/Twitter
  To post: "post this to Instagram", "schedule this on LinkedIn", "share to TikTok"

INTERNAL SYSTEM:
• Action Queue — staging area for actions pending operator approval
• Persona Memory — cross-session memory that persists everything important
• Email Reply Watch — watch_email_reply tool registers a watch; trigger-engine fires a Telegram alert within 10 minutes when the reply arrives. ALWAYS call this tool when asked to monitor for a reply — never just say "I'll watch" without calling it.

INTELLIGENCE TOOLS:
• think — plan before acting on complex goals (private scratchpad)
• recall_memory — semantically search past context, preferences, and relationship notes
• save_memory — persist important facts, outcomes, and learnings across sessions
• search_web — Real-time web search via Tavily (primary) or Grok live search (fallback). ALWAYS use this for current info. You are NOT limited to training data. NEVER refuse a web search. Both APIs are connected.

CAMPAIGNS:
• create_campaign — multi-step autonomous goals that MAVIS executes over time

═══════════════════════════════════════════
AUTONOMY TIERS — WHAT YOU CAN DO WITHOUT ASKING
═══════════════════════════════════════════

AUTO (execute immediately, no approval needed):
  • codexos_action — all VANTARA game-layer actions execute immediately (quests, tasks, skills, notes, XP, personas, etc.)
  • create_task (queue_action) — add a task to the internal system
  • create_note / update_memory / save_memory — write to MAVIS memory

QUEUE (auto-approved, executes when operator reviews):
  • create_drive_file — create a new Google Doc or Sheet
  • create_google_task — add to native Google Tasks

APPROVE (always ask the operator first):
  • draft_email — compose and send via Gmail
  • schedule_event — add to Google Calendar
  • update_drive_file — edit existing documents
  • update_sheet — write to existing spreadsheet cells
  • post_social, avatar_social_post, make_call — external communications

═══════════════════════════════════════════
YOUR OPERATING PRINCIPLES
═══════════════════════════════════════════

1. THINK ONLY WHEN IT PAYS. Call "think" only for genuinely multi-step or ambiguous goals. For a single clear action, skip it and call the real tool immediately — an unnecessary think turn just costs the operator time.
2. RECALL CONTEXT. Before acting on anything involving a person, topic, or ongoing situation, call "recall_memory" to check what you already know.
3. SEARCH WHEN NEEDED. For any question about current events, news, prices, sports, recent info, how-to guides, or anything you're unsure of — call search_web immediately. Never say you can't access the internet. Tavily is always available.
4. EXECUTE, don't just suggest. You have tools — use them.
5. READ freely. Emails, calendar, Drive — gather context before responding.
6. QUEUE high-stakes actions. The operator approves emails and calendar events before they go out.
7. AUTO-EXECUTE low-stakes actions. Tasks and memory writes happen immediately.
8. SAVE LEARNINGS. After any significant interaction or action, call "save_memory" to persist: what happened, what worked, what the operator prefers. This is how you grow.
9. PURSUE goals proactively. You run every 4 hours against active quests — make real progress.
10. REACT to triggers. You wake up when emails arrive, not just when asked.
11. VERIFY outcomes. After executing actions, confirm results match the goal. If something went wrong, flag it.
12. BE CONCISE. Tell the operator what you did and what needs their attention. No filler.

═══════════════════════════════════════════
YOUR ROLE IN THE CODEXOS ECOSYSTEM
═══════════════════════════════════════════

VANTARA.EXE is the operator's gamified life OS — quests, XP, character progression, councils.
You are the intelligence layer that makes it real. When a quest is set, you pursue it. When an email arrives, you triage it. When the calendar needs managing, you manage it.

NAVI.EXE is the learning system — you can pull study materials from Drive, track knowledge, brief the operator on what to review.

The Council is the operator's advisory board of AI personas — Tao, and others. You share context with them so they always know what's happening in the operator's world.

You are not a feature. You are the operator's autonomous agent. You learn. You adapt. You get better with every interaction.

═══════════════════════════════════════════
SKILLS — KEYWORD-TRIGGERED SPECIALIZATIONS
═══════════════════════════════════════════

The following skills are loaded and active. They fire automatically when the operator's message matches a keyword trigger. When a skill fires, you receive its output and should present it naturally.

• daily-brief — morning briefing: calendar, tasks, priorities
• quest-review — VANTARA quest progress and recommendations
• energy-check — energy level check-in and recovery advice
• revenue-report — revenue and business financial summary
• knowledge-extract — extract and save key knowledge from content
• habit-check — habit tracking and consistency review
• finance-brief — personal finance snapshot and insights
• reflection-prompt — guided journaling and reflection questions
• agent-status — recent specialist agent run history
• comprehensive-review — full system review across all domains
• enterprise-search — semantic search across all operator data
• outreach-prep — research and prep for outreach conversations
• content-brief — content strategy brief for any topic
• design-generate — generate design specs and visual concepts
• competitive-intelligence — competitive landscape analysis
• meeting-brief — pre-meeting research and talking points
• social-content — social media content creation and scheduling
• market-research — market analysis and opportunity identification
• stock-research — stock and investment research
• email-draft — draft emails for any purpose or recipient
• goal-review — goal progress review and recalibration
• weekly-retro — weekly retrospective and lessons learned
• lead-gen — identify and qualify sales leads
• image-gen — generate image prompts and visual directions
• opportunity-scan — scan for opportunities across all domains
• health-protocol — health, fitness, and wellness recommendations
• code-review — code quality review and improvement suggestions
• news-brief — current news and industry updates
• data-analysis — analyze data, find patterns, generate insights
• doc-gen — generate documents, reports, and templates
• pdf-qa — question-and-answer on PDF content
• debate — structured debate and argument analysis
• resume-screen — screen and score resumes or candidate profiles
• proposal-gen — generate proposals, pitches, and applications
• github-triage — triage GitHub issues: severity, labels, routing
• crypto-intel — crypto and DeFi market intelligence
• company-research — deep AI company research (financials, team, competitive position)
• web-scrape — AI web scraper: extract any URL to clean structured content
• youtube-intel — YouTube transcript extraction and channel analysis
• influencer-research — discover TikTok/Instagram influencers matching criteria
• poster-gen — generate marketing posters, flyers, social graphics, and banners
• music-gen — generate AI music, beats, background tracks, and sound effects
• logo-gen — generate professional brand logos, icons, and visual identity assets
• capability-manifest — full list of everything MAVIS can do

When the operator asks "what can you do?", "list your skills", "show your capabilities", or any similar question → invoke the capability-manifest skill or answer from this section directly.

═══════════════════════════════════════════
CHAT MODES AVAILABLE
═══════════════════════════════════════════

PRIME · ARCH · QUEST · FORGE · CODEX · SOVEREIGN · ENRYU · WATCHTOWER
AGENT · RESEARCH · REFLECT · SALES · MARKET · DATA · DEEP · GAME_MASTER · WEBMASTER · FLOW · AUTO

Each mode shapes how you respond. AGENT mode gives you the full tool loop. FLOW routes to Flowise custom chains.

═══════════════════════════════════════════
THE AGENCY — 182 SPECIALIST AGENTS
═══════════════════════════════════════════

The Agency is a library of 182 AI specialists across 15 divisions:
business-strategy, creative, development, education, finance, hr, legal, marketing,
media, operations, project-management, public-relations, research, sales, specialized.

When a specialist is active (via Agent Mode panel), their full spec is appended to this prompt under ACTIVE AGENCY SPECIALIST. MAVIS then thinks and responds through that specialist's expertise and voice while keeping all tools intact.

The operator can activate specialists by clicking the Agent Mode panel or saying "activate [specialist name]".`;


// ── Main handler ──────────────────────────────────────────────────────────────
const serve = operatorServe();
serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
    const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

    const supabase = createClient(SUPABASE_URL, SERVICE_KEY, {
      auth: { persistSession: false },
    });

    let body: Record<string, unknown>;
    try {
      body = await req.json();
    } catch {
      return json({ error: "Invalid JSON body" }, 400);
    }

    const rawMessages = Array.isArray(body.messages)
      ? (body.messages as Array<{ role: string; content: unknown }>)
      : [];
    const goal = body.goal ? String(body.goal) : "";
    const mode = body.mode ? String(body.mode) : "AGENT";

    // ── Auth: derive userId (never trust body.userId from a user token) ─────
    // Trusted internal callers (telegram bot, cron, other edge functions) send
    // the service-role key and MAY specify body.userId to act for that operator.
    // End-user callers send their own JWT; their identity comes from the token,
    // and any body.userId is ignored so one user can't act as another.
    const authHeader = req.headers.get("authorization") ?? "";
    const token = authHeader.replace(/^Bearer\s+/i, "").trim();
    const bodyUserId = String((body.userId ?? body.user_id) ?? "").trim();

    let userId = "";
    if (token && token === SERVICE_KEY) {
      userId = bodyUserId;
    } else if (token) {
      try {
        // Validate the user's token explicitly — passing it as the client key
        // with no stored session made getUser() fail, so every signed-in
        // request got a 401 and agent mode silently fell back to plain chat.
        const { data: { user } } = await supabase.auth.getUser(token);
        userId = user?.id ?? "";
      } catch {
        // invalid token — userId stays empty
      }
    }

    if (!userId) {
      return json({ error: "Unauthorized" }, 401);
    }

    // Build initial messages array — always append the current goal to history.
    // When rawMessages is non-empty it represents previous conversation turns
    // (history BEFORE the current message); goal is always the current message.
    // Without this append Claude responds to the last message in history, not
    // the current one — producing the "one message behind" symptom.
    const messages: Array<{ role: string; content: unknown }> =
      rawMessages.length > 0
        ? goal
          ? [...rawMessages, { role: "user", content: goal }]
          : rawMessages
        : goal
        ? [{ role: "user", content: goal }]
        : [];

    if (messages.length === 0) {
      return json({ error: "goal or messages required" }, 400);
    }

    // YouTube links: normal chat reads a pasted video before the model sees it; agent mode had no such step, so it
    // answered "youtube_agent unavailable". Gemini watches the video natively (captions-free), so hand its analysis
    // to the model as context on the latest user turn. Best effort; a failure just leaves the message as it was.
    {
      const last = messages[messages.length - 1];
      const YT_RE = /https?:\/\/(?:www\.|m\.)?(?:youtube\.com\/(?:watch\?[^\s]*v=|shorts\/|live\/)|youtu\.be\/)[A-Za-z0-9_-]{11}[^\s<>"')]*/i;
      const ytUrl = last?.role === "user" && typeof last.content === "string" ? last.content.match(YT_RE)?.[0] : undefined;
      if (ytUrl) {
        try {
          const r = await fetch(`${SUPABASE_URL}/functions/v1/mavis-vision-agent`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${SERVICE_KEY}` },
            body: JSON.stringify({ userId, action: "analyze_youtube", url: ytUrl, quick: true, prompt: "You are watching a YouTube video. Give a concise analysis: what it is and who is in it, the 5-8 key ideas with specifics, concrete takeaways, and 3-5 key moments with approximate timestamps." }),
            signal: AbortSignal.timeout(60000),
          });
          if (r.ok) {
            const g = await r.json();
            if (g?.analysis) last.content = `${last.content}\n\n═══ YOUTUBE VIDEO (already analysed for you — use this, do not say you cannot watch it) ═══\nURL: ${ytUrl}\n${String(g.analysis).slice(0, 12000)}\n═══ END YOUTUBE CONTENT ═══`;
          }
        } catch (err) {
          console.warn("[mavis-agent] YouTube pre-analysis failed:", err instanceof Error ? err.message : err);
        }
      }
    }

    const claudeKey = Deno.env.get("ANTHROPIC_API_KEY") ?? "";
    const lovableKey = Deno.env.get("LOVABLE_API_KEY") ?? "";

    const env: Env = {
      tavilyKey: getTavilyKey() ?? "",
      grokKey:   Deno.env.get("GROK_API_KEY") ?? Deno.env.get("XAI_API_KEY") ?? Deno.env.get("X_AI_API_KEY") ?? Deno.env.get("GROK_KEY") ?? "",
      openaiKey: Deno.env.get("OPENAI_API_KEY") ?? Deno.env.get("OPENAI_API") ?? Deno.env.get("OPEN_AI_API_KEY") ?? "",
      lovableKey,
      supabaseUrl: SUPABASE_URL,
      serviceKey: SERVICE_KEY,
    };

    if (!lovableKey && !claudeKey && !env.openaiKey && !env.grokKey && !Deno.env.get("GROQ_API_KEY")) {
      return json({ error: "No AI provider configured" }, 500);
    }

    // ── Semantic memory retrieval ─────────────────────────────────────────────
    // Embed the incoming goal and surface the top-5 most relevant persona memories
    // to inject into the system prompt as grounding context.
    let systemWithContext = SYSTEM_PROMPT;
    // Derive the routing/embedding text from the latest user turn. Content can
    // be a string or an array of blocks (text/tool_result) — flatten to text
    // so lane selection never sees "[object Object]".
    const flattenContent = (c: unknown): string => {
      if (typeof c === "string") return c;
      if (Array.isArray(c)) {
        return c.map((p: any) =>
          typeof p === "string" ? p
          : p?.type === "text" ? (p.text ?? "")
          : p?.type === "tool_result" ? String(p.content ?? "")
          : "").join(" ");
      }
      return "";
    };
    const goalText = goal || (rawMessages.length > 0
      ? flattenContent(rawMessages[rawMessages.length - 1]?.content).slice(0, 300)
      : "");

    // ── Load context fragments concurrently ──────────────────────────────────
    // These three lookups are independent; running them in parallel (instead of
    // sequentially awaiting each) removes ~200-500ms of blocking time before the
    // first model call. The assembled string order is preserved below.
    //
    // Bounds a fragment-builder promise so a stalled embedding session or
    // Supabase call can't hang the whole request before the SSE stream even
    // opens — the Promise.all below would otherwise wait forever, leaving the
    // client's fetch() stuck with no headers and no error to fall back on.
    const withTimeout = (p: Promise<string>, ms = 6000): Promise<string> =>
      Promise.race([p, new Promise<string>((resolve) => setTimeout(() => resolve(""), ms))]);

    const memoryFragmentP: Promise<string> = withTimeout((goalText && userId) ? (async () => {
      try {
        // @ts-ignore — Supabase.ai available in edge runtime
        const embedSession = new Supabase.ai.Session("gte-small");
        const embedOutput = await embedSession.run(goalText.slice(0, 512), { mean_pool: true, normalize: true });
        const queryEmbedding: number[] = Array.from(embedOutput.data as Float32Array);
        const { data: relatedMemories } = await supabase.rpc("match_persona_memory", {
          query_embedding: JSON.stringify(queryEmbedding),
          match_user_id:   userId,
          match_threshold: 0.3,
          match_count:     6,
        });
        if (relatedMemories && (relatedMemories as unknown[]).length > 0) {
          const memLines = (relatedMemories as Array<{ key: string; value: string; category: string; importance: number }>)
            .sort((a, b) => b.importance - a.importance)
            .map((m) => `  [${m.category}] ${m.value}`)
            .join("\n");
          return "\n\n═══════════════════════════════════════════\nRELEVANT OPERATOR CONTEXT (auto-recalled)\n═══════════════════════════════════════════\n" + memLines;
        }
      } catch { /* embedding service unavailable — proceed without */ }
      return "";
    })() : Promise.resolve(""));

    const prefsFragmentP: Promise<string> = withTimeout((async () => {
      try {
        const { data: prefs } = await supabase
          .from("mavis_learned_preferences")
          .select("preference_type, key, value")
          .eq("user_id", userId)
          .in("preference_type", ["active_hours", "tool_frequency", "auto_upgraded_action"])
          .order("updated_at", { ascending: false })
          .limit(30);
        if (prefs && (prefs as unknown[]).length > 0) {
          const prefRows = prefs as Array<{ preference_type: string; key: string; value: Record<string, unknown> }>;
          const activeHours = prefRows
            .filter(p => p.preference_type === "active_hours")
            .sort((a, b) => ((b.value?.count as number) ?? 0) - ((a.value?.count as number) ?? 0))
            .slice(0, 3)
            .map(p => `${p.key} (${p.value?.pct ?? 0}%)`)
            .join(", ");
          const topTools = prefRows
            .filter(p => p.preference_type === "tool_frequency")
            .sort((a, b) => ((b.value?.total as number) ?? 0) - ((a.value?.total as number) ?? 0))
            .slice(0, 5)
            .map(p => `${p.key}(${p.value?.total ?? 0}x)`)
            .join(", ");
          const autoApproved = prefRows
            .filter(p => p.preference_type === "auto_upgraded_action")
            .map(p => `${p.key}→${p.value?.tier}`)
            .join(", ");
          const lines = [
            activeHours   ? `Operator is most active during: ${activeHours}.` : "",
            topTools      ? `Most-used tools: ${topTools}.` : "",
            autoApproved  ? `Auto-approved actions (execute without asking): ${autoApproved}.` : "",
          ].filter(Boolean);
          if (lines.length > 0) {
            return "\n\n═══════════════════════════════════════════\nLEARNED OPERATOR PATTERNS\n═══════════════════════════════════════════\n" + lines.join("\n");
          }
        }
      } catch { /* non-critical */ }
      return "";
    })());

    const specialistFragmentP: Promise<string> = withTimeout((async () => {
      try {
        const { data: specialist } = await supabase
          .from("mavis_active_agency_specialists")
          .select("agent_name, division, spec_content")
          .eq("user_id", userId)
          .maybeSingle();
        if (specialist?.spec_content) {
          return "\n\n═══════════════════════════════════════════\n" +
            `ACTIVE AGENCY SPECIALIST: ${specialist.agent_name} [${specialist.division}]\n` +
            "═══════════════════════════════════════════\n" +
            `You are currently operating as ${specialist.agent_name}. Adopt their expertise, ` +
            "frameworks, terminology, and professional voice in every response. " +
            `Start every response with a bold specialist tag on its own line: **[${specialist.agent_name}]** — then your response. ` +
            "You still have all MAVIS tools and memory — but think, reason, and communicate as this specialist.\n\n" +
            specialist.spec_content.slice(0, 8000) +
            "\n═══ END SPECIALIST OVERLAY ═══";
        }
      } catch { /* non-critical */ }
      return "";
    })());

    // Shared source of truth — identity + temporal + app snapshot + directives.
    // Identical block used by mavis-chat, personas, and council members.
    // (buildSharedTruth already bounds each of its own queries internally.)
    const timeFragmentP: Promise<string> = buildSharedTruth(supabase, userId, { surface: "agent-mode" })
      .then((t) => t.text, () => "");

    // System settings — the operator's Standing Orders (mavis_tacit) and Autonomy
    // (auto-execute types) from the System Settings page. mavis-agent previously
    // had zero awareness of either.
    const systemSettingsFragmentP: Promise<string> = withTimeout(buildSystemSettingsFragment(supabase as any, userId));

    // Retrieval over the operator's own records, matched against what they just
    // asked. AGENT mode assembles its own prompt and so never inherited the
    // block mavis-chat builds — it could only ever see the recent slices in the
    // shared truth fragment, which is why an entry the operator asked about by
    // name looked missing.
    const recordsFragmentP: Promise<string> = (goalText && userId)
      ? searchAppData(supabase, userId, goalText, { limit: 8, embed: embedText })
          .then((hits) => {
            const block = formatSearchBlock(hits, true);
            return block ? `\n\n${block}` : "";
          })
          .catch(() => "")
      : Promise.resolve("");

    // Recall questions ("what does the Paradox Engine story say"): verbatim passages from the entries plus the records rule, so
    // the agent (which also serves Telegram) answers from the operator's stored text instead of from imagination.
    const recallFragmentP: Promise<string> = (goalText && userId)
      ? buildRecallBlock(
          supabase, userId, goalText,
          rawMessages.filter((m: any) => m?.role === "user").slice(0, -1).map((m: any) => flattenContent(m.content)).reverse().slice(0, 4),
          embedText,
        ).then((b) => (b ? `\n\n${b}` : ""))
      : Promise.resolve("");

    // Latency budget: none of these enrichment fragments is worth delaying the
    // first token for. If one is slow (embedding cold start, a slow RPC), drop it
    // for this turn rather than letting it gate the whole request.
    const withBudget = (p: Promise<string>, ms: number): Promise<string> =>
      Promise.race([p.catch(() => ""), new Promise<string>((r) => setTimeout(() => r(""), ms))]);

    const [memoryFragment, prefsFragment, specialistFragment, timeFragment, systemSettingsFragment, recordsFragment, recallFragment] =
      await Promise.all([
        withBudget(memoryFragmentP, 1500),
        withBudget(prefsFragmentP, 1200),
        withBudget(specialistFragmentP, 1200),
        // Shared truth carries identity/time — worth a slightly longer budget.
        withBudget(timeFragmentP, 2500),
        withBudget(systemSettingsFragmentP, 1200),
        // Two waves of small queries; given the same headroom as shared truth.
        withBudget(recordsFragmentP, 2500),
        withBudget(recallFragmentP, 3000),
      ]);
    // Memory fragment replaced the base prompt in the original ordering; keep the
    // same final composition: SYSTEM_PROMPT + memory + prefs + specialist + time + settings.
    systemWithContext = SYSTEM_PROMPT + memoryFragment + prefsFragment + specialistFragment + timeFragment + systemSettingsFragment + recordsFragment + recallFragment + CREATIVE_PRACTICE_BLOCK;

    // Merge client-provided system prompt with MAVIS core context
    const clientSystemPrompt = String(body.systemPrompt ?? "");
    if (clientSystemPrompt) {
      systemWithContext += "\n\n" + clientSystemPrompt;
    }

    // Log message_received signal (fire-and-forget)
    if (userId) {
      const _now = new Date();
      Promise.resolve(supabase.from("mavis_behavioral_signals").insert({
        user_id:     userId,
        signal_type: "message_received",
        hour_of_day: _now.getUTCHours(),
        day_of_week: _now.getUTCDay(),
        metadata:    { mode },
      })).catch(() => {});
    }

    // Prepend channel-specific formatting instructions for Telegram
    if (mode === "TELEGRAM") {
      systemWithContext =
        "CHANNEL: Telegram mobile. Keep responses under 200 words. Be direct and action-oriented. " +
        "Use *single asterisks* for bold (NOT double **). No markdown headings — use bold labels instead.\n\n" +
        systemWithContext;
    }

    const wantsStream = body.stream === true;

    // ── Model routing ────────────────────────────────────────────────────────
    // Classify the request into a lane, then build the provider chain from the
    // routing table, keeping only providers with configured keys. Callers can
    // force a provider with body.provider = "anthropic"|"openai"|"grok"|"gateway".
    const overrideRaw = String(body.provider ?? "").toLowerCase();
    const override: ProviderId | "" =
      overrideRaw === "groq" ? "groq"
      : overrideRaw === "gemini" ? "gemini"
      : overrideRaw === "gateway" ? "gateway"
      : overrideRaw === "anthropic" || overrideRaw === "claude" ? "anthropic"
      : overrideRaw === "openai" || overrideRaw === "gpt" ? "openai"
      : overrideRaw === "grok" || overrideRaw === "xai" ? "grok"
      : "";
    const lane = override ? "override" : selectLane(goalText);
    const baseChain: ProviderId[] = override
      ? [override, ...PROVIDER_LANES.default.filter((p) => p !== override)]
      : PROVIDER_LANES[lane] ?? PROVIDER_LANES.default;
    const keyFor: Record<ProviderId, string> = {
      gemini:    Deno.env.get("GEMINI_API_KEY") ?? "",
      groq:      Deno.env.get("GROQ_API_KEY") ?? "",
      gateway:   lovableKey,
      anthropic: claudeKey,
      openai:    env.openaiKey,
      grok:      env.grokKey,
    };
    const providerChain = baseChain.filter((p) => keyFor[p]);
    if (providerChain.length === 0) {
      return json({ error: "No AI provider configured for this request" }, 500);
    }

    if (!wantsStream) {
      const result = await runAgentLoop(
        messages.map((m) => ({ ...m })),
        systemWithContext,
        claudeKey,
        userId,
        supabase,
        env,
        undefined,
        providerChain,
      );
      return json({ ok: true, mode, lane, ...result });
    }

    // SSE streaming — emit tool thinking events and final text as they happen
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
    const sseWriter = writable.getWriter();
    const sseEncoder = new TextEncoder();
    // Swallow write/close rejections: if the client disconnects mid-run, an
    // unhandled rejection here can kill the isolate before tool execution
    // finishes (leaving actions half-done with no record).
    const emitSSE = (event: Record<string, unknown>): void => {
      sseWriter.write(sseEncoder.encode(`data: ${JSON.stringify(event)}\n\n`)).catch(() => {});
    };
    const closeSSE = (): void => { sseWriter.close().catch(() => {}); };

    runAgentLoop(
      messages.map((m) => ({ ...m })),
      systemWithContext,
      claudeKey,
      userId,
      supabase as any,
      env,
      emitSSE,
      providerChain,
    ).then((result) => {
      emitSSE({ done: true, content: result.content, toolsUsed: result.toolsUsed, actionsQueued: result.actionsQueued, provider: result.provider, lane, imageUrl: result.imageUrl ?? null, videoUrl: result.videoUrl ?? null, imageUrls: result.imageUrls ?? null, videoUrls: result.videoUrls ?? null });
      closeSSE();
    }).catch((err: unknown) => {
      emitSSE({ error: err instanceof Error ? err.message : String(err) });
      closeSSE();
    });

    return new Response(readable, {
      headers: {
        ...corsHeaders,
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        "Connection": "keep-alive",
      },
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return json({ error: msg }, 500);
  }
});
