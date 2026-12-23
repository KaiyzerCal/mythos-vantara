// Live progression snapshot, read fresh from the database at the moment MAVIS is asked about the operator's numbers.
// MAVIS used to answer from whatever context it had been handed (truncated, stale, or missing) and said things like
// "your pathways are at 0". This is the one place that answers "where am I", compact enough to hand back to the model.
import { frontierSequence } from "./sefirot.ts";
import { loadPlayerState } from "./playerStateLoad.ts";
import { describeLastAdvanced, parseAdvance, realTrainedDay } from "./progressTimes.ts";
import { holdAtNinetyNine, trunkSequenceUnlockedAt } from "./dwell.ts";

// deno-lint-ignore no-explicit-any
type Sb = any;
interface Row { id: string; name: string; last_trained_at?: string | null; category: string | null; tier: number | null; proficiency: number | null; unlocked: boolean | null; parent_skill_id: string | null; is_sovereign_trunk: boolean | null }

export async function buildProgressSummary(sb: Sb, userId: string) {
  const skills: Row[] = [];
  // (rows are read below)
  for (let from = 0; ; from += 1000) {
    const { data, error } = await sb.from("skills").select("id, name, category, tier, proficiency, unlocked, parent_skill_id, is_sovereign_trunk, last_trained_at")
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
    // Everything under this pathway: its sequences and their abilities. The latest real training date among them.
    const seqIds = new Set(seqs.map((q) => q.id));
    const group = [root, ...seqs, ...bey.filter((a) => a.parent_skill_id && seqIds.has(a.parent_skill_id))];
    const lastAdvanced = describeLastAdvanced(group.map((g) => g.last_trained_at), group.some((g) => Number(g.proficiency ?? 0) > 0));
    return {
      pathway: root.name, id: root.id, trunk: !!root.is_sovereign_trunk,
      last_advanced: lastAdvanced,
      current: now ? `${label(now)} ${Number(now.proficiency ?? 0)}%` : "no sequence unlocked",
      ready_to_digest: !!now && Number(now.proficiency ?? 0) >= 100,
      banked_ahead: banked ? `${label(banked)} ${Number(banked.proficiency ?? 0)}%` : undefined,
    };
  });
  // How long the trunk has been in its current sequence, and when it may finish (a sequence holds at 99% for its first 7 days).
  const trunkRoot = roots.find((r) => r.is_sovereign_trunk);
  if (trunkRoot) {
    const seqs = bey.filter((x) => x.parent_skill_id === trunkRoot.id);
    // deno-lint-ignore no-explicit-any
    const cur = frontierSequence(seqs as any) as Row | null;
    const entry: Record<string, unknown> | undefined = pathways.find((x) => x.id === trunkRoot.id);
    if (cur && entry) {
      const at = await trunkSequenceUnlockedAt(sb, userId, cur, seqs);
      if (at) {
        entry.days_in_sequence = Math.max(0, Math.floor((Date.now() - new Date(at).getTime()) / 86_400_000));
        const held = holdAtNinetyNine(100, at);
        if (held.heldUntil) entry.digesting_until = held.heldUntil;
      }
    }
  }
  const general = skills.filter((s) => s.category !== "Beyonder" && !s.parent_skill_id)
    .sort((a, b) => Number(b.tier ?? 0) - Number(a.tier ?? 0) || Number(b.proficiency ?? 0) - Number(a.proficiency ?? 0))
    .slice(0, 40).map((s) => ({ skill: s.name, tier: s.tier, percent: Number(s.proficiency ?? 0), last_trained: realTrainedDay(s.last_trained_at) ?? (Number(s.proficiency ?? 0) > 0 ? "date unknown" : "never") }));

  // Each gain the System logged recently, with when it happened. The database keeps only the latest gain per skill, but the
  // activity log has every one, so this is what answers "when did that pathway move?".
  const since = new Date(Date.now() - 14 * 86400_000).toISOString();
  const { data: logRows } = await sb.from("activity_log").select("description, created_at").eq("user_id", userId).eq("event_type", "skill_up")
    .gte("created_at", since).order("created_at", { ascending: false }).limit(300);
  const pathwayOf = new Map<string, string>();
  for (const root of roots) {
    const seqs = bey.filter((x) => x.parent_skill_id === root.id);
    const ids = new Set(seqs.map((q) => q.id));
    for (const x of [...seqs, ...bey.filter((a) => a.parent_skill_id && ids.has(a.parent_skill_id))]) pathwayOf.set(x.name, root.name);
  }
  const recentAdvances = ((logRows ?? []) as Array<{ description: string | null; created_at: string }>)
    .map((r) => { const a = parseAdvance(r.description); return a ? { at: r.created_at, skill: a.skill, pathway: pathwayOf.get(a.skill), from: a.from, to: a.to } : null; })
    .filter((x): x is NonNullable<typeof x> => !!x && x.to > x.from).slice(0, 40);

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
    dates_note: "last_advanced is the latest real date any skill in that pathway gained progress. Progress earned before Nov 23 has no real date, so it says date unknown; do not guess one. recent_advances lists the last 14 days of gains with their timestamps.",
    beyonder_pathways: pathways,
    recent_advances: recentAdvances,
    stats: profile ? { STR: profile.stat_str, AGI: profile.stat_agi, VIT: profile.stat_vit, INT: profile.stat_int, WIS: profile.stat_wis, CHA: profile.stat_cha, LCK: profile.stat_lck } : null,
    player_state: await loadPlayerState(sb, userId).catch((): null => null),
    general_skills_by_tier: general,
  };
}
