// Live progression snapshot, read fresh from the database at the moment MAVIS is asked about the operator's numbers.
// MAVIS used to answer from whatever context it had been handed (truncated, stale, or missing) and said things like
// "your pathways are at 0". This is the one place that answers "where am I", compact enough to hand back to the model.
import { frontierSequence } from "./sefirot.ts";
import { loadPlayerState } from "./playerStateLoad.ts";

// deno-lint-ignore no-explicit-any
type Sb = any;
interface Row { id: string; name: string; category: string | null; tier: number | null; proficiency: number | null; unlocked: boolean | null; parent_skill_id: string | null; is_sovereign_trunk: boolean | null }

export async function buildProgressSummary(sb: Sb, userId: string) {
  const skills: Row[] = [];
  // (rows are read below)
  for (let from = 0; ; from += 1000) {
    const { data, error } = await sb.from("skills").select("id, name, category, tier, proficiency, unlocked, parent_skill_id, is_sovereign_trunk")
      .eq("user_id", userId).order("id").range(from, from + 999);
    if (error) throw error;
    skills.push(...((data ?? []) as Row[]));
    if (!data || data.length < 1000) break;
  }
  const bey = skills.filter((s) => s.category === "Beyonder");
  const roots = bey.filter((s) => !s.parent_skill_id)
    .sort((a, b) => Number(!!b.is_sovereign_trunk) - Number(!!a.is_sovereign_trunk) || a.name.localeCompare(b.name));
  const label = (s: Row) => `Seq.${10 - Number(s.tier ?? 0)} ${s.name}`;
  const pathways = roots.map((root) => {
    const seqs = bey.filter((s) => s.parent_skill_id === root.id);
    // deno-lint-ignore no-explicit-any
    const now = frontierSequence(seqs as any) as Row | null;
    const banked = seqs.filter((s) => Number(s.proficiency ?? 0) > 0 && (!now || Number(s.tier ?? 0) > Number(now.tier ?? 0)))
      .sort((a, b) => Number(b.tier ?? 0) - Number(a.tier ?? 0))[0];
    return {
      pathway: root.name, id: root.id, trunk: !!root.is_sovereign_trunk,
      current: now ? `${label(now)} ${Number(now.proficiency ?? 0)}%` : "no sequence unlocked",
      ready_to_digest: !!now && Number(now.proficiency ?? 0) >= 100,
      banked_ahead: banked ? `${label(banked)} ${Number(banked.proficiency ?? 0)}%` : undefined,
    };
  });
  const general = skills.filter((s) => s.category !== "Beyonder" && !s.parent_skill_id)
    .sort((a, b) => Number(b.tier ?? 0) - Number(a.tier ?? 0) || Number(b.proficiency ?? 0) - Number(a.proficiency ?? 0))
    .slice(0, 40).map((s) => ({ skill: s.name, tier: s.tier, percent: Number(s.proficiency ?? 0) }));

  const [{ data: profile }, active, done] = await Promise.all([
    sb.from("profiles").select("level, rank, xp, xp_to_next_level, stat_str, stat_agi, stat_vit, stat_int, stat_wis, stat_cha, stat_lck").eq("id", userId).maybeSingle(),
    sb.from("quests").select("*", { count: "exact", head: true }).eq("user_id", userId).eq("status", "active"),
    sb.from("quests").select("*", { count: "exact", head: true }).eq("user_id", userId).eq("status", "completed"),
  ]);
  return {
    as_of: new Date().toISOString(),
    note: "Live from the database just now. Quote these numbers; never recall them from memory.",
    character: profile ? { level: profile.level, rank: profile.rank, xp: profile.xp, xp_to_next_level: profile.xp_to_next_level } : null,
    quests: { active: active?.count ?? null, completed: done?.count ?? null },
    beyonder_pathways: pathways,
    stats: profile ? { STR: profile.stat_str, AGI: profile.stat_agi, VIT: profile.stat_vit, INT: profile.stat_int, WIS: profile.stat_wis, CHA: profile.stat_cha, LCK: profile.stat_lck } : null,
    player_state: await loadPlayerState(sb, userId).catch(() => null),
    general_skills_by_tier: general,
  };
}
