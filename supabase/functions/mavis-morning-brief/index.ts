// MAVIS Morning Brief
// Fires at 06:00 UTC daily. Pushes a structured daily briefing to Telegram:
// calendar events, unread email, pending approvals, overdue quests, today's tasks,
// SR notes due, revenue delta, council alerts, pattern alerts, memory surfacing.
// Also callable via /brief Telegram command.

import { allyNudge, sundayCouncil } from "../_shared/social.ts";
import { unbackedNames } from "../_shared/truthCheck.ts";
import { buildRitual, buildWeek, clock, isSunday, nyDate, nyDayBounds, ritualText, weekText } from "../_shared/system.ts";
import { seasonCleared, seasonLine } from "../_shared/season.ts";
import { loadSystem } from "../_shared/systemLoad.ts";
import { followUpDrafts, offeredGate, weeklyPattern } from "../_shared/briefExtras.ts";
import { dayForge, gateForger, goalScout, inboxScout, levelUp } from "../_shared/abilities.ts";
import { operatorServe } from "../_shared/guard.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { isServiceRoleCaller, resolveOperatorUid } from "../_shared/auth.ts";
import { reembedRow } from "../_shared/reembedRow.ts";
import { composioReady, composioRun } from "../_shared/composio.ts";

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
);

const BOT_TOKEN        = Deno.env.get("TELEGRAM_BOT_TOKEN") ?? "";
const CHAT_ID          = Deno.env.get("TELEGRAM_OPERATOR_CHAT_ID") ?? "";

async function sendTelegram(text: string): Promise<void> {
  if (!BOT_TOKEN || !CHAT_ID) return;
  const payload = text.length > 4096 ? text.slice(0, 4056) + "\n…[truncated]" : text;
  await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: CHAT_ID, text: payload, parse_mode: "Markdown" }),
  }).catch(() => {});
}

async function refreshGoogleToken(config: Record<string, unknown>, provider: string): Promise<string> {
  if (typeof config.expires_at === "number" && config.expires_at > Date.now() / 1000 + 300) {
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
  if (!data.access_token) throw new Error(`Token refresh failed for ${provider}`);
  const newConfig = { ...config, access_token: data.access_token, expires_at: Math.floor(Date.now() / 1000) + (data.expires_in ?? 3600) };
  await supabase.from("mavis_user_integrations").update({ config: newConfig }).eq("provider", provider);
  return data.access_token as string;
}

// OpenJarvis-style TTS morning brief — sends an audio voice note to Telegram
// alongside the text brief. Falls back silently if OpenAI or Telegram fails.
async function sendTTSVoiceBrief(text: string): Promise<void> {
  const openaiKey = Deno.env.get("OPENAI_API") ?? Deno.env.get("OPENAI_API_KEY");
  if (!openaiKey || !BOT_TOKEN || !CHAT_ID) return;

  try {
    // Build a concise audio version (strip markdown symbols, cap at ~900 chars for a clean 60s clip)
    const audioText = text
      .replace(/[*_`#]/g, "")
      .replace(/\n{3,}/g, "\n\n")
      .replace(/→/g, "Next:")
      .replace(/⚡/g, "Alert:")
      .replace(/💡/g, "Memory:")
      .replace(/📸/g, "")
      .trim()
      .slice(0, 900);

    const ttsRes = await fetch("https://api.openai.com/v1/audio/speech", {
      method: "POST",
      headers: { "Authorization": `Bearer ${openaiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "tts-1",
        voice: "onyx",
        input: `Good morning. Here is your MAVIS morning brief.\n\n${audioText}`,
        response_format: "ogg",
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!ttsRes.ok) return;

    const audioBytes = new Uint8Array(await ttsRes.arrayBuffer());

    // Send via Telegram sendVoice (multipart/form-data)
    const form = new FormData();
    form.append("chat_id", String(CHAT_ID));
    form.append("voice", new Blob([audioBytes], { type: "audio/ogg" }), "brief.ogg");
    form.append("caption", "🎙️ MAVIS Morning Brief");

    await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendVoice`, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(30_000),
    }).catch(() => {});
  } catch { /* non-critical — text brief already sent */ }
}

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
    if (!uid) throw new Error("TELEGRAM_OPERATOR_USER_ID not set");
    const now = new Date();

    // Heartbeat: mark running
    supabase.from("mavis_function_health").upsert({
      function_name: "mavis-morning-brief",
      last_started_at: now.toISOString(),
      last_status: "running",
      run_count: 1,
      expected_interval_min: 1440,
      updated_at: now.toISOString(),
    }, { onConflict: "function_name" }).then(undefined, () => {});
    const todayIso = now.toISOString().slice(0, 10);
    const yesterdayIso = new Date(now.getTime() - 86400000).toISOString();

    const sevenDaysAgo = new Date(now.getTime() - 7 * 86400000).toISOString();
    const twoDaysAgo   = new Date(now.getTime() - 2 * 86400000).toISOString();

    // ── Google Calendar: today's events ──────────────────────────────────────
    let calendarEvents: Array<{ title: string; start: string; end: string }> = [];
    try {
      const { data: calInt } = await supabase
        .from("mavis_user_integrations").select("config")
        .eq("user_id", uid).eq("provider", "google_calendar").maybeSingle();
      if (calInt?.config) {
        const token = await refreshGoogleToken(calInt.config as Record<string, unknown>, "google_calendar");
        const [dayStart, dayEnd] = nyDayBounds(now);
        const calRes = await fetch(
          `https://www.googleapis.com/calendar/v3/calendars/primary/events?${new URLSearchParams({ timeMin: dayStart, timeMax: dayEnd, maxResults: "10", singleEvents: "true", orderBy: "startTime" })}`,
          { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) },
        );
        if (calRes.ok) {
          const calData = await calRes.json();
          calendarEvents = ((calData.items ?? []) as any[]).map((e: any) => ({
            title: String(e.summary ?? "(No title)"),
            start: String(e.start?.dateTime ?? e.start?.date ?? ""),
            end:   String(e.end?.dateTime   ?? e.end?.date   ?? ""),
          }));
        }
      }
    } catch { /* non-critical */ }

    // ── Gmail: unread count + top subjects ───────────────────────────────────
    let unreadCount  = 0;
    let topSubjects: string[] = [];
    try {
      const { data: gmailInt } = await supabase
        .from("mavis_user_integrations").select("config")
        .eq("user_id", uid).eq("provider", "gmail").maybeSingle();
      if (gmailInt?.config) {
        const token = await refreshGoogleToken(gmailInt.config as Record<string, unknown>, "gmail");
        const listRes = await fetch(
          "https://gmail.googleapis.com/gmail/v1/users/me/messages?q=is:unread%20in:inbox&maxResults=5",
          { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) },
        );
        if (listRes.ok) {
          const listData = await listRes.json();
          unreadCount = listData.resultSizeEstimate ?? (listData.messages?.length ?? 0);
          const msgIds = ((listData.messages ?? []) as any[]).slice(0, 3).map((m: any) => m.id as string);
          topSubjects = (await Promise.all(msgIds.map(async (id: string) => {
            const msgRes = await fetch(
              `https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject`,
              { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8_000) },
            );
            if (!msgRes.ok) return null;
            const msg = await msgRes.json();
            const headers = (msg.payload?.headers ?? []) as any[];
            const subj = headers.find((h: any) => h.name === "Subject")?.value ?? "(no subject)";
            const from = headers.find((h: any) => h.name === "From")?.value ?? "";
            const fromName = from.replace(/<[^>]+>/, "").trim().split(" ")[0] ?? from.slice(0, 20);
            return `${fromName}: ${subj.slice(0, 45)}`;
          }))).filter(Boolean) as string[];
        }
      }
    } catch { /* non-critical */ }

    // ── Same two lookups through Composio, when Google is authorized there and the direct path gave nothing ──
    if (calendarEvents.length === 0 && (await composioReady(uid, "googlecalendar"))) {
      try {
        const [dayStart, dayEnd] = nyDayBounds(now);
        const data = await composioRun(uid, "GOOGLECALENDAR_EVENTS_LIST", {
          calendarId: "primary", timeMin: dayStart, timeMax: dayEnd, singleEvents: true, orderBy: "startTime", maxResults: 10,
        });
        calendarEvents = ((data?.items ?? []) as any[]).map((e: any) => ({
          title: String(e.summary ?? "(No title)"),
          start: String(e.start?.dateTime ?? e.start?.date ?? ""),
          end:   String(e.end?.dateTime   ?? e.end?.date   ?? ""),
        }));
      } catch { /* non-critical */ }
    }
    if (unreadCount === 0 && topSubjects.length === 0 && (await composioReady(uid, "gmail"))) {
      try {
        const data = await composioRun(uid, "GMAIL_FETCH_EMAILS", {
          max_results: 5, label_ids: ["INBOX", "UNREAD"], verbose: true, include_payload: false,
        });
        const msgs = (data?.messages ?? []) as any[];
        unreadCount = data?.resultSizeEstimate ?? msgs.length;
        topSubjects = msgs.slice(0, 3).map((m: any) => {
          const sender = String(m.sender ?? "");
          const fromName = sender.replace(/<[^>]+>/, "").replace(/"/g, "").trim().split(" ")[0] || sender.slice(0, 20);
          return `${fromName}: ${String(m.subject ?? "(no subject)").slice(0, 45)}`;
        });
      } catch { /* non-critical */ }
    }

    const [
      approvalsRes, questsRes, tasksRes, srRes,
      revenueRes, expensesRes, councilRes, bondRes, goalsRes,
      tacitRes, stalledRes, streakRiskRes, revenueGapRes,
      crmFollowUpRes, openThreadsRes, stalledPipelinesRes,
    ] = await Promise.all([
      // Pending approvals
      supabase.from("mavis_tasks")
        .select("id, type, description, created_at")
        .eq("user_id", uid)
        .eq("status", "requires_confirmation")
        .order("created_at", { ascending: false })
        .limit(5),

      // Overdue quests
      supabase.from("quests")
        .select("title, deadline, type")
        .eq("user_id", uid)
        .eq("status", "active")
        .lt("deadline", todayIso)
        .not("deadline", "is", null)
        .limit(5),

      // Today's active tasks (habits due)
      supabase.from("tasks")
        .select("title, recurrence, streak, completed_count")
        .eq("user_id", uid)
        .eq("status", "active")
        .in("recurrence", ["daily", "weekly"])
        .limit(8),

      // Notes due for spaced repetition today
      supabase.from("mavis_notes")
        .select("title, review_interval_days")
        .eq("user_id", uid)
        .lte("next_review_at", now.toISOString())
        .not("tags", "cs", '["daily-log"]')
        .limit(3),

      // Revenue since yesterday
      supabase.from("mavis_revenue")
        .select("amount, source")
        .eq("user_id", uid)
        .gte("created_at", yesterdayIso),

      // Expenses since yesterday
      supabase.from("mavis_expenses")
        .select("amount, description")
        .eq("user_id", uid)
        .gte("expense_date", todayIso),

      // Council recent activity
      supabase.from("mavis_council_activity")
        .select("member_name, summary, actions_executed")
        .eq("user_id", uid)
        .gte("created_at", yesterdayIso)
        .order("created_at", { ascending: false })
        .limit(3),

      // Operator bond
      supabase.from("mavis_bond")
        .select("interaction_count, bond_level, trust_level")
        .eq("user_id", uid)
        .single(),

      // Active goals with quest_ids for progress calculation
      supabase.from("mavis_goals")
        .select("id, objective, status, quest_ids, decomposed")
        .eq("user_id", uid)
        .eq("status", "active")
        .order("created_at", { ascending: true })
        .limit(5),

      // Tacit preferences & hard rules for operator context
      supabase.from("mavis_tacit")
        .select("category, key, value")
        .eq("user_id", uid)
        .in("category", ["hard_rule", "preference"])
        .order("confidence", { ascending: false })
        .limit(8),

      // Pattern: quests idle 7+ days
      supabase.from("quests")
        .select("title")
        .eq("user_id", uid)
        .eq("status", "active")
        .lt("updated_at", sevenDaysAgo)
        .limit(5),

      // Pattern: habit streaks at risk (no activity 2+ days, streak > 2)
      supabase.from("tasks")
        .select("title, streak")
        .eq("user_id", uid)
        .eq("type", "habit")
        .gt("streak", 2)
        .lt("updated_at", twoDaysAgo)
        .limit(5),

      // Pattern: revenue gap (any revenue in last 7 days?)
      supabase.from("mavis_revenue")
        .select("id")
        .eq("user_id", uid)
        .gte("created_at", sevenDaysAgo)
        .limit(1),

      // CRM: contacts due for follow-up today or overdue
      supabase.from("contacts")
        .select("name, company, follow_up_date, pipeline_name, pipeline_stage, last_contact_at")
        .eq("user_id", uid)
        .not("follow_up_date", "is", null)
        .lte("follow_up_date", todayIso)
        .order("follow_up_date", { ascending: true })
        .limit(6),

      // Loose threads: open unresolved items
      supabase.from("loose_threads")
        .select("title, source, due_at, created_at")
        .eq("user_id", uid)
        .eq("status", "open")
        .order("due_at", { ascending: true, nullsFirst: false })
        .order("created_at", { ascending: true })
        .limit(8),

      // Pipeline stalls: contacts in a pipeline with no stage update in 7+ days
      supabase.from("contacts")
        .select("name, pipeline_name, pipeline_stage, pipeline_updated_at")
        .eq("user_id", uid)
        .not("pipeline_name", "is", null)
        .lt("pipeline_updated_at", sevenDaysAgo)
        .limit(5),
    ]);

    const approvals   = (approvalsRes.data ?? []) as any[];
    const overdue     = (questsRes.data ?? []) as any[];
    const tasks       = (tasksRes.data ?? []) as any[];
    const srNotes     = (srRes.data ?? []) as any[];
    const revenue     = (revenueRes.data ?? []) as any[];
    const expenses    = (expensesRes.data ?? []) as any[];
    const council     = (councilRes.data ?? []) as any[];
    const bond        = bondRes.data as any;
    const goals       = (goalsRes.data ?? []) as any[];
    const tacit       = (tacitRes.data ?? []) as any[];
    const stalled     = (stalledRes.data ?? []) as any[];
    const streakRisk  = (streakRiskRes.data ?? []) as any[];
    const revenueGap      = (revenueGapRes.data ?? []) as any[];
    const crmFollowUps    = (crmFollowUpRes.data ?? []) as any[];
    const openThreads     = (openThreadsRes.data ?? []) as any[];
    const stalledPipelines = (stalledPipelinesRes.data ?? []) as any[];

    const totalRevenue  = revenue.reduce((s: number, r: any) => s + Number(r.amount), 0);
    const totalExpenses = expenses.reduce((s: number, e: any) => s + Number(e.amount), 0);

    const dayName = now.toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" });
    const dateStr = now.toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });

    const sections: string[] = [
      `*MAVIS MORNING BRIEF*\n${dayName}, ${dateStr}`,
      "─────────────────────────",
    ];

    // Today's fight: the live boss (generated by mavis-fun-engine at 10:50 UTC, ahead of this brief) and any
    // status effects currently on the character. Never blocks the brief if either lookup fails.
    try {
      const [bossRes, fxRes] = await Promise.all([
        supabase.from("quests").select("title, difficulty, xp_reward, deadline, loot_rewards")
          .eq("user_id", uid).eq("status", "active").ilike("title", "Boss:%").limit(1),
        supabase.from("mavis_domain_effects").select("name, stat_modifiers, expires_at")
          .eq("user_id", uid).eq("is_active", true).eq("source", "mavis-auto"),
      ]);
      const fightLines: string[] = [];
      const bossRow: any = bossRes.data?.[0];
      if (bossRow) {
        const hrs = bossRow.deadline ? Math.round((Date.parse(bossRow.deadline) - Date.now()) / 3_600_000) : null;
        const loot = (Array.isArray(bossRow.loot_rewards) ? bossRow.loot_rewards : []).map((l: any) => l.itemName).filter(Boolean)[0];
        fightLines.push(`🐉 ${String(bossRow.title).replace(/^Boss:\s*/i, "")} — ${bossRow.difficulty}, ${bossRow.xp_reward} XP${loot ? ` + ${loot}` : ""}${hrs != null ? ` (${hrs <= 0 ? "overdue" : `${hrs}h left`})` : ""}`);
      }
      const live = ((fxRes.data ?? []) as any[]).filter((e) => !e.expires_at || Date.parse(e.expires_at) > Date.now());
      if (live.length) {
        fightLines.push(`🎭 ${live.map((e) => `${e.name} (${(e.stat_modifiers?.[0]?.value ?? 0) >= 0 ? "+" : ""}${e.stat_modifiers?.[0]?.value ?? 0}% ${e.stat_modifiers?.[0]?.label ?? ""})`).join(" · ")}`);
      }
      if (fightLines.length) sections.push(`⚔️ *TODAY'S FIGHT*\n${fightLines.join("\n")}`);
    } catch (e) {
      console.warn("[morning-brief] today's fight unavailable:", e instanceof Error ? e.message : e);
    }

    // Calendar events for today
    if (calendarEvents.length > 0) {
      const evLines = calendarEvents.map((e) => {
        if (!e.start) return `• ${e.title}`;
        const isAllDay = e.start.length === 10; // date-only string, no time
        const timeStr = isAllDay ? "All day" : clock(e.start);
        return `• ${timeStr} — ${e.title}`;
      });
      sections.push(`📅 *TODAY'S CALENDAR* (${calendarEvents.length})\n${evLines.join("\n")}`);
    }

    // Inbox
    if (unreadCount > 0) {
      const inboxLines = [`${unreadCount} unread`, ...topSubjects.map(s => `  · ${s}`)];
      sections.push(`📬 *INBOX*\n${inboxLines.join("\n")}\n→ Say "check my email" to see them`);
    }

    if (approvals.length > 0) {
      sections.push(`⚠️ *NEEDS YOUR APPROVAL* (${approvals.length})\n${approvals.map((t: any) =>
        `• [${t.type}] ${(t.description ?? "").slice(0, 60)}\n  ID: ${t.id.slice(0, 8)}`
      ).join("\n")}\n→ Use /approve [id] or /reject [id]`);
    }

    if (overdue.length > 0) {
      const todayMs = now.getTime();
      const critical: string[] = [];
      const flagged:  string[] = [];
      const normal:   string[] = [];
      for (const q of overdue as any[]) {
        const daysLate = Math.floor((todayMs - new Date(q.deadline + "T00:00:00Z").getTime()) / 86400000);
        const line = `• ${q.title} — was due ${q.deadline} (${daysLate}d late)`;
        if (daysLate > 7)       critical.push(line);
        else if (daysLate >= 2) flagged.push(line);
        else                    normal.push(line);
      }
      const overdueLines: string[] = [];
      if (critical.length) overdueLines.push(`⛔ CRITICAL (${critical.length}):\n${critical.join("\n")}`);
      if (flagged.length)  overdueLines.push(`⚠ FLAGGED (${flagged.length}):\n${flagged.join("\n")}`);
      if (normal.length)   overdueLines.push(normal.join("\n"));
      sections.push(`🗡️ *OVERDUE QUESTS* (${overdue.length})\n${overdueLines.join("\n")}`);
    }

    if (tasks.length > 0) {
      sections.push(`✅ *TODAY'S TASKS* (${tasks.length})\n${tasks.map((t: any) =>
        `• ${t.title}${t.streak > 0 ? ` 🔥${t.streak}` : ""}`
      ).join("\n")}`);
    }

    if (srNotes.length > 0) {
      sections.push(`🧠 *KNOWLEDGE REVIEW* (${srNotes.length} due)\n${srNotes.map((n: any) =>
        `• ${n.title} (every ${n.review_interval_days ?? 7}d)`
      ).join("\n")}\n→ Say "review my notes" to surface them`);
    }

    if (totalRevenue > 0 || totalExpenses > 0) {
      const net = totalRevenue - totalExpenses;
      const parts = [];
      if (totalRevenue > 0) parts.push(`+$${totalRevenue.toFixed(2)} revenue`);
      if (totalExpenses > 0) parts.push(`-$${totalExpenses.toFixed(2)} expenses`);
      parts.push(`net $${net.toFixed(2)}`);
      sections.push(`💰 *LAST 24H FINANCES*\n${parts.join(" · ")}`);
    }

    if (council.length > 0) {
      const totalActions = council.reduce((s: number, c: any) => s + Number(c.actions_executed ?? 0), 0);
      sections.push(`🏛️ *COUNCIL* (${totalActions} actions overnight)\n${council.map((c: any) =>
        `• ${c.member_name}: ${(c.summary ?? "").slice(0, 60)}`
      ).join("\n")}`);
    }

    if (bond) {
      sections.push(`🔗 *OPERATOR BOND*\nInteractions: ${bond.interaction_count} · Bond: ${bond.bond_level} · Trust: ${bond.trust_level}`);
    }

    // Goal progress — compute quest completion % for each active goal
    if (goals.length > 0) {
      const goalLines = await Promise.all(goals.map(async (g: any) => {
        const questIds = Array.isArray(g.quest_ids) ? g.quest_ids : [];
        let completedCount = 0;
        let totalCount     = questIds.length;
        if (totalCount > 0) {
          const { count } = await supabase
            .from("quests")
            .select("id", { count: "exact", head: true })
            .in("id", questIds)
            .eq("status", "completed");
          completedCount = count ?? 0;
        }
        const pct     = totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 0;
        const bar     = totalCount > 0 ? `${completedCount}/${totalCount} quests (${pct}%)` : (g.decomposed ? "decomposing..." : "queued");
        const urgency = pct < 25 && totalCount > 0 ? " ←" : "";
        return `• ${g.objective.slice(0, 65)} — ${bar}${urgency}`;
      }));
      sections.push(`🎯 *ACTIVE GOALS* (${goals.length})\n${goalLines.join("\n")}\n→ /goals for full detail`);
    }

    // ── Loose Threads (Pally-style) ─────────────────────────────
    if (openThreads.length > 0) {
      const threadLines = openThreads.map((t: any) => {
        const due = t.due_at ? ` ⏰ ${new Date(t.due_at).toLocaleDateString("en-US", { month: "short", day: "numeric" })}` : "";
        return `• ${t.title.slice(0, 70)}${due}`;
      });
      sections.push(`🧵 *OPEN THREADS* (${openThreads.length})\n${threadLines.join("\n")}\n→ Say "threads" to manage · "done [thread]" to close`);
    }

    // ── CRM Follow-ups ───────────────────────────────────────────
    if (crmFollowUps.length > 0) {
      const followUpLines = crmFollowUps.map((c: any) => {
        const overdueDays = c.follow_up_date
          ? Math.round((Date.now() - new Date(c.follow_up_date).getTime()) / 86400000)
          : 0;
        const daysTag = overdueDays > 0 ? ` (${overdueDays}d overdue)` : " (today)";
        const company = c.company ? ` · ${c.company}` : "";
        const pipeline = c.pipeline_stage ? ` [${c.pipeline_name}: ${c.pipeline_stage}]` : "";
        return `• ${c.name}${company}${pipeline}${daysTag}`;
      });
      sections.push(`🤝 *CRM FOLLOW-UPS* (${crmFollowUps.length})\n${followUpLines.join("\n")}\n→ Say "reach out to [name]" to draft a message`);
    }

    // ── Pipeline Stalls ──────────────────────────────────────────
    if (stalledPipelines.length > 0) {
      const stallLines = stalledPipelines.map((c: any) => {
        const stalledDays = c.pipeline_updated_at
          ? Math.round((Date.now() - new Date(c.pipeline_updated_at).getTime()) / 86400000)
          : 0;
        return `• ${c.name} — ${c.pipeline_name} / ${c.pipeline_stage} (${stalledDays}d stalled)`;
      });
      sections.push(`📊 *PIPELINE STALLS* (${stalledPipelines.length})\n${stallLines.join("\n")}\n→ Say "advance [name] to [stage]" to update`);
    }

    // Pattern alerts
    const patternAlerts: string[] = [];
    if (stalled.length > 0) {
      patternAlerts.push(`${stalled.length} quest(s) idle 7+ days: ${stalled.slice(0, 3).map((q: any) => q.title).join(", ")}`);
    }
    if (streakRisk.length > 0) {
      patternAlerts.push(`${streakRisk.length} habit streak(s) at risk: ${streakRisk.slice(0, 3).map((t: any) => `${t.title} (${t.streak}d)`).join(", ")}`);
    }
    if (revenueGap.length === 0) {
      patternAlerts.push("No revenue logged in the past 7 days.");
    }
    if (patternAlerts.length > 0) {
      sections.push(`⚡ *PATTERN ALERTS*\n${patternAlerts.map(a => `• ${a}`).join("\n")}`);
    }

    // Operator context (hard rules + top preferences)
    const hardRules   = tacit.filter((t: any) => t.category === "hard_rule");
    const preferences = tacit.filter((t: any) => t.category === "preference");
    const tacitLines: string[] = [];
    if (hardRules.length > 0)   tacitLines.push(`Rules: ${hardRules.map((r: any) => r.value).join(" | ")}`);
    if (preferences.length > 0) tacitLines.push(`Prefs: ${preferences.slice(0, 4).map((r: any) => r.value).join(" | ")}`);
    if (tacitLines.length > 0) {
      sections.push(`📋 *STANDING ORDERS*\n${tacitLines.join("\n")}`);
    }

    if (sections.length === 2) {
      sections.push("✨ All clear. No pending items, no overdue quests, no SR reviews.\nHave a focused day.");
    }

    // ── Proactive memory surfacing ──────────────────────────────
    // Find a past note semantically related to the operator's current focus
    try {
      const openaiKey = Deno.env.get("OPENAI_API") ?? Deno.env.get("OPENAI_API_KEY");
      if (openaiKey) {
        // Build a query from active quest titles + goal objectives
        const focusTerms = [
          ...(questsRes.data ?? []).slice(0, 3).map((q: any) => q.title),
          ...(goalsRes.data ?? []).slice(0, 2).map((g: any) => g.objective),
        ].join(". ");

        if (focusTerms.trim().length > 10) {
          // Embed the focus context
          const embedRes = await fetch("https://api.openai.com/v1/embeddings", {
            method: "POST",
            headers: { "Authorization": `Bearer ${openaiKey}`, "Content-Type": "application/json" },
            body: JSON.stringify({ model: "text-embedding-3-small", input: focusTerms }),
          });
          const embedData = await embedRes.json();
          const embedding = embedData.data?.[0]?.embedding;

          if (embedding) {
            // Semantic search for the most relevant past note NOT from the last 7 days
            const weekAgo = new Date(now.getTime() - 7 * 86400000).toISOString();
            const { data: related } = await supabase.rpc("match_mavis_notes", {
              query_embedding: embedding,
              match_user_id: uid,
              match_threshold: 0.65,
              match_count: 3,
            });

            const surfaced = (related ?? []).filter((n: any) => n.created_at < weekAgo).slice(0, 1);
            if (surfaced.length > 0) {
              const note = surfaced[0];
              const daysAgo = Math.round((now.getTime() - new Date(note.created_at).getTime()) / 86400000);
              sections.push(
                `💡 *MEMORY SURFACED*\nRelevant to your current focus (${daysAgo}d ago):\n_"${note.title}"_\n${note.content?.slice(0, 180) ?? ""}…\n→ Open in Vault to review`
              );
            }
          }
        }
      }
    } catch { /* non-critical, skip on error */ }

    // What MAVIS said it saved in the last day but that is not anywhere.
    const unbacked = await unbackedNames(supabase, uid, new Date(now.getTime() - 86400000).toISOString()).catch(() => []);
    if (unbacked.length) {
      sections.push(`🔎 *CHECK THESE* (MAVIS said it saved them, I can't find them)\n${unbacked.map((n) => `• ${n.replace(/[*_`\[\]]/g, "")}`).join("\n")}`);
    }

    // What the interruption filter kept off the phone since the last brief.
    const { data: held } = await supabase.from("notification_log").select("body").eq("user_id", uid)
      .eq("type", "telegram_held").gte("sent_at", new Date(now.getTime() - 86400000).toISOString()).order("sent_at", { ascending: false }).limit(12);
    if (held?.length) {
      sections.push(`🔕 *HELD FOR YOU* (${held.length})\n${held.map((h: any) => `• ${String(h.body ?? "").replace(/[*_`\[\]]/g, "").split("\n").filter(Boolean).slice(0, 2).join(" ").slice(0, 160)}`).join("\n")}`);
    }

    // The one-screen ritual goes first as its own message; on Sundays the weekly review follows it.
    let system = "";
    const failed = (what: string) => (e: unknown) => console.warn(`[morning-brief] ${what} failed:`, e instanceof Error ? e.message : e);
    const mavis = await levelUp(supabase, uid).catch((e) => (failed("level")(e), null));
    const can = (id: string) => !!mavis?.unlocked.includes(id as never);
    const forged = can("gate_forger") && (await gateForger(supabase, uid, now).catch((e) => (failed("gate forger")(e), false)));
    let todays: ReturnType<typeof buildRitual>["quests"] = [];
    try {
      const data = await loadSystem(supabase, uid, now);
      const ritual = buildRitual({ now, ...data, calendar: calendarEvents });
      todays = ritual.quests;
      system = ritualText(ritual);
      const offered = forged ? null : await offeredGate(supabase, uid).catch(() => null);
      if (offered) system += `\nOffered gate: ${offered}`;
      const cleared = await seasonCleared(supabase, uid, now).catch(() => null);
      if (cleared !== null) system += `\n${seasonLine(now, cleared)}`;
      if (isSunday(now)) system += `\n\n${weekText(buildWeek({ now, ...data }))}`;
      // Quest titles are free text, so strip what Telegram would read as broken Markdown.
      await sendTelegram(system.replace(/[*_`\[\]]/g, ""));
    } catch (e) {
      console.warn("[morning-brief] system ritual unavailable:", e instanceof Error ? e.message : e);
    }

    const briefText = sections.join("\n\n");
    await sendTelegram(briefText);
    if (isSunday(now)) await weeklyPattern(supabase, uid, now).catch(failed("weekly pattern"));
    if (isSunday(now)) await sundayCouncil(supabase, uid, now).catch(failed("council"));
    // Twice a week, so one quiet bond does not become a daily nag.
    if ([1, 5].includes(new Date(`${nyDate(now)}T12:00:00Z`).getUTCDay())) await allyNudge(supabase, uid, now).catch(failed("ally nudge"));
    await followUpDrafts(supabase, uid, now).catch(failed("follow-up drafts"));
    if (can("day_forge")) await dayForge(supabase, uid, now, todays).catch(failed("day forge"));
    if (can("inbox_scout")) await inboxScout(supabase, uid).catch(failed("inbox scout"));
    if (can("goal_scout") && new Date(`${nyDate(now)}T12:00:00Z`).getUTCDay() === 1) await goalScout(supabase, uid).catch(failed("goal scout"));
    // Fire-and-forget TTS voice note (OpenJarvis pattern — brief as spoken audio)
    sendTTSVoiceBrief(briefText);

    // Store brief in DB for in-app display
    try {
      const sectionsData: Record<string, unknown> = {
        pending_approvals: approvals.length,
        calendar: calendarEvents.slice(0, 6).map((e) => ({ title: e.title, start: e.start })),
        system,
        overdue_quests: overdue.length,
        tasks_today: tasks.slice(0, 5).map((t: any) => t.title),
        sr_notes_due: srNotes.length,
        revenue_24h: totalRevenue,
        expenses_24h: totalExpenses,
        net_24h: totalRevenue - totalExpenses,
        council_actions: council.reduce((s: number, c: any) => s + Number(c.actions_executed ?? 0), 0),
        stalled_quests: stalled.length,
        streak_risks: streakRisk.length,
        revenue_gap_7d: revenueGap.length === 0,
      };
      const { data: briefRow } = await supabase.from("mavis_daily_briefs").upsert({
        user_id: uid,
        brief_date: todayIso,
        brief_text: briefText,
        sections: sectionsData,
      }, { onConflict: "user_id,brief_date" }).select("id").single();
      const briefRowId = briefRow?.id;
      if (briefRowId) reembedRow(supabase, "mavis_daily_briefs", String(briefRowId), uid);
    } catch { /* non-critical — Telegram already sent */ }

    // ── Push summary to mavis_insights for in-app Notifications page ─────────
    // OpenHuman morning briefing pattern: brief is delivered both to external
    // channel (Telegram) and persisted as an in-app notification/insight.
    try {
      const alertCount = patternAlerts.length + overdue.length + approvals.length;
      const severity = alertCount > 3 ? "warning" : alertCount > 0 ? "info" : "info";
      const { data: insightRow } = await supabase.from("mavis_insights").insert({
        user_id: uid,
        title: `Morning Brief — ${new Date().toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric" })}`,
        content: briefText.slice(0, 2000),
        category: "morning_brief",
        severity,
        source: "morning_brief",
      }).select("id").single();
      const insightRowId = insightRow?.id;
      if (insightRowId) reembedRow(supabase, "mavis_insights", String(insightRowId), uid);
    } catch { /* non-critical */ }

    // Heartbeat: mark ok
    supabase.from("mavis_function_health").upsert({
      function_name: "mavis-morning-brief",
      last_completed_at: new Date().toISOString(),
      last_status: "ok",
      last_error: null,
      run_count: 1,
      expected_interval_min: 1440,
      updated_at: new Date().toISOString(),
    }, { onConflict: "function_name" }).then(undefined, () => {});

    return new Response(
      JSON.stringify({ ok: true, sections: sections.length - 2 }),
      { headers: { "Content-Type": "application/json" } },
    );

  } catch (err) {
    const _errMsg = err instanceof Error ? err.message : String(err);
    console.error("[mavis-morning-brief]", _errMsg);
    supabase.from("mavis_function_health").upsert({
      function_name: "mavis-morning-brief",
      last_completed_at: new Date().toISOString(),
      last_status: "error",
      last_error: _errMsg.slice(0, 500),
      run_count: 1,
      error_count: 1,
      expected_interval_min: 1440,
      updated_at: new Date().toISOString(),
    }, { onConflict: "function_name" }).then(undefined, () => {});
    return new Response(
      JSON.stringify({ error: _errMsg }),
      { status: 500, headers: { "Content-Type": "application/json" } },
    );
  }
});
