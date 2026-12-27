// Monthly seasons: a theme, a final boss summoned by clearing quests, and a reward the operator names.
// Months are New York months. Pure, so the page and the morning message agree.
import { nyDate, nyDayBounds } from "./system.ts";

export const SEASON_TARGET = 100;
export const SEASON_XP = 700; // the most an Impossible quest may pay
export const SEASON_CP = 300;

const THEMES = [
  "The First Gate", "Iron Winter", "The Awakening", "Season of Storms", "The Ascent", "Trial of Flame",
  "The Long Hunt", "Siege of the Sun", "The Reforging", "Night of Shadows", "The Gathering", "The Last Stand",
];

export function seasonFor(now: Date) {
  const key = nyDate(now).slice(0, 7);
  const [year, month] = key.split("-").map(Number);
  const startsAt = nyDayBounds(new Date(Date.UTC(year, month - 1, 1, 16)))[0];
  const endsAt = nyDayBounds(new Date(Date.UTC(year, month, 1, 16)))[0];
  return {
    key, theme: THEMES[month - 1], startsAt, endsAt,
    daysLeft: Math.max(0, Math.ceil((Date.parse(endsAt) - now.getTime()) / 86_400_000)),
  };
}

export const seasonLine = (now: Date, cleared: number) => {
  const s = seasonFor(now);
  const boss = cleared >= SEASON_TARGET ? "the final boss can be summoned" : `${cleared}/${SEASON_TARGET} to the final boss`;
  return `Season: ${s.theme}, ${boss}, ${s.daysLeft} day${s.daysLeft === 1 ? "" : "s"} left`;
};

export async function seasonCleared(sb: any, userId: string, now: Date): Promise<number> {
  const s = seasonFor(now);
  const { count, error } = await sb.from("activity_log").select("id", { count: "exact", head: true })
    .eq("user_id", userId).eq("event_type", "quest_completed").gte("created_at", s.startsAt).lt("created_at", s.endsAt);
  if (error) throw new Error(error.message);
  return count ?? 0;
}
