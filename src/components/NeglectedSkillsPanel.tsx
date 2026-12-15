import { useMemo, useState } from "react";
import { ChevronRight, Hourglass } from "lucide-react";
import { HudCard } from "@/components/SharedUI";
import { neglectedSkills, groupNeglected, type CoverageSkill, type CoverageQuest } from "../../supabase/functions/_shared/skillCoverage";

// Skills with no open quest and no recent progress, so none get forgotten among the many. Same rule as the weekly
// Telegram nudge and MAVIS's get_skill_coverage read.
export function NeglectedSkillsPanel({ skills, quests }: { skills: CoverageSkill[]; quests: CoverageQuest[] }) {
  const [open, setOpen] = useState(false);
  const groups = useMemo(() => groupNeglected(neglectedSkills(skills, quests, { idleDays: 30 })), [skills, quests]);
  const total = groups.reduce((n, g) => n + g.skills.length, 0);
  if (skills.length === 0) return null;
  return (
    <HudCard className="border-amber-500/20 bg-amber-500/5">
      <button onClick={() => setOpen((v) => !v)} className="w-full flex items-center justify-between">
        <span className="flex items-center gap-2">
          <Hourglass size={12} className="text-amber-400" />
          <span className="text-xs font-mono text-amber-400 uppercase tracking-widest">Neglected skills</span>
          <span className="text-xs font-mono text-muted-foreground">({total})</span>
        </span>
        <ChevronRight size={12} className={`text-muted-foreground transition-transform ${open ? "rotate-90" : ""}`} />
      </button>
      {open && (
        total === 0
          ? <p className="text-xs font-mono text-muted-foreground text-center py-2">Every skill has an open quest or recent progress.</p>
          : <div className="mt-3 space-y-3">
              <p className="text-xs font-mono text-muted-foreground">No open quest trains these, and none has moved in 30+ days. Ask MAVIS to "create quests for my neglected skills".</p>
              {groups.map((g) => (
                <div key={g.group}>
                  <div className="text-xs font-mono text-foreground mb-1">{g.group} <span className="text-muted-foreground">({g.skills.length})</span></div>
                  <div className="flex flex-wrap gap-1.5">
                    {g.skills.slice(0, 14).map((s) => (
                      <span key={s.id} title={`Tier ${s.tier}, ${s.proficiency}%`} className="px-2 py-0.5 text-[11px] font-mono rounded border border-amber-500/30 text-muted-foreground">
                        {s.name} · {s.proficiency}%{s.days_idle !== null ? ` · ${s.days_idle}d` : ""}
                      </span>
                    ))}
                    {g.skills.length > 14 && <span className="text-[11px] font-mono text-muted-foreground">+{g.skills.length - 14} more</span>}
                  </div>
                </div>
              ))}
            </div>
      )}
    </HudCard>
  );
}
