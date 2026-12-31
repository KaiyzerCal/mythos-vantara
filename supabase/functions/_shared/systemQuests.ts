// The System issues the day's quests, and a missed daily costs a small penalty quest, never XP. Pure rules live here so
// they are tested; mavis-system-quests does the reading and writing.
import type { ProposedQuest } from "./neglectQuests.ts";

export interface SystemSettings { daily: boolean; penalties: boolean; acting_pool: number }
export const DEFAULT_SYSTEM_SETTINGS: SystemSettings = { daily: true, penalties: true, acting_pool: 10 };

/** Reads the opt-outs from profiles.notification_settings.system, defaulting to on. */
export function readSystemSettings(notificationSettings: unknown): SystemSettings {
  const s = (notificationSettings && typeof notificationSettings === "object" ? (notificationSettings as Record<string, unknown>).system : null) as Record<string, unknown> | null;
  return {
    daily: typeof s?.daily === "boolean" ? s.daily : DEFAULT_SYSTEM_SETTINGS.daily,
    penalties: typeof s?.penalties === "boolean" ? s.penalties : DEFAULT_SYSTEM_SETTINGS.penalties,
    // How many acting quests the System keeps open at once (0 turns them off). It tops the pool up every 12 hours, so the
    // board never holds more than this and finishing one is what brings the next. 32 = one per limb pathway.
    acting_pool: typeof s?.acting_pool === "number" && Number.isFinite(s.acting_pool)
      ? Math.max(0, Math.min(32, Math.floor(s.acting_pool))) : DEFAULT_SYSTEM_SETTINGS.acting_pool,
  };
}

export const SYSTEM_DAILY_CATEGORY = "System Daily";
export const PENALTY_CATEGORY = "Penalty";

/** Local hour (0-23) in the operator's timezone; falls back to UTC for a bad zone name. */
export function localHour(timeZone: string | null | undefined, now = new Date()): number {
  try {
    const h = new Intl.DateTimeFormat("en-US", { timeZone: timeZone || "UTC", hour: "numeric", hourCycle: "h23" }).format(now);
    return Number(h) % 24;
  } catch {
    return now.getUTCHours();
  }
}

/** No quests or penalties land while the operator should be asleep. */
export function isQuietHour(timeZone: string | null | undefined, now = new Date()): boolean {
  const h = localHour(timeZone, now);
  return h >= 22 || h < 5;
}

/** How heavy today's set should be, from last night's sleep and how full the calendar is. */
export function dayShape(sleepHours: number | null, events: number) {
  if (sleepHours !== null && sleepHours < 6) return { count: 1, easy: true, reason: `You slept ${sleepHours} hours, so today is one light quest.` };
  if (events >= 5) return { count: 2, easy: false, reason: `Your calendar has ${events} events, so today is two quests.` };
  if (sleepHours !== null && sleepHours < 7) return { count: 2, easy: false, reason: `You slept ${sleepHours} hours, so today is two quests.` };
  return { count: 3, easy: false, reason: sleepHours === null ? "" : `You slept ${sleepHours} hours. Full set today.` };
}

/** One daily that pushes the operator's current goal, so the day is not only skill drills. */
export function goalDaily(objective: string, now = new Date()) {
  const short = objective.trim().replace(/\s+/g, " ");
  return {
    title: `Move forward: ${short.length > 60 ? `${short.slice(0, 59)}…` : short}`,
    description: `[System] One concrete step on your goal: ${short}`,
    quest_type: "daily" as const,
    difficulty: "Normal" as const,
    category: SYSTEM_DAILY_CATEGORY,
    xp_reward: 100,
    completion_criteria: ["Pick the smallest next step", "Do it", "Write what comes after"],
    deadline: new Date(now.getTime() + 22 * 3_600_000).toISOString(),
  };
}

/** The light version of a daily, for a worn-down day. */
export function lighten<T extends { difficulty: string; completion_criteria: string[] }>(q: T) {
  return { ...q, difficulty: "Easy", completion_criteria: q.completion_criteria.map((c) => c.replace("20 focused minutes", "10 easy minutes")) };
}

/** A neglected-skill draft shaped as a System daily: due within the day, flagged with the System category. */
export function asSystemDaily(q: ProposedQuest, now = new Date()) {
  const { skill_id: _skill, ...rest } = q;
  return {
    ...rest,
    quest_type: "daily" as const,
    category: SYSTEM_DAILY_CATEGORY,
    description: `[System] ${rest.description}`,
    deadline: new Date(now.getTime() + 22 * 3_600_000).toISOString(),
  };
}

/** The penalty is deliberately small and useful: a reset, not a punishment. No XP is ever removed. */
export function penaltyQuest(failedTitles: string[], now = new Date()) {
  const what = failedTitles.slice(0, 3).join(", ");
  return {
    title: "Penalty: 20-minute reset",
    description: `[System] You missed: ${what}. Take 20 minutes to reset: clear one thing that is stuck and choose tomorrow's first action.`,
    quest_type: "daily",
    difficulty: "Easy",
    category: PENALTY_CATEGORY,
    xp_reward: 20,
    is_consequence: true,
    completion_criteria: ["Spend 20 minutes on one stuck thing", "Write tomorrow's first action"],
    deadline: new Date(now.getTime() + 24 * 3_600_000).toISOString(),
  };
}

/** After this many missed days in a row the System stops penalising and offers a lighter reset instead. */
export const MAX_PENALTY_STREAK = 3;

export function resetQuest(now = new Date()) {
  return {
    title: "Reset: restart small",
    description: "[System] A few hard days. No penalty today. Do one 10-minute thing that moves anything forward, then stop.",
    quest_type: "daily",
    difficulty: "Easy",
    category: SYSTEM_DAILY_CATEGORY,
    xp_reward: 20,
    completion_criteria: ["Do one 10-minute thing", "Stop when the time is up"],
    deadline: new Date(now.getTime() + 24 * 3_600_000).toISOString(),
  };
}

/** Distinct calendar days (UTC) among failed System dailies, counted back from yesterday as a consecutive streak. */
export function missedDayStreak(failedAt: string[], now = new Date()): number {
  const days = new Set(failedAt.map((d) => d.slice(0, 10)));
  let streak = 0;
  for (let i = 1; i <= 7; i++) {
    const d = new Date(now.getTime() - i * 86_400_000).toISOString().slice(0, 10);
    if (days.has(d)) streak++; else break;
  }
  return streak;
}
