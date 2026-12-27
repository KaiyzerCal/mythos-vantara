// This month's season. The boss and reward are saved on the account; summoning turns the boss into a quest.
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { supabase as _supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { HudCard } from "@/components/SharedUI";
import { SEASON_CP, SEASON_TARGET, SEASON_XP, seasonCleared, seasonFor } from "../../supabase/functions/_shared/season";

const supabase = _supabase as any;
const input = "w-full bg-muted/30 border border-border rounded px-3 py-2 text-sm font-mono focus:outline-none";

export default function SeasonCard({ onSummon }: { onSummon: () => void }) {
  const { user } = useAuth() as any;
  const saved = user?.user_metadata?.season;
  const [season] = useState(() => seasonFor(new Date()));
  const [boss, setBoss] = useState<string>(saved?.key === season.key ? saved.boss : "");
  const [reward, setReward] = useState<string>(saved?.key === season.key ? saved.reward : "");
  const [cleared, setCleared] = useState<number | null>(null);
  const [quest, setQuest] = useState<{ status: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const tag = `Season ${season.key} final boss.`;

  const load = useCallback(async () => {
    if (!user?.id) return;
    try {
      setCleared(await seasonCleared(supabase, user.id, new Date()));
      const { data, error } = await supabase.from("quests").select("status").eq("user_id", user.id).like("description", `${tag}%`).limit(1);
      if (error) throw new Error(error.message);
      setQuest(data?.[0] ?? null);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not load the season");
    }
  }, [user?.id, tag]);
  useEffect(() => { void load(); }, [load]);

  async function save() {
    const { error } = await supabase.auth.updateUser({ data: { season: { key: season.key, boss: boss.trim(), reward: reward.trim() } } });
    if (error) toast.error(error.message);
    else toast.success("Season saved");
  }

  async function summon() {
    if (!boss.trim()) { toast.error("Name the boss first"); return; }
    setBusy(true);
    await save();
    const { error } = await supabase.from("quests").insert({
      user_id: user.id, title: `Boss: ${boss.trim().slice(0, 80)}`, description: `${tag} Reward: ${reward.trim() || "your choice"}`,
      type: "epic", status: "active", difficulty: "Impossible", category: "Boss", xp_reward: SEASON_XP, codex_points_reward: SEASON_CP,
      progress_current: 0, progress_target: 1, deadline: season.endsAt,
    });
    setBusy(false);
    if (error) toast.error(error.message);
    else { await load(); onSummon(); }
  }

  const ready = (cleared ?? 0) >= SEASON_TARGET;
  return (
    <HudCard>
      <div className="flex items-baseline justify-between gap-2">
        <p className="text-sm font-mono text-primary">{season.theme}</p>
        <p className="text-[10px] font-mono uppercase text-muted-foreground">{season.daysLeft} day{season.daysLeft === 1 ? "" : "s"} left</p>
      </div>
      <p className="text-xs font-mono text-muted-foreground mt-1">Season quests: {cleared ?? "…"} / {SEASON_TARGET}</p>
      <div className="h-1.5 rounded bg-muted/40 mt-1 overflow-hidden"><div className="h-full bg-primary" style={{ width: `${Math.min(100, ((cleared ?? 0) / SEASON_TARGET) * 100)}%` }} /></div>
      {quest ? (
        <p className="text-xs font-mono text-foreground mt-2">
          {quest.status === "completed" ? `Season cleared. Claim your reward${reward ? `: ${reward}` : ""}.` : "The final boss is waiting in Quests."}
        </p>
      ) : (
        <div className="space-y-2 mt-3">
          <input className={input} value={boss} onChange={(e) => setBoss(e.target.value)} placeholder="Final boss: the big thing to beat this month" />
          <input className={input} value={reward} onChange={(e) => setReward(e.target.value)} placeholder="Your reward for beating it" />
          <div className="flex gap-2">
            <button onClick={save} className="px-3 py-1.5 rounded border border-border text-xs font-mono">Save</button>
            <button onClick={summon} disabled={!ready || busy} className="ml-auto px-4 py-1.5 rounded bg-primary text-primary-foreground text-xs font-mono uppercase disabled:opacity-50">
              {ready ? `Summon boss · ${SEASON_XP} XP` : "Boss locked"}
            </button>
          </div>
        </div>
      )}
    </HudCard>
  );
}
