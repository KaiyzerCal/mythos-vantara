import { useMemo } from "react";
import { Activity } from "lucide-react";
import { HudCard } from "@/components/SharedUI";
import { computeStats, computeStates, type StatSkill } from "../../supabase/functions/_shared/playerState";

const STAT_LABEL: Record<string, string> = { STR: "Strength", VIT: "Vitality", INT: "Intellect", CHA: "Charisma", SENSE: "Sense" };

// Stats from what you have trained, and the states (Momentum, Comeback, Overextended) that change your XP right now.
// Computed in the browser with the same rules the backend applies when a quest is completed.
export function PlayerStatusPanel({ skills, quests }: { skills: StatSkill[]; quests: Array<{ status: string; updated_at?: string | null; deadline?: string | null }> }) {
  const stats = useMemo(() => computeStats(skills), [skills]);
  const state = useMemo(() => {
    const day = (d: Date) => new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
    const now = new Date();
    const since = now.getTime() - 12 * 86_400_000;
    const completionDays = [...new Set(quests.filter((q) => q.status === "completed" && q.updated_at && new Date(q.updated_at).getTime() >= since).map((q) => day(new Date(q.updated_at as string))))];
    const overdueActive = quests.filter((q) => q.status === "active" && q.deadline && new Date(q.deadline).getTime() < now.getTime()).length;
    return computeStates({ completionDays, overdueActive, today: day(now) });
  }, [quests]);
  const max = Math.max(10, ...Object.values(stats));

  return (
    <HudCard>
      <div className="flex items-center gap-2 mb-3">
        <Activity size={12} className="text-primary" />
        <span className="text-xs font-mono uppercase tracking-widest text-primary">Player status</span>
        <span className="ml-auto text-[11px] font-mono text-muted-foreground">XP x{state.xp_multiplier}</span>
      </div>
      <div className="space-y-1.5">
        {Object.entries(stats).map(([k, v]) => (
          <div key={k} className="flex items-center gap-2 text-xs font-mono">
            <span className="w-20 text-muted-foreground">{STAT_LABEL[k] ?? k}</span>
            <div className="flex-1 h-1.5 rounded bg-muted overflow-hidden"><div className="h-full bg-primary" style={{ width: `${Math.min(100, (v / max) * 100)}%` }} /></div>
            <span className="w-8 text-right text-foreground">{v}</span>
          </div>
        ))}
      </div>
      <div className="mt-3 flex flex-wrap gap-1.5">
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
