import { neglectedSkills, groupNeglected, type CoverageSkill, type CoverageQuest, type NeglectedSkill } from "./skillCoverage.ts";

// deno-lint-ignore no-explicit-any
async function pageAll<T>(sb: any, table: string, cols: string, userId: string): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await sb.from(table).select(cols).eq("user_id", userId).order("id").range(from, from + 999);
    if (error) throw new Error(`${table}: ${error.message}`);
    rows.push(...((data ?? []) as T[]));
    if (!data || data.length < 1000) break;
  }
  return rows;
}

/** The neglected skills themselves, with descriptions, most progress at risk first. Read-only; no embedding columns. */
// deno-lint-ignore no-explicit-any
export async function loadNeglectedList(sb: any, userId: string, idleDays = 21): Promise<NeglectedSkill[]> {
  const [skills, quests] = await Promise.all([
    pageAll<CoverageSkill>(sb, "skills", "id, name, category, tier, proficiency, unlocked, parent_skill_id, energy_type, last_trained_at, description", userId),
    pageAll<CoverageQuest>(sb, "quests", "id, status, linked_skill_ids", userId),
  ]);
  return neglectedSkills(skills, quests, { idleDays });
}

/** Reads skills and quests (no embedding columns) and returns the neglected skills, grouped. Read-only. */
// deno-lint-ignore no-explicit-any
export async function loadNeglected(sb: any, userId: string, idleDays = 21) {
  const [skills, quests] = await Promise.all([
    pageAll<CoverageSkill>(sb, "skills", "id, name, category, tier, proficiency, unlocked, parent_skill_id, energy_type, last_trained_at, updated_at", userId),
    pageAll<CoverageQuest>(sb, "quests", "id, status, linked_skill_ids", userId),
  ]);
  const list = neglectedSkills(skills, quests, { idleDays });
  return { idle_days: idleDays, total: list.length, groups: groupNeglected(list).map((g) => ({ group: g.group, count: g.skills.length, skills: g.skills.slice(0, 12).map((s) => `${s.name} (tier ${s.tier}, ${s.proficiency}%, ${s.days_idle === null ? "untracked" : s.days_idle + "d idle"})`) })) };
}
