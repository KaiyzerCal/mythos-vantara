/** The System's morning ritual and weekly review. Pure, so the brief and the /system page say the same thing. */
export interface SysQuest { title: string; status: string; type?: string | null; category?: string | null; deadline?: string | null; updated_at?: string | null }
export interface SysEvent { event_type: string; xp_amount?: number | null; description?: string | null; created_at: string }
export interface SysSleep { date: string; sleep_duration_minutes?: number | null }
export interface SysCalendar { title: string; start: string }

const TZ = "America/New_York";
const DAY = 86_400_000;
export const nyDate = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: TZ });
export const isSunday = (d: Date) => d.toLocaleDateString("en-US", { timeZone: TZ, weekday: "short" }) === "Sun";
export const clock = (start: string) =>
  start.length === 10 ? "All day" : new Date(start).toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" });

// A deadline is stored as a date or a timestamp; a bare date lasts until the end of that day.
const due = (q: SysQuest) => (q.deadline ? Date.parse(q.deadline.length === 10 ? `${q.deadline}T23:59:59-05:00` : q.deadline) : Infinity);
const special = (q: SysQuest) => q.category === "Boss" || q.category === "Gate";
const major = (q: SysQuest) => q.type === "main" || q.type === "epic";
const active = (quests: SysQuest[]) => quests.filter((q) => q.status === "active");
const overdueOf = (quests: SysQuest[], now: Date) => active(quests).filter((q) => !special(q) && due(q) < now.getTime());

export function buildRitual(i: { now: Date; quests: SysQuest[]; events: SysEvent[]; sleep: SysSleep[]; calendar: SysCalendar[] }) {
  const t = i.now.getTime();
  const live = active(i.quests);
  const gate = live.filter((q) => special(q) && due(q) > t).sort((a, b) => due(a) - due(b))[0] ?? null;
  const overdue = overdueOf(i.quests, i.now);
  const quests = live.filter((q) => !special(q))
    .sort((a, b) => due(a) - due(b) || Number(major(b)) - Number(major(a)) || String(b.updated_at).localeCompare(String(a.updated_at)))
    .slice(0, 3);
  const last = [...i.sleep].filter((s) => s.sleep_duration_minutes).sort((a, b) => b.date.localeCompare(a.date))[0];
  const sleepHours = last && last.date >= nyDate(new Date(t - DAY)) ? Math.round((last.sleep_duration_minutes! / 60) * 10) / 10 : null;
  const idle = live.filter((q) => major(q) && q.updated_at && t - Date.parse(q.updated_at) > 7 * DAY)
    .sort((a, b) => String(a.updated_at).localeCompare(String(b.updated_at)))[0];
  const doneWeek = i.events.filter((e) => e.event_type === "quest_completed" && t - Date.parse(e.created_at) < 7 * DAY).length;

  const observation =
    sleepHours !== null && sleepHours < 6 ? `You slept ${sleepHours} hours. Take the smallest quest first and protect tonight.`
    : overdue.length ? `${overdue.length} quest${overdue.length > 1 ? "s are" : " is"} past due, starting with "${overdue[0].title}".`
    : gate && due(gate) - t < DAY ? `"${gate.title}" closes within a day.`
    : idle ? `"${idle.title}" has not moved in ${Math.floor((t - Date.parse(idle.updated_at!)) / DAY)} days.`
    : doneWeek ? `${doneWeek} quests cleared in the last seven days. Keep the run going.`
    : "Nothing cleared this week yet. One small quest restarts the run.";

  return { quests, gate, sleepHours, calendar: i.calendar.slice(0, 4), observation };
}

export function ritualText(r: ReturnType<typeof buildRitual>): string {
  return [
    "◼ THE SYSTEM — today",
    r.gate ? `Gate: ${r.gate.title}` : "Gate: none open",
    `Quests:\n${r.quests.length ? r.quests.map((q) => `• ${q.title}`).join("\n") : "• none active"}`,
    `Sleep: ${r.sleepHours === null ? "not logged" : `${r.sleepHours}h`}`,
    `Calendar: ${r.calendar.length ? r.calendar.map((c) => `${clock(c.start)} ${c.title}`).join("; ") : "nothing on the main calendar"}`,
    `Noticed: ${r.observation}`,
  ].join("\n");
}

export function buildWeek(i: { now: Date; quests: SysQuest[]; events: SysEvent[]; sleep: SysSleep[] }) {
  const t = i.now.getTime();
  const between = (from: number, to: number) => i.events.filter((e) => { const at = t - Date.parse(e.created_at); return at >= from * DAY && at < to * DAY; });
  const cleared = (rows: SysEvent[]) => rows.filter((e) => e.event_type === "quest_completed").length;
  const xp = (rows: SysEvent[]) => rows.reduce((n, e) => n + Math.max(0, e.xp_amount ?? 0), 0);
  const week = between(0, 7), before = between(7, 14);
  const overdue = overdueOf(i.quests, i.now);
  const gates = i.quests.filter((q) => special(q) && q.status === "completed" && q.updated_at && t - Date.parse(q.updated_at) < 7 * DAY);
  const skills = week.filter((e) => e.event_type === "skill_up").map((e) => String(e.description ?? "")).filter(Boolean);
  const nights = i.sleep.filter((s) => s.sleep_duration_minutes && s.date >= nyDate(new Date(t - 7 * DAY)));
  const sleepAvg = nights.length ? Math.round((nights.reduce((n, s) => n + s.sleep_duration_minutes!, 0) / nights.length / 60) * 10) / 10 : null;
  const main = active(i.quests).filter((q) => major(q) && !special(q))
    .sort((a, b) => due(a) - due(b) || String(b.updated_at).localeCompare(String(a.updated_at)))[0];
  const arc = overdue.length > 3 ? { name: "The Reckoning", goal: `Clear or drop the ${overdue.length} overdue quests before opening new ones.` }
    : main ? { name: "The Ascent", goal: `Move "${main.title}" forward every day.` }
    : { name: "A New Gate", goal: "Pick one main quest to carry the week." };
  return {
    cleared: cleared(week), clearedBefore: cleared(before), xp: xp(week), xpBefore: xp(before),
    gates: gates.map((q) => q.title), slipped: overdue.map((q) => q.title), skills, sleepAvg, arc,
  };
}

export function weekText(w: ReturnType<typeof buildWeek>): string {
  const list = (items: string[], max: number) => items.slice(0, max).map((s) => `• ${s}`).join("\n") + (items.length > max ? `\n• and ${items.length - max} more` : "");
  return [
    "◼ THE SYSTEM — weekly review",
    `Cleared ${w.cleared} quests (${w.clearedBefore} the week before), ${w.xp} XP (${w.xpBefore}).`,
    w.gates.length ? `Bosses and gates beaten:\n${list(w.gates, 5)}` : "No boss or gate beaten.",
    w.skills.length ? `Skills that grew:\n${list(w.skills, 5)}` : "No skill levelled up.",
    w.slipped.length ? `Slipped:\n${list(w.slipped, 5)}` : "Nothing overdue.",
    `Sleep average: ${w.sleepAvg === null ? "not logged" : `${w.sleepAvg}h`}`,
    `Next arc: ${w.arc.name}. ${w.arc.goal}`,
  ].join("\n");
}

/** Midnight to midnight in New York, as ISO instants, whatever the daylight saving offset is that day. */
export function nyDayBounds(now: Date): [string, string] {
  const day = nyDate(now);
  const offset = new Intl.DateTimeFormat("en-US", { timeZone: TZ, timeZoneName: "longOffset" })
    .formatToParts(now).find((p) => p.type === "timeZoneName")!.value.replace("GMT", "") || "+00:00";
  const start = new Date(`${day}T00:00:00${offset}`);
  return [start.toISOString(), new Date(start.getTime() + DAY).toISOString()];
}

export const DEBRIEF_HEADER = "◼ THE SYSTEM — debrief";
export const PATTERN_HEADER = "◼ THE SYSTEM — a pattern";

export function debriefText(open: SysQuest[], doneToday: number): string {
  return [
    DEBRIEF_HEADER,
    doneToday ? `${doneToday} quest${doneToday > 1 ? "s" : ""} already cleared today.` : "Nothing cleared yet today.",
    open.length ? `Still open:\n${open.map((q) => `• ${q.title}`).join("\n")}` : "No open quests.",
    "What got done? Answer in your own words, or send a voice note. Add how you slept or trained and anything for the journal.",
  ].join("\n");
}
