// MAVIS levels alongside the operator and unlocks more it may do on its own. The level is computed from real records,
// so it cannot be typed in. Unlocking never removes an approval: anything sent or put on the calendar still waits for a tap.

export interface MavisCounts { interactions: number; memories: number; actions: number; quests: number }

export const mavisXp = (c: MavisCounts) => c.interactions * 5 + c.memories * 2 + c.actions * 50 + c.quests * 10;
export const xpForLevel = (level: number) => 10 * level * level;
export const mavisLevel = (xp: number) => Math.floor(Math.sqrt(Math.max(0, xp) / 10));

export const ABILITIES = [
  { id: "gate_sense", name: "Gate Sense", mavis: 10, you: 10, does: "Offers a gate each morning from a skill that has gone quiet." },
  { id: "day_forge", name: "Day Forge", mavis: 30, you: 30, does: "Proposes calendar time for today's quests. You tap to add it." },
  { id: "inbox_scout", name: "Inbox Scout", mavis: 40, you: 45, does: "Drafts replies to unread mail each morning. You tap to send." },
  { id: "goal_scout", name: "Goal Scout", mavis: 55, you: 55, does: "Every Monday, searches the web for your top goal and brings back what helps." },
  { id: "gate_forger", name: "Gate Forger", mavis: 60, you: 60, does: "Opens a D-Rank Gate by itself when none is open." },
] as const;

export type AbilityId = (typeof ABILITIES)[number]["id"];

export interface Ascension { level: number; xp: number; nextAt: number; you: number; unlocked: AbilityId[] }

export function ascension(c: MavisCounts, you: number): Ascension {
  const xp = mavisXp(c);
  const level = mavisLevel(xp);
  return { level, xp, nextAt: xpForLevel(level + 1), you, unlocked: ABILITIES.filter((a) => level >= a.mavis && you >= a.you).map((a) => a.id) };
}

export const ascensionLine = (a: Ascension) =>
  `MAVIS LEVEL ${a.level} (${a.xp}/${a.nextAt} XP to next; operator level ${a.you}). Unlocked: ` +
  `${ABILITIES.filter((x) => a.unlocked.includes(x.id)).map((x) => `${x.name} (${x.does})`).join(" ") || "none"} Locked: ` +
  `${ABILITIES.filter((x) => !a.unlocked.includes(x.id)).map((x) => `${x.name} at MAVIS ${x.mavis} and operator ${x.you}`).join("; ") || "none"}.`;

/** `sb` is either the server or the browser client. */
export async function loadAscension(sb: any, userId: string): Promise<Ascension> {
  const count = (table: string) => sb.from(table).select("id", { count: "exact", head: true }).eq("user_id", userId);
  const [bond, memories, tasks, queued, quests, profile] = await Promise.all([
    sb.from("mavis_bond").select("interaction_count").eq("user_id", userId).maybeSingle(),
    count("mavis_memory"),
    count("mavis_tasks").eq("status", "completed"),
    count("mavis_action_queue").eq("status", "executed"),
    count("quests").eq("status", "completed"),
    sb.from("profiles").select("level").eq("id", userId).maybeSingle(),
  ]);
  const error = bond.error ?? memories.error ?? tasks.error ?? queued.error ?? quests.error ?? profile.error;
  if (error) throw new Error(error.message);
  return ascension({
    interactions: bond.data?.interaction_count ?? 0, memories: memories.count ?? 0,
    actions: (tasks.count ?? 0) + (queued.count ?? 0), quests: quests.count ?? 0,
  }, profile.data?.level ?? 1);
}
