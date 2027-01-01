// The home screen's daily loop: where you stand, the chapter you are in, today's quests with one tap each,
// and last night's sleep and today's training when the phone has not reported them.
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Check, Volume2, VolumeX } from "lucide-react";
import { toast } from "sonner";
import { supabase as _supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useAppData } from "@/contexts/AppDataContext";
import { HudCard, ProgressBar } from "@/components/SharedUI";
import { RANK_COLORS, type Rank } from "@/types/rpg";
import { bossFor, currentChapter, nextChapter } from "@/lib/saga";
import { isMuted, setMuted } from "@/lib/feel";
import { todaysQuests } from "@/lib/todayList";

const supabase = _supabase as any;
const chip = "min-h-11 flex-1 min-w-0 px-1 rounded-lg border border-primary/30 bg-primary/5 text-primary font-mono text-sm active:bg-primary/20 disabled:opacity-40";

export default function DailyLoop() {
  const { user } = useAuth() as any;
  const { profile, quests, completeQuest } = useAppData();
  const [busy, setBusy] = useState<string | null>(null);
  const [muted, setMute] = useState(isMuted());
  const [health, setHealth] = useState<{ sleep: boolean; training: boolean; phone: boolean } | null>(null);

  const loadHealth = useCallback(async () => {
    if (!user?.id) return;
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
    const { data, error } = await supabase.from("health_metrics").select("date,source,sleep_duration_minutes,raw_data")
      .eq("user_id", user.id).order("date", { ascending: false }).limit(30);
    if (error) return;
    const rows = (data ?? []) as { date: string; source: string; sleep_duration_minutes: number | null; raw_data: { workout_minutes?: number } | null }[];
    setHealth({
      sleep: rows.some((r) => r.date === today && r.sleep_duration_minutes),
      training: rows.some((r) => r.date === today && r.raw_data?.workout_minutes),
      phone: rows.some((r) => r.source === "phone"),
    });
  }, [user?.id]);
  useEffect(() => { loadHealth(); }, [loadHealth]);

  if (!profile) return null;
  const level = Number(profile.level);
  const chapter = currentChapter(level);
  const next = nextChapter(level);
  const boss = bossFor(chapter, quests);
  const today = todaysQuests(quests, new Date());

  async function finish(id: string) {
    setBusy(id);
    try { await completeQuest(id); } catch (e) { toast.error(e instanceof Error ? e.message : "That quest did not complete."); }
    setBusy(null);
  }

  async function log(metric_type: "sleep" | "workout_minutes", value: number) {
    setBusy(metric_type);
    const { data, error } = await supabase.functions.invoke("mavis-actions", { body: { actions: [{ type: "log_health_metric", params: { metric_type, value } }] } });
    const result = data?.results?.[0];
    if (error || result?.success === false) toast.error(result?.error ?? "That did not save. Try again.");
    else toast.success(result?.data?.xp_paid ? `Logged, +${result.data.xp_paid} XP` : "Logged");
    await loadHealth();
    setBusy(null);
  }

  return (
    <HudCard className="border-primary/40">
      <div className="flex items-center gap-3">
        <span className="text-4xl font-bold font-mono" style={{ color: RANK_COLORS[profile.rank as Rank] }}>{profile.rank}</span>
        <div className="flex-1 min-w-0">
          <div className="flex items-baseline justify-between gap-2 text-xs font-mono">
            <span className="text-foreground">Level {level}</span>
            <span className="text-muted-foreground truncate">{next ? `${next.rank} at level ${next.level}` : ""}</span>
          </div>
          <ProgressBar value={profile.xp} max={profile.xp_to_next_level} colorClass="bg-primary" height="sm" />
        </div>
        <button onClick={() => { setMuted(!muted); setMute(!muted); }} className="min-h-11 min-w-11 grid place-items-center text-muted-foreground" aria-label={muted ? "Turn reward sound on" : "Turn reward sound off"}>
          {muted ? <VolumeX size={16} /> : <Volume2 size={16} />}
        </button>
      </div>

      <Link to="/story" className="mt-3 block rounded-lg border border-border px-3 py-2">
        <span className="block text-xs font-mono text-primary">Chapter {chapter.rank}: {chapter.title}</span>
        <span className="block text-[11px] font-mono text-muted-foreground">
          {boss?.status === "completed" ? `${chapter.boss} has fallen` : boss ? `Fighting ${chapter.boss}` : `${chapter.boss} is waiting. Tap to face it.`}
        </span>
      </Link>

      <p className="mt-3 mb-2 text-xs font-mono uppercase tracking-widest text-primary">Today</p>
      {!today.length && <p className="text-sm text-muted-foreground">Nothing open. <Link to="/quests" className="underline">Add a quest</Link>.</p>}
      <div className="space-y-2">
        {today.map((q) => (
          <button key={q.id} disabled={!!busy} onClick={() => finish(q.id)} className="w-full min-h-12 flex items-center gap-3 text-left px-3 rounded-lg border border-border text-sm active:bg-primary/10 disabled:opacity-40">
            <span className="grid place-items-center w-6 h-6 rounded-full border border-primary/50 shrink-0">{busy === q.id && <Check size={14} className="text-primary" />}</span>
            <span className="flex-1 min-w-0 truncate">{q.title}</span>
            <span className="text-[11px] font-mono text-primary shrink-0">{q.xp_reward} XP</span>
          </button>
        ))}
      </div>

      {health && (!health.sleep || !health.training) && (
        <div className="mt-3 space-y-2">
          {!health.sleep && (
            <div className="flex items-center gap-1.5">
              <span className="w-14 shrink-0 text-[11px] font-mono text-muted-foreground">Sleep hrs</span>
              {[5, 6, 7, 8, 9].map((h) => <button key={h} disabled={!!busy} className={chip} onClick={() => log("sleep", h)}>{h}</button>)}
            </div>
          )}
          {!health.training && (
            <div className="flex items-center gap-1.5">
              <span className="w-14 shrink-0 text-[11px] font-mono text-muted-foreground">Trained</span>
              {[20, 45, 60, 90].map((m) => <button key={m} disabled={!!busy} className={chip} onClick={() => log("workout_minutes", m)}>{m}m</button>)}
            </div>
          )}
          {!health.phone && <Link to="/api-keys" className="block text-[11px] font-mono text-muted-foreground underline">Let your phone log this by itself</Link>}
        </div>
      )}
    </HudCard>
  );
}
