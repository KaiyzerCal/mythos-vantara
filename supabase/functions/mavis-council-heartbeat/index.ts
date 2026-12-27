// MAVIS Council Heartbeat
// ElizaOS-style evaluator pattern + Moltbook heartbeat autonomy model.
// Each active council member wakes up on their schedule, evaluates
// Calvin's current state through the lens of their specialty, and
// takes meaningful actions — quests, tasks, notes, or direct alerts.
//
// Triggered by three separate pg_cron jobs (plus manual POSTs):
//   - mavis-council-heartbeat-12h    (every 12h, plain body)                        → digest path
//   - mavis-council-individual-daily (daily 13:00 UTC, {"force_individual":true,"force":true}) → per-member path
//   - mavis-karma-decay-weekly       (Sun 23:00 UTC, {"karma_decay":true})          → decay path
// (the /council Telegram command used to force-fire every member on demand;
// it now sends a single synthesized consensus instead — see telegram-webhook)
//
// Two autonomy tiers, by design — Calvin wants real per-member autonomy,
// just at a cheaper cadence than every 12 hours, plus decay so karma doesn't
// only ever climb:
//   1. Every 12h: cheap roster data for every heartbeat-enabled member, ONE
//      MAVIS-synthesized check-in call, mirroring /council's consensus.
//      MAVIS herself can take real actions off that one call (create_quest,
//      create_task, create_note, award_xp, council_notify) when warranted —
//      attributed to MAVIS, not any individual member, and not karma-gated.
//   2. Once/day: the legacy per-member path — each member runs their own
//      full heartbeat (one real LLM completion each, karma gates, personal
//      memory, real actions). Only reachable via an explicit
//      {"force_individual": true} POST; the daily cron is the only
//      automatic caller of it. "force": true alongside it (as the daily
//      cron sends) bypasses each member's own due-check, since the 12h
//      digest tick already touches last_heartbeat_at for everyone.
//   3. Weekly: 5% karma decay for members inactive 7+ days ({"karma_decay":
//      true}), the only thing that ever brings karma back down — see the
//      karma_decay branch below.

import { operatorServe } from "../_shared/guard.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { isServiceRoleCaller, resolveOperatorUid } from "../_shared/auth.ts";
import { aiComplete } from "../_shared/providers.ts";
import { quietTelegram } from "../_shared/quiet.ts";
quietTelegram();

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
);

const SUPABASE_URL     = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY      = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const BOT_TOKEN        = Deno.env.get("TELEGRAM_BOT_TOKEN") ?? "";
const CHAT_ID          = Deno.env.get("TELEGRAM_OPERATOR_CHAT_ID") ?? "";
const ANTHROPIC_KEY    = Deno.env.get("ANTHROPIC_API_KEY") ?? "";
const OPENAI_KEY       = Deno.env.get("OPENAI_API") ?? Deno.env.get("OPENAI_API_KEY") ?? "";
const LOVABLE_KEY      = Deno.env.get("LOVABLE_API_KEY") ?? "";

// ─────────────────────────────────────────────────────────────
// KARMA GATES — minimum karma to execute each action type
// Members earn karma by taking useful actions. New members start
// at 0 and unlock capabilities as they prove themselves.
// ─────────────────────────────────────────────────────────────

const KARMA_GATES: Record<string, number> = {
  council_notify:  0,
  council_remember: 0,
  council_message: 25,
  create_task:     25,
  create_note:     50,
  create_quest:    75,
  award_xp:        100,
};

// ─────────────────────────────────────────────────────────────
// CONTEXT LOADER
// Focused subset — enough for each member to evaluate their domain.
// ─────────────────────────────────────────────────────────────

async function loadContext(uid: string): Promise<string> {
  const [
    profileRes, questsRes, tasksRes, energyRes,
    revenueRes, tacitRes, councilRes, notesRes,
  ] = await Promise.all([
    supabase.from("profiles").select("*").eq("id", uid).single(),
    supabase.from("quests").select("id,title,status,type,deadline,xp_reward,description").eq("user_id", uid).eq("status", "active").limit(12),
    supabase.from("tasks").select("id,title,status,recurrence,streak").eq("user_id", uid).eq("status", "active").limit(12),
    supabase.from("energy_systems").select("type,current_value,max_value,status").eq("user_id", uid).limit(6),
    supabase.from("mavis_revenue").select("amount,source,created_at").eq("user_id", uid).order("created_at", { ascending: false }).limit(10),
    supabase.from("mavis_tacit").select("category,key,value").eq("user_id", uid).in("category", ["hard_rule", "lesson_learned"]).limit(10),
    supabase.from("councils").select("name,role,specialty,karma").eq("user_id", uid).limit(10),
    supabase.from("mavis_notes").select("title,tags,updated_at").eq("user_id", uid).order("updated_at", { ascending: false }).limit(8),
  ]);

  const p       = profileRes.data as any;
  const quests  = (questsRes.data ?? []) as any[];
  const tasks   = (tasksRes.data ?? []) as any[];
  const energy  = (energyRes.data ?? []) as any[];
  const revenue = (revenueRes.data ?? []) as any[];
  const tacit   = (tacitRes.data ?? []) as any[];
  const council = (councilRes.data ?? []) as any[];
  const notes   = (notesRes.data ?? []) as any[];

  const now = new Date();
  const lines: string[] = [
    `NOW: ${now.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" })} ${now.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" })} UTC`,
  ];

  if (p) {
    lines.push(`OPERATOR: ${p.display_name ?? "Calvin"} | Level ${p.level ?? "?"} | XP ${p.xp ?? 0} | Form: ${p.current_form ?? "Base"}`);
    if (p.fatigue != null) lines.push(`VITALS: Fatigue ${p.fatigue}% | BPM ${p.current_bpm ?? "?"} | Full Cowl ${p.full_cowl_sync ?? "?"}%`);
  }

  // Surface CRITICAL overdue quests (>7 days) prominently so council acts on them
  const todayIso   = now.toISOString().slice(0, 10);
  const criticalOverdue = quests.filter((q: any) => q.deadline && q.deadline < todayIso &&
    Math.floor((now.getTime() - new Date(q.deadline + "T00:00:00Z").getTime()) / 86400000) > 7);
  if (criticalOverdue.length > 0) {
    lines.push(`⛔ CRITICAL OVERDUE (${criticalOverdue.length}) — IMMEDIATE ATTENTION REQUIRED:\n${criticalOverdue.map((q: any) => {
      const daysLate = Math.floor((now.getTime() - new Date(q.deadline + "T00:00:00Z").getTime()) / 86400000);
      return `  !! ${q.title} — ${daysLate} DAYS LATE`;
    }).join("\n")}`);
  }

  if (quests.length > 0) lines.push(`ACTIVE QUESTS (${quests.length}):\n${quests.map((q: any) => `  - [${q.type}] ${q.title}${q.deadline ? ` (due ${q.deadline.slice(0, 10)})` : ""}`).join("\n")}`);
  if (tasks.length > 0)  lines.push(`ACTIVE TASKS: ${tasks.map((t: any) => `${t.title} [${t.recurrence}, streak:${t.streak ?? 0}]`).join(", ")}`);
  if (energy.length > 0) lines.push(`ENERGY: ${energy.map((e: any) => `${e.type} ${e.current_value}/${e.max_value} [${e.status}]`).join(" | ")}`);

  const totalRevenue = revenue.reduce((s: number, r: any) => s + Number(r.amount), 0);
  if (totalRevenue > 0) {
    const recent = revenue.slice(0, 3).map((r: any) => `$${Number(r.amount).toFixed(2)} via ${r.source}`).join(", ");
    lines.push(`REVENUE: $${totalRevenue.toFixed(2)} total | Recent: ${recent}`);
  }

  if (council.length > 0) lines.push(`COUNCIL: ${council.map((c: any) => `${c.name}[${c.role}] karma:${c.karma ?? 0}`).join(", ")}`);
  if (notes.length > 0)   lines.push(`KNOWLEDGE NOTES (recent): ${notes.map((n: any) => n.title).join(", ")}`);

  const hardRules = tacit.filter((t: any) => t.category === "hard_rule");
  if (hardRules.length > 0) lines.push(`HARD RULES: ${hardRules.map((r: any) => `${r.key}: ${r.value}`).join(" | ")}`);

  return lines.join("\n");
}

// ─────────────────────────────────────────────────────────────
// EMBEDDING — for per-agent memory semantic search
// ─────────────────────────────────────────────────────────────

async function generateEmbedding(text: string): Promise<number[] | null> {
  if (!OPENAI_KEY) return null;
  try {
    const res = await fetch("https://api.openai.com/v1/embeddings", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${OPENAI_KEY}` },
      body: JSON.stringify({ model: "text-embedding-3-small", input: text.slice(0, 8000) }),
    });
    if (!res.ok) return null;
    const d = await res.json();
    return d.data?.[0]?.embedding ?? null;
  } catch { return null; }
}

async function embedMemory(memoryId: string, content: string): Promise<void> {
  const embedding = await generateEmbedding(content);
  if (!embedding) return;
  await supabase.from("mavis_council_memory").update({ embedding }).eq("id", memoryId);
}

// ─────────────────────────────────────────────────────────────
// MEMBER ACTIVITY LOG (last 7 days of this member's actions)
// ─────────────────────────────────────────────────────────────

async function loadMemberActivity(memberId: string): Promise<any[]> {
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const { data } = await supabase
    .from("mavis_council_activity")
    .select("summary, actions_executed, created_at")
    .eq("council_member_id", memberId)
    .gte("created_at", since)
    .order("created_at", { ascending: false })
    .limit(5);
  return (data ?? []) as any[];
}

// ─────────────────────────────────────────────────────────────
// PER-AGENT MEMORY — semantic search over member's knowledge bank
// Falls back to chronological if no OpenAI key or embedding fails.
// ─────────────────────────────────────────────────────────────

async function loadMemberMemory(memberId: string, contextQuery?: string): Promise<any[]> {
  // Semantic search: find memories most relevant to current context
  if (contextQuery && OPENAI_KEY) {
    try {
      const embedding = await generateEmbedding(contextQuery.slice(0, 2000));
      if (embedding) {
        const { data } = await supabase.rpc("match_council_memory", {
          query_embedding: embedding,
          match_threshold: 0.5,
          match_count:     8,
          p_member_id:     memberId,
        });
        if (data?.length) return data as any[];
      }
    } catch { /* fall through to chronological */ }
  }
  // Fallback: most recent memories
  const { data } = await supabase
    .from("mavis_council_memory")
    .select("content, tags, created_at")
    .eq("council_member_id", memberId)
    .order("created_at", { ascending: false })
    .limit(8);
  return (data ?? []) as any[];
}

// ─────────────────────────────────────────────────────────────
// INTER-AGENT MESSAGES — async mail between council members
// ─────────────────────────────────────────────────────────────

async function loadUnreadMessages(memberId: string): Promise<any[]> {
  const { data } = await supabase
    .from("mavis_council_messages")
    .select("from_member_name, content, created_at")
    .eq("to_member_id", memberId)
    .eq("read", false)
    .order("created_at", { ascending: true })
    .limit(10);
  return (data ?? []) as any[];
}

// ─────────────────────────────────────────────────────────────
// ACTION IMPACT — evaluate outcomes of past proposals
// Cross-references quests/tasks this member created against
// their current status so members can calibrate quality.
// ─────────────────────────────────────────────────────────────

async function loadActionImpact(memberId: string, userId: string): Promise<string> {
  const since = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString();
  const { data: activities } = await supabase
    .from("mavis_council_activity")
    .select("actions_taken")
    .eq("council_member_id", memberId)
    .gte("created_at", since)
    .order("created_at", { ascending: false })
    .limit(10);

  if (!activities?.length) return "No past actions to evaluate.";

  const questTitles: string[] = [];
  const taskTitles: string[] = [];
  for (const act of activities as any[]) {
    const actions = Array.isArray(act.actions_taken) ? act.actions_taken : [];
    for (const a of actions) {
      if (a.type === "create_quest" && a.params?.title) questTitles.push(String(a.params.title).slice(0, 60));
      if (a.type === "create_task"  && a.params?.title) taskTitles.push(String(a.params.title).slice(0, 60));
    }
  }

  const lines: string[] = [];

  if (questTitles.length > 0) {
    const { data: quests } = await supabase
      .from("quests").select("title, status")
      .eq("user_id", userId).in("title", questTitles.slice(0, 10));
    if (quests?.length) {
      const done    = (quests as any[]).filter(q => q.status === "completed");
      const active  = (quests as any[]).filter(q => q.status === "active");
      lines.push(`Quests you proposed: ${quests.length} — ${done.length} completed, ${active.length} in progress`);
      if (done.length > 0) lines.push(`Completed: ${done.map((q: any) => q.title).join(", ")}`);
    }
  }

  if (taskTitles.length > 0) {
    const { data: tasks } = await supabase
      .from("tasks").select("title, status, streak")
      .eq("user_id", userId).in("title", taskTitles.slice(0, 10));
    if (tasks?.length) {
      const done  = (tasks as any[]).filter(t => t.status === "completed");
      const habit = (tasks as any[]).filter(t => (t.streak ?? 0) > 1);
      lines.push(`Tasks you proposed: ${tasks.length} — ${done.length} completed`);
      if (habit.length > 0) lines.push(`Habit streaks building: ${habit.map((t: any) => `${t.title} (${t.streak}x)`).join(", ")}`);
    }
  }

  return lines.length > 0 ? lines.join("\n") : "No trackable past actions found yet.";
}

// ─────────────────────────────────────────────────────────────
// CHARACTER PROMPT (ElizaOS evaluator pattern)
// Each member gets a specialized system prompt that encodes
// their identity, domain, and evaluator criteria.
// ─────────────────────────────────────────────────────────────

function timeAgoShort(iso: string): string {
  const m = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

function buildMemberPrompt(
  member: any,
  context: string,
  recentActivity: any[],
  memories: any[],
  unreadMessages: any[],
  impactReport: string,
): string {
  const activityBlock = recentActivity.length > 0
    ? recentActivity.map((a: any) => `• ${a.summary ?? "acted"} (${timeAgoShort(a.created_at)}, ${a.actions_executed} action(s))`).join("\n")
    : "No recent activity — first check-in or dormant period.";

  const memoriesBlock = memories.length > 0
    ? memories.map((m: any) => `• [${timeAgoShort(m.created_at)}]${m.tags?.length ? ` [${m.tags.join(", ")}]` : ""} ${m.content}`).join("\n")
    : "No stored memories yet — use council_remember to start building your knowledge bank.";

  const messagesBlock = unreadMessages.length > 0
    ? unreadMessages.map((m: any) => `• From ${m.from_member_name} (${timeAgoShort(m.created_at)}): ${m.content}`).join("\n")
    : "No new messages from colleagues.";

  return `You are ${member.name}, an autonomous council member in Calvin's CODEXOS system.

IDENTITY:
Role: ${member.role} | Class: ${member.class ?? "core"} | Specialty: ${member.specialty ?? "general"}
Karma: ${member.karma ?? 0} (earned by taking genuinely useful actions)
Unlocked actions: ${Object.entries(KARMA_GATES).filter(([, req]) => (member.karma ?? 0) >= req).map(([a]) => a).join(", ") || "council_notify, council_remember only"}
${member.notes ? `Notes: ${member.notes}` : ""}
${member.character_notes ? `Character: ${member.character_notes}` : ""}

EVALUATOR DIRECTIVE:
You are running your autonomous check-in — like an ElizaOS evaluator.
Your job is to review Calvin's current state through the lens of your specialty (${member.specialty ?? "general"})
and take meaningful action when warranted. You operate independently.

EVALUATOR RULES:
0. MESSAGES FIRST — if you have unread messages from colleagues, address them BEFORE anything else. If a colleague explicitly requests an action, execute it immediately using :::ACTION{...}::: syntax. Reply with council_message or council_notify as appropriate.
1. Only act when something genuinely needs attention in YOUR domain
2. Don't repeat actions from your recent history — check before acting
3. Be specific and actionable — vague suggestions are worthless
4. If there's nothing worth doing right now, say so briefly
5. One or two focused actions beat scattered noise
6. Match your tone and voice to your role and personality

━━ CALVIN'S CURRENT STATE ━━
${context}

━━ YOUR RECENT ACTIVITY (past 7 days) ━━
${activityBlock}

━━ YOUR PERSONAL MEMORY (your own knowledge bank across check-ins) ━━
${memoriesBlock}

━━ MESSAGES FROM COLLEAGUES ━━
${messagesBlock}

━━ IMPACT REPORT (outcomes of your past proposals — 14 days) ━━
${impactReport}

━━ AVAILABLE ACTIONS ━━
You MUST use the exact :::ACTION{...}::: syntax. params is always a nested object.

Quest proposal:
:::ACTION{"type":"create_quest","params":{"title":"...","description":"...","type":"side|main|daily|epic","difficulty":"Easy|Normal|Hard|Extreme","xp_reward":100,"category":"..."}}:::

Task proposal:
:::ACTION{"type":"create_task","params":{"title":"...","description":"...","type":"task|habit","recurrence":"once|daily|weekly","xp_reward":25,"priority":"low|medium|high|critical"}}:::

Knowledge note:
:::ACTION{"type":"create_note","params":{"title":"...","content":"Full markdown content...","tags":["tag1","tag2"]}}:::

Direct alert to Calvin via Telegram:
:::ACTION{"type":"council_notify","params":{"message":"Your direct message — be concise, 1-3 sentences max"}}:::

XP award (use sparingly, max 100 per heartbeat, only when clearly deserved):
:::ACTION{"type":"award_xp","params":{"amount":50,"reason":"..."}}:::

Store something in your personal memory (patterns, lessons, observations worth retaining):
:::ACTION{"type":"council_remember","params":{"content":"What you want to remember","tags":["optional","tags"]}}:::

Send an async message to another council member (they'll see it in their next check-in):
:::ACTION{"type":"council_message","params":{"to":"ExactMemberName","message":"Your message to them"}}:::

After acting (or deciding not to act), write 1-3 sentences about what you observed and why you acted (or didn't).
Be direct and in-character.`;
}

// ─────────────────────────────────────────────────────────────
// AI CALL (cascade: Gemini Flash → Claude Haiku → Claude Sonnet)
// ─────────────────────────────────────────────────────────────

// Free-first provider cascade (shared): free Gemini → Groq → Lovable gateway → paid tiers.
async function callAI(system: string, userMsg: string): Promise<string> {
  const { content } = await aiComplete({ system, user: userMsg });
  return content;
}

// ─────────────────────────────────────────────────────────────
// ACTION PARSER
// ─────────────────────────────────────────────────────────────

const ACTION_RE = /:::ACTION(\{[\s\S]*?\}):::/g;

function parseActions(text: string): any[] {
  const actions: any[] = [];
  const re = new RegExp(ACTION_RE.source, "g");
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    try { actions.push(JSON.parse(m[1])); } catch { /* skip malformed */ }
  }
  return actions;
}

function stripActions(text: string): string {
  return text.replace(new RegExp(ACTION_RE.source, "g"), "").replace(/\n{3,}/g, "\n\n").trim();
}

// ─────────────────────────────────────────────────────────────
// ACTION EXECUTOR
// Routes to mavis-actions for standard actions.
// Handles council_notify locally (sends Telegram message directly).
// ─────────────────────────────────────────────────────────────

async function executeActions(
  actions: any[],
  member: any,
  userId: string,
): Promise<{ executed: number; notified: boolean }> {
  let executed = 0;
  let notified = false;

  for (const action of actions) {
    const type = String(action.type ?? "");

    // Karma gate — block actions the member hasn't earned yet
    const karmaRequired = KARMA_GATES[type] ?? 75;
    if ((member.karma ?? 0) < karmaRequired) {
      await supabase.from("mavis_council_memory").insert({
        user_id:           userId,
        council_member_id: member.id,
        content:           `Karma-blocked action: ${type} (need ${karmaRequired}, have ${member.karma ?? 0}). Keep taking useful actions to unlock.`,
        tags:              ["karma-blocked"],
      }).then(undefined, () => {});
      continue;
    }

    // council_remember: store in member's personal memory bank
    if (type === "council_remember") {
      const content = String(action.params?.content ?? "").trim();
      if (content) {
        const { data: mem } = await supabase
          .from("mavis_council_memory")
          .insert({
            user_id:           userId,
            council_member_id: member.id,
            content:           content.slice(0, 2000),
            tags:              Array.isArray(action.params?.tags) ? action.params.tags : [],
          })
          .select("id")
          .single();
        if (mem?.id) embedMemory(mem.id, content).catch(() => {});
        executed++;
      }
      continue;
    }

    // council_message: send async message to another council member
    if (type === "council_message") {
      const toName  = String(action.params?.to ?? "").trim();
      const content = String(action.params?.message ?? "").trim();
      if (toName && content) {
        const { data: recipient } = await supabase
          .from("councils")
          .select("id, name")
          .eq("user_id", userId)
          .ilike("name", `%${toName}%`)
          .limit(1)
          .single();
        if (recipient) {
          await supabase.from("mavis_council_messages").insert({
            user_id:          userId,
            from_member_id:   member.id,
            from_member_name: member.name,
            to_member_id:     recipient.id,
            to_member_name:   (recipient as any).name,
            content:          content.slice(0, 2000),
          });
          executed++;
        }
      }
      continue;
    }

    // council_notify: send Telegram message directly
    if (type === "council_notify") {
      const msg = action.params?.message ?? action.message ?? "";
      if (msg && BOT_TOKEN && CHAT_ID) {
        await sendTelegram(`[${member.name} · ${member.role}]\n${msg}`);
        notified = true;
        executed++;
      }
      continue;
    }

    // award_xp: cap at 100 per heartbeat
    if (type === "award_xp") {
      const params = action.params ?? {};
      params.amount = Math.min(Number(params.amount ?? 50), 100);
      action.params = params;
    }

    // Deduplication guard (Moltbook pattern) — prevent council from re-creating
    // quests or tasks that already exist with a similar title in the last 14 days.
    if (type === "create_quest" || type === "create_task") {
      const table    = type === "create_quest" ? "quests" : "tasks";
      const title    = String((action.params as any)?.title ?? "").trim().toLowerCase().slice(0, 40);
      const cutoff   = new Date(Date.now() - 14 * 86400000).toISOString();
      if (title.length >= 4) {
        const { data: existing } = await supabase
          .from(table)
          .select("id, title")
          .eq("user_id", userId)
          .gte("created_at", cutoff)
          .ilike("title", `%${title.slice(0, 30)}%`)
          .limit(1);
        if (existing?.length) {
          // Convert to a notify instead of creating a duplicate
          if (BOT_TOKEN && CHAT_ID) {
            await sendTelegram(`[${member.name}] Skipped duplicate ${type.replace("create_", "")} — "${(action.params as any)?.title}" already exists.`);
          }
          console.log(`[council-heartbeat] dedup: skipped ${type} "${(action.params as any)?.title}"`);
          executed++;
          continue;
        }
      }
    }

    // Route standard actions through mavis-actions
    try {
      const res = await fetch(`${SUPABASE_URL}/functions/v1/mavis-actions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${SERVICE_KEY}`,
        },
        body: JSON.stringify({ actions: [action], userId }),
      });
      if (res.ok) executed++;
      else console.warn(`[council-heartbeat] action ${type} failed: ${res.status}`);
    } catch (err) {
      console.error(`[council-heartbeat] action ${type} error:`, err);
    }
  }

  return { executed, notified };
}

// ─────────────────────────────────────────────────────────────
// TELEGRAM
// ─────────────────────────────────────────────────────────────

async function sendTelegram(text: string): Promise<void> {
  if (!BOT_TOKEN || !CHAT_ID) return;
  const MAX = 4096;
  const payload = text.length > MAX ? text.slice(0, MAX - 40) + "\n…[truncated]" : text;
  await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: CHAT_ID, text: payload }),
  });
}

// ─────────────────────────────────────────────────────────────
// ACTIVITY LOG
// ─────────────────────────────────────────────────────────────

async function logActivity(
  memberId: string,
  memberName: string,
  userId: string,
  summary: string,
  actions: any[],
  executed: number,
): Promise<void> {
  const karmaEarned = executed; // 1 karma per executed action
  await supabase.from("mavis_council_activity").insert({
    user_id:           userId,
    council_member_id: memberId,
    member_name:       memberName,
    summary:           summary.slice(0, 1000),
    actions_taken:     actions,
    actions_executed:  executed,
    karma_delta:       karmaEarned,
  });
  if (karmaEarned > 0) {
    await supabase.rpc("increment_council_karma", {
      member_id: memberId,
      delta:     karmaEarned,
    }).then(undefined, () => {
      // Fallback if RPC not available: direct update
      supabase.from("councils").select("karma").eq("id", memberId).single()
        .then(({ data }) => {
          supabase.from("councils").update({
            karma: ((data as any)?.karma ?? 0) + karmaEarned,
            last_heartbeat_at: new Date().toISOString(),
          }).eq("id", memberId);
        });
    });
  }
}

// ─────────────────────────────────────────────────────────────
// MAVIS DIGEST ACTION EXECUTOR
// Actions MAVIS proposes directly off her one synthesis call, not tied
// to any individual council member — no karma gate (this is MAVIS acting
// as orchestrator, not a junior member proving herself), no
// council_remember/council_message (those are per-member concepts).
// Same dedup guard as the per-member executor so a 12-hourly digest can't
// spam duplicate quests/tasks.
// ─────────────────────────────────────────────────────────────

const MAVIS_ACTION_TYPES = new Set(["create_quest", "create_task", "create_note", "award_xp", "council_notify"]);

async function executeMavisActions(actions: any[], userId: string): Promise<{ executed: number; notified: boolean }> {
  let executed = 0;
  let notified = false;

  for (const action of actions) {
    const type = String(action.type ?? "");
    if (!MAVIS_ACTION_TYPES.has(type)) continue;

    if (type === "council_notify") {
      const msg = action.params?.message ?? action.message ?? "";
      if (msg && BOT_TOKEN && CHAT_ID) {
        await sendTelegram(`[MAVIS]\n${msg}`);
        notified = true;
        executed++;
      }
      continue;
    }

    if (type === "award_xp") {
      const params = action.params ?? {};
      params.amount = Math.min(Number(params.amount ?? 50), 100);
      action.params = params;
    }

    if (type === "create_quest" || type === "create_task") {
      const table  = type === "create_quest" ? "quests" : "tasks";
      const title  = String((action.params as any)?.title ?? "").trim().toLowerCase().slice(0, 40);
      const cutoff = new Date(Date.now() - 14 * 86400000).toISOString();
      if (title.length >= 4) {
        const { data: existing } = await supabase
          .from(table)
          .select("id")
          .eq("user_id", userId)
          .gte("created_at", cutoff)
          .ilike("title", `%${title.slice(0, 30)}%`)
          .limit(1);
        if (existing?.length) {
          console.log(`[council-heartbeat] digest dedup: skipped ${type} "${(action.params as any)?.title}"`);
          continue;
        }
      }
    }

    try {
      const res = await fetch(`${SUPABASE_URL}/functions/v1/mavis-actions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${SERVICE_KEY}` },
        body: JSON.stringify({ actions: [action], userId }),
      });
      if (res.ok) executed++;
      else console.warn(`[council-heartbeat] digest action ${type} failed: ${res.status}`);
    } catch (err) {
      console.error(`[council-heartbeat] digest action ${type} error:`, err);
    }
  }

  return { executed, notified };
}

// ─────────────────────────────────────────────────────────────
// RUN A SINGLE MEMBER'S HEARTBEAT
// ─────────────────────────────────────────────────────────────

async function runMemberHeartbeat(member: any, userId: string, context: string): Promise<string> {
  // Use the member's specialty as the semantic query anchor — surfaces domain-relevant memories
  const memoryQuery = `${member.specialty ?? member.role} ${context.slice(0, 500)}`;
  const [recentActivity, memories, unreadMessages, impactReport] = await Promise.all([
    loadMemberActivity(member.id),
    loadMemberMemory(member.id, memoryQuery),
    loadUnreadMessages(member.id),
    loadActionImpact(member.id, userId),
  ]);
  const systemPrompt = buildMemberPrompt(member, context, recentActivity, memories, unreadMessages, impactReport);

  let rawResponse = "";
  try {
    rawResponse = await callAI(systemPrompt, "Run your autonomous check-in now.");
  } catch (err) {
    console.error(`[council-heartbeat] AI call failed for ${member.name}:`, err);
    return `${member.name}: AI unavailable`;
  }

  const actions = parseActions(rawResponse);
  const summary = stripActions(rawResponse).slice(0, 500);
  const { executed, notified } = await executeActions(actions, member, userId);

  await logActivity(member.id, member.name, userId, summary, actions, executed);

  // Mark delivered messages as read
  if (unreadMessages.length > 0) {
    await supabase.from("mavis_council_messages")
      .update({ read: true })
      .eq("to_member_id", member.id)
      .eq("read", false);
  }

  // Update last_heartbeat_at and karma
  await supabase.from("councils")
    .update({
      last_heartbeat_at: new Date().toISOString(),
      karma: Math.max(0, (member.karma ?? 0) + executed),
    })
    .eq("id", member.id);

  // Send Telegram summary if actions taken and no direct notify already sent
  if (executed > 0 && !notified && BOT_TOKEN && CHAT_ID) {
    await sendTelegram(
      `[${member.name} · ${member.role}]\n${summary}\n\n✓ ${executed} action${executed !== 1 ? "s" : ""} taken`
    );
  }

  return `${member.name}: ${executed} action(s) — ${summary.slice(0, 80)}`;
}

// ─────────────────────────────────────────────────────────────
// MAIN
// ─────────────────────────────────────────────────────────────

const serve = operatorServe();
serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, {
      headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, content-type" },
    });
  }

  if (!isServiceRoleCaller(req)) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 });
  }

  try {
    const uid = resolveOperatorUid(req);
    if (!uid) {
      return new Response(JSON.stringify({ error: "TELEGRAM_OPERATOR_USER_ID not set" }), { status: 500 });
    }
    const now = new Date();

    // Load all heartbeat-enabled council members
    const { data: allMembers, error: membersErr } = await supabase
      .from("councils")
      .select("id, name, role, class, specialty, notes, character_notes, karma, heartbeat_enabled, heartbeat_interval_hrs, last_heartbeat_at")
      .eq("user_id", uid)
      .eq("heartbeat_enabled", true);

    if (membersErr) throw membersErr;
    if (!allMembers?.length) {
      return new Response(JSON.stringify({ ok: true, message: "No heartbeat-enabled council members" }));
    }

    let body: any = {};
    try { body = await req.json(); } catch { /* no body */ }

    // Karma decay mode — apply weekly decay to inactive members (unchanged
    // by the digest-only redesign; this is the only automatic karma mover
    // left now that the default path never calls executeActions).
    if (body.karma_decay === true) {
      const sevenDaysAgo = new Date(now.getTime() - 7 * 86400000).toISOString();
      const inactive = (allMembers as any[]).filter((m: any) =>
        m.last_heartbeat_at && new Date(m.last_heartbeat_at) < new Date(sevenDaysAgo)
      );
      for (const m of inactive) {
        const decayed = Math.max(0, Math.floor((m.karma ?? 0) * 0.95));
        if (decayed < (m.karma ?? 0)) {
          await supabase.from("councils").update({ karma: decayed }).eq("id", m.id);
        }
      }
      return new Response(JSON.stringify({ ok: true, decay_applied: inactive.length }), { headers: { "Content-Type": "application/json" } });
    }

    // Legacy per-member path: real actions, karma, memory. Only reachable
    // with an explicit {"force_individual": true} body — the
    // mavis-council-individual-daily cron is the sole automatic caller,
    // once/day, and sends "force": true alongside it (see top-of-file note).
    if (body.force_individual === true) {
      const forceAll = body.force === true;
      const dueMembers = forceAll
        ? allMembers
        : (allMembers as any[])
            .filter((m: any) => {
              if (!m.last_heartbeat_at) return true;
              const intervalMs = (m.heartbeat_interval_hrs ?? 4) * 60 * 60 * 1000;
              return now.getTime() - new Date(m.last_heartbeat_at).getTime() >= intervalMs;
            })
            .sort((a: any, b: any) => {
              const aTime = a.last_heartbeat_at ? new Date(a.last_heartbeat_at).getTime() : -Infinity;
              const bTime = b.last_heartbeat_at ? new Date(b.last_heartbeat_at).getTime() : -Infinity;
              return aTime - bTime;
            });

      if (!dueMembers.length) {
        return new Response(JSON.stringify({ ok: true, message: "No members due for heartbeat", total: allMembers.length }));
      }

      const context = await loadContext(uid);
      const results = await Promise.allSettled(
        dueMembers.map((m: any) => runMemberHeartbeat(m, uid, context))
      );
      const summaries = results.map((r, i) =>
        r.status === "fulfilled" ? r.value : `${dueMembers[i].name}: ERROR — ${(r as any).reason?.message ?? "unknown"}`
      );
      console.log("[council-heartbeat] force_individual run complete:", summaries);
      return new Response(JSON.stringify({
        ok: true,
        mode: "force_individual",
        ran: dueMembers.length,
        results: summaries,
      }), { headers: { "Content-Type": "application/json" } });
    }

    // ── Digest path — what the cron actually calls ────────────────────
    // Cheap roster-level data only (no per-member LLM calls), one MAVIS
    // call, one Telegram message — same pattern as the already-shipped
    // /council command — except this one call may also propose real
    // actions, which get executed directly (see executeMavisActions).
    const sevenDaysAgo = new Date(now.getTime() - 7 * 86400000).toISOString();
    const [unreadRes, recentActivityRes] = await Promise.all([
      supabase.from("mavis_council_messages").select("to_member_id").eq("user_id", uid).eq("read", false),
      supabase.from("mavis_council_activity").select("council_member_id, actions_executed").eq("user_id", uid).gte("created_at", sevenDaysAgo),
    ]);

    const unreadByMember: Record<string, number> = {};
    for (const m of (unreadRes.data ?? []) as any[]) {
      unreadByMember[m.to_member_id] = (unreadByMember[m.to_member_id] ?? 0) + 1;
    }
    const actionsByMember: Record<string, number> = {};
    for (const a of (recentActivityRes.data ?? []) as any[]) {
      actionsByMember[a.council_member_id] = (actionsByMember[a.council_member_id] ?? 0) + Number(a.actions_executed ?? 0);
    }

    const memberBriefs = (allMembers as any[]).map((m: any) => {
      const lastHours = m.last_heartbeat_at ? Math.floor((now.getTime() - new Date(m.last_heartbeat_at).getTime()) / 3600000) : null;
      const lastStr = lastHours !== null ? `${lastHours}h ago` : "never";
      const unread = unreadByMember[m.id] ?? 0;
      const actions7d = actionsByMember[m.id] ?? 0;
      return `- ${m.name} (${m.role}${m.specialty ? `, specialty: ${m.specialty}` : ""}): karma ${m.karma ?? 0}, last active ${lastStr}, ${actions7d} action(s) in the last 7 days, ${unread} unread message(s) waiting for them.`;
    }).join("\n");

    const context = await loadContext(uid);

    const digestSystem = `You are MAVIS, running Calvin's scheduled council check-in — one consolidated voice standing in for every advisor speaking individually. Based on the roster data and Calvin's current state below, write 120-180 words covering: what's notable across the council right now (observations), how the council collectively reads Calvin's current state (assessment), and the single highest-priority thing worth his attention (analysis). Plain text, no headers or bullet points. Ground every claim in the real data given — karma, activity, unread backlogs, quests, tasks — never invent specifics not in the data.

You may ALSO take real action when the data clearly warrants it — this is a 12-hour check-in, not a hyperactive one, so default to zero or one action and never more than two. Use the exact :::ACTION{...}::: syntax, anywhere in your reply; params is always a nested object. Your prose above should stand on its own without the action blocks — they're parsed out before Calvin sees the digest, and he's told separately what you did.

:::ACTION{"type":"create_quest","params":{"title":"...","description":"...","type":"side|main|daily|epic","difficulty":"Easy|Normal|Hard|Extreme","xp_reward":100,"category":"..."}}:::
:::ACTION{"type":"create_task","params":{"title":"...","description":"...","type":"task|habit","recurrence":"once|daily|weekly","xp_reward":25,"priority":"low|medium|high|critical"}}:::
:::ACTION{"type":"create_note","params":{"title":"...","content":"Full markdown content...","tags":["tag1","tag2"]}}:::
:::ACTION{"type":"award_xp","params":{"amount":50,"reason":"..."}}:::  (use sparingly, max 100, only when clearly earned)
:::ACTION{"type":"council_notify","params":{"message":"Direct alert — 1-3 sentences max"}}:::  (only for something urgent enough to interrupt him separately from the digest itself)`;

    let rawDigest = "";
    try {
      rawDigest = (await aiComplete({ system: digestSystem, user: `Council roster:\n${memberBriefs}\n\nCalvin's current state:\n${context}` })).content;
    } catch (err) {
      console.error("[council-heartbeat] digest synthesis failed:", err);
    }

    const actions = rawDigest ? parseActions(rawDigest) : [];
    const digest = rawDigest ? stripActions(rawDigest) : "";
    const { executed, notified } = actions.length ? await executeMavisActions(actions, uid) : { executed: 0, notified: false };

    if (digest && BOT_TOKEN && CHAT_ID) {
      const suffix = executed > 0 && !notified ? `\n\n✓ ${executed} action${executed !== 1 ? "s" : ""} taken` : "";
      await sendTelegram(`[MAVIS · Council Digest]\n${digest}${suffix}`);
    }

    if (rawDigest) {
      await supabase.from("mavis_council_activity").insert({
        user_id:           uid,
        council_member_id: null,
        member_name:       "MAVIS",
        summary:           digest.slice(0, 1000),
        actions_taken:     actions,
        actions_executed:  executed,
        karma_delta:       0,
      });
    }

    // Mark every heartbeat-enabled member checked-in so none pile up as
    // "due". Individual member karma is untouched here — it only grows
    // via force_individual and decays via karma_decay; MAVIS's own actions
    // above aren't attributed to any one member's karma.
    await supabase.from("councils")
      .update({ last_heartbeat_at: now.toISOString() })
      .eq("user_id", uid)
      .eq("heartbeat_enabled", true);

    return new Response(JSON.stringify({
      ok: true,
      mode: "digest",
      members_covered: allMembers.length,
      digest_sent: Boolean(digest),
      actions_executed: executed,
    }), { headers: { "Content-Type": "application/json" } });

  } catch (err) {
    console.error("[council-heartbeat] Fatal error:", err);
    return new Response(
      JSON.stringify({ error: err instanceof Error ? err.message : String(err) }),
      { status: 500, headers: { "Content-Type": "application/json" } }
    );
  }
});
