import { useMemo } from "react";
import { Activity } from "lucide-react";
import { HudCard } from "@/components/SharedUI";
import { computeStates } from "../../supabase/functions/_shared/playerState";

// The states (Momentum, Comeback, Overextended) that change your XP right now. Computed in the browser with the same rules
// the backend applies when a quest is completed. Your stats are the stored ones further down this page.
export function PlayerStatusPanel({ quests }: { quests: Array<{ status: string; updated_at?: string | null; deadline?: string | null }> }) {
  const state = useMemo(() => {
    const day = (d: Date) => new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
    const now = new Date();
    const since = now.getTime() - 12 * 86_400_000;
    const completionDays = [...new Set(quests.filter((q) => q.status === "completed" && q.updated_at && new Date(q.updated_at).getTime() >= since).map((q) => day(new Date(q.updated_at as string))))];
    const overdueActive = quests.filter((q) => q.status === "active" && q.deadline && new Date(q.deadline).getTime() < now.getTime()).length;
    return computeStates({ completionDays, overdueActive, today: day(now) });
  }, [quests]);

  return (
    <HudCard>
      <div className="flex items-center gap-2 mb-3">
        <Activity size={12} className="text-primary" />
        <span className="text-xs font-mono uppercase tracking-widest text-primary">XP states</span>
        <span className="ml-auto text-[11px] font-mono text-muted-foreground">XP x{state.xp_multiplier}</span>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {state.states.length === 0
          ? <span className="text-[11px] font-mono text-muted-foreground">No active states. A 5-day streak earns Momentum.</span>
          : state.states.map((s) => (
              <span key={s.name} title={s.effect} className={`px-2 py-0.5 rounded border text-[11px] font-mono ${s.xp_multiplier >= 1 ? "border-neon-green/40 text-neon-green" : "border-amber-500/40 text-amber-400"}`}>
                {s.name} · {s.effect}
              </span>
            ))}
      </div>
    </HudCard>
  );
}
