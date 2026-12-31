// mavis-system-quests — the System issues the day's quests.
// Once a day (morning): (1) any System daily past its deadline is marked failed and, if penalties are on, costs one small
// "reset" quest (never XP, never stacked, softened to a lighter reset after three missed days running); (2) if no System
// daily is open, issues up to three from the skills nothing is training. Opt-outs live in
// profiles.notification_settings.system ({ daily, penalties, acting_pool }); nothing is issued during quiet hours (22:00-05:00 local).

import { operatorServe } from "../_shared/guard.ts";
import { createClient } from "npm:@supabase/supabase-js@2.49.4";
import { isServiceRoleCaller } from "../_shared/auth.ts";
import { loadNeglectedList } from "../_shared/skillCoverageLoad.ts";
import { proposeQuests } from "../_shared/neglectQuests.ts";
import {
  readSystemSettings, isQuietHour, asSystemDaily, penaltyQuest, resetQuest, missedDayStreak,
  SYSTEM_DAILY_CATEGORY, PENALTY_CATEGORY, MAX_PENALTY_STREAK, dayShape, goalDaily, lighten,
} from "../_shared/systemQuests.ts";
import { composioReady } from "../_shared/composio.ts";
import { calendarList } from "../_shared/googleViaComposio.ts";
import { nyDate, nyDayBounds } from "../_shared/system.ts";
import { quietTelegram } from "../_shared/quiet.ts";
quietTelegram();

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const json = (d: unknown, status = 200) => new Response(JSON.stringify(d), { status, headers: { "Content-Type": "application/json" } });

async function act(userId: string, type: string, params: Record<string, unknown>) {
  const res = await fetch(`${SUPABASE_URL}/functions/v1/mavis-actions`, {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${SERVICE_KEY}` },
    body: JSON.stringify({ userId, actions: [{ type, params }] }), signal: AbortSignal.timeout(90_000),
  });
  const body = await res.json().catch(() => ({}));
  const r = body?.results?.[0];
  if (!res.ok || r?.success === false) throw new Error(`${type}: ${r?.error ?? body?.error ?? `HTTP ${res.status}`}`);
  return r?.data ?? r;
}

async function telegram(text: string) {
  const token = Deno.env.get("TELEGRAM_BOT_TOKEN") ?? "";
  const chat = Deno.env.get("TELEGRAM_OPERATOR_CHAT_ID") ?? Deno.env.get("TELEGRAM_CHAT_ID") ?? "";
  if (!token || !chat) return;
  await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chat, text: text.slice(0, 3800) }), signal: AbortSignal.timeout(8000),
  }).catch(() => {});
}

/** Last night's sleep, today's calendar and the current goal. Anything unreadable is simply left out. */
async function readDay(sb: any, uid: string, now: Date) {
  const yesterday = nyDate(new Date(now.getTime() - 86_400_000));
  const [sleep, goals] = await Promise.all([
    sb.from("health_metrics").select("date,sleep_duration_minutes").eq("user_id", uid).gte("date", yesterday).gt("sleep_duration_minutes", 0).order("date", { ascending: false }).limit(1),
    sb.from("mavis_goals").select("objective").eq("user_id", uid).eq("status", "active").order("updated_at", { ascending: false }).limit(1),
  ]);
  let events = 0;
  try {
    if (await composioReady(uid, "googlecalendar")) {
      const [time_min, time_max] = nyDayBounds(now);
      events = (await calendarList(uid, { time_min, time_max })).count;
    }
  } catch (e) {
    console.warn("[mavis-system-quests] calendar", e instanceof Error ? e.message : e);
  }
  const minutes = sleep.data?.[0]?.sleep_duration_minutes;
  return { sleepHours: minutes ? Math.round(minutes / 6) / 10 : null, events, goal: (goals.data?.[0]?.objective as string | undefined) ?? null };
}

const serve = operatorServe();
serve(async (req) => {
  if (!isServiceRoleCaller(req)) return json({ error: "Unauthorized" }, 401);
  try {
    const sb = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });
    // { "dry_run": true } reports what would happen and writes nothing.
    const body = (await req.json().catch(() => ({}))) as { dry_run?: boolean; only?: string };
    const dry = body.dry_run === true;
    // { "only": "acting" } is the evening top-up: just the acting pool, so the dailies and penalties still run once a day.
    const onlyActing = body.only === "acting";
    let uid = Deno.env.get("TELEGRAM_OPERATOR_USER_ID") ?? null;
    if (!uid) {
      const { data } = await sb.from("quests").select("user_id").order("created_at", { ascending: false }).limit(1);
      uid = (data?.[0] as { user_id: string } | undefined)?.user_id ?? null;
    }
    if (!uid) return json({ error: "no operator found" }, 500);

    const { data: profile } = await sb.from("profiles").select("timezone, notification_settings").eq("id", uid).maybeSingle();
    const settings = readSystemSettings(profile?.notification_settings);
    if (!settings.daily) return json({ ok: true, skipped: "daily quests are switched off" });
    if (isQuietHour(profile?.timezone)) return json({ ok: true, skipped: "quiet hours" });

    const now = new Date();
    const lines: string[] = [];
    const out: Record<string, unknown> = { ok: true };

    // ── 1. Expire missed System dailies, and answer them with at most one small penalty ────────────────
    const { data: open } = onlyActing ? { data: [] } : await sb.from("quests").select("id, title, deadline").eq("user_id", uid).eq("category", SYSTEM_DAILY_CATEGORY).eq("status", "active");
    const missed = ((open ?? []) as Array<{ id: string; title: string; deadline: string | null }>).filter((q) => q.deadline && new Date(q.deadline) < now);
    if (missed.length > 0 && dry) out.would_expire = missed.map((q) => q.title);
    else if (missed.length > 0) {
      await sb.from("quests").update({ status: "failed", updated_at: now.toISOString() }).in("id", missed.map((q) => q.id)).eq("user_id", uid);
      out.expired = missed.length;
      if (settings.penalties) {
        const { data: openPenalty } = await sb.from("quests").select("id").eq("user_id", uid).eq("category", PENALTY_CATEGORY).eq("status", "active").limit(1);
        if ((openPenalty ?? []).length === 0) {
          const { data: failedRecent } = await sb.from("quests").select("updated_at").eq("user_id", uid).eq("category", SYSTEM_DAILY_CATEGORY).eq("status", "failed").gte("updated_at", new Date(now.getTime() - 8 * 86_400_000).toISOString());
          const streak = missedDayStreak(((failedRecent ?? []) as Array<{ updated_at: string }>).map((q) => q.updated_at), now) + 1; // today's batch counts too
          const gentle = streak > MAX_PENALTY_STREAK;
          const pq = gentle ? resetQuest(now) : penaltyQuest(missed.map((q) => q.title), now);
          const made = await act(uid, "create_quest", pq as unknown as Record<string, unknown>);
          if (!gentle && made?.quest_id) await sb.from("quests").update({ consequence_quest_id: made.quest_id }).eq("id", missed[0].id).eq("user_id", uid);
          out.penalty = gentle ? "reset (no penalty after several missed days)" : "issued";
          lines.push(gentle ? `Rough stretch. No penalty today, just a small reset: "${pq.title}".` : `You missed ${missed.length} daily quest${missed.length > 1 ? "s" : ""}. Penalty quest: "${pq.title}" (20 XP, no XP lost).`);
        }
      }
    }

    // ── 2. Issue today's set, only if none is open ─────────────────────────────────────────────────────
    const { count: stillOpen } = onlyActing ? { count: 1 } : await sb.from("quests").select("*", { count: "exact", head: true }).eq("user_id", uid).eq("category", SYSTEM_DAILY_CATEGORY).eq("status", "active");
    if (!onlyActing && (stillOpen ?? 0) === 0) {
      const day = await readDay(sb, uid, now);
      const shape = dayShape(day.sleepHours, day.events);
      const goal = day.goal && shape.count > 1 ? [goalDaily(day.goal, now)] : [];
      const training = proposeQuests(await loadNeglectedList(sb, uid, 21), shape.count - goal.length).map((q) => asSystemDaily(q, now));
      const drafts = [...goal, ...training].map((q) => (shape.easy ? lighten(q) : q));
      out.day = { sleep_hours: day.sleepHours, events: day.events, count: shape.count };
      if (drafts.length > 0 && dry) out.would_issue = drafts.map((d) => d.title);
      else if (drafts.length > 0) {
        const r = await act(uid, "create_quests_bulk", { quests: drafts });
        const created = (r?.created ?? []) as Array<{ title: string }>;
        out.issued = created.length;
        const ask = day.sleepHours === null ? "\n\nHow long did you sleep? Reply \"slept 7 hours\" and tomorrow adapts to it." : "";
        if (created.length > 0) lines.unshift(`Daily Quests have arrived:\n${created.map((c) => `• ${c.title}`).join("\n")}${shape.reason ? `\n\n${shape.reason}` : ""}${ask}`);
      } else out.issued = 0;
    } else if (!onlyActing) out.issued = 0;

    // ── 3. Acting quests: the System also assigns limb sequences to LIVE. It keeps a standing pool open (acting_pool, default
    // 10) and tops it up twice a day: focus limbs first, then whichever limb has gone longest without one. One open per
    // sequence, so they cannot pile up, and finishing one is what brings the next. The trunk is left alone. ────────────────
    if (settings.acting_pool > 0) {
      try {
        const r = await act(uid, "propose_acting_quests", { topup: true, dry_run: dry });
        if (dry) out.would_issue_acting = r?.would_create ?? [];
        else {
          const made = (r?.created ?? []) as Array<{ title: string }>;
          out.acting_issued = made.length;
          if (made.length > 0) lines.push(`Acting quests. Don't just log the sequence, live it:\n${made.map((c) => `• ${c.title}`).join("\n")}`);
        }
      } catch (e) {
        out.acting_error = e instanceof Error ? e.message : String(e);
      }
    }

    if (dry) return json({ ...out, dry_run: true });
    if (lines.length > 0) await telegram(`[System]\n${lines.join("\n\n")}`);
    return json({ ...out, notified: lines.length > 0 });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[mavis-system-quests]", msg);
    return json({ error: msg }, 500);
  }
});
