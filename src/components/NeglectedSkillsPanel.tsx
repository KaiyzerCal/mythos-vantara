import { useMemo, useState } from "react";
import { ChevronRight, Hourglass, Loader2, Wand2 } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { HudCard } from "@/components/SharedUI";
import { proposeQuest, proposeQuests, practiceFor, type ProposedQuest } from "../../supabase/functions/_shared/neglectQuests";
import { neglectedSkills, groupNeglected, type CoverageSkill, type CoverageQuest, type NeglectedSkill } from "../../supabase/functions/_shared/skillCoverage";

// Skills with no open quest and no recent progress, so none get forgotten among the many. Same rule as the weekly
// Telegram nudge and MAVIS's get_skill_coverage read.
export function NeglectedSkillsPanel({ skills, quests, onCreated }: { skills: CoverageSkill[]; quests: CoverageQuest[]; onCreated?: () => void }) {
  const [open, setOpen] = useState(false);
  const list = useMemo(() => neglectedSkills(skills, quests, { idleDays: 21 }), [skills, quests]);
  const groups = useMemo(() => groupNeglected(list), [list]);
  const [proposals, setProposals] = useState<ProposedQuest[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [creating, setCreating] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const propose = () => {
    const p = proposeQuests(list, 10);
    setProposals(p);
    setPicked(new Set(p.map((q) => q.skill_id)));
  };

  // Everything goes through the same bulk action MAVIS uses, so linking, trunk anchoring and duplicate checks behave the same.
  const send = async (chosen: Array<Record<string, unknown>>) => {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.access_token) throw new Error("Not signed in");
    const { data, error } = await supabase.functions.invoke("mavis-actions", {
      body: { actions: [{ type: "create_quests_bulk", params: { quests: chosen } }] },
      headers: { Authorization: `Bearer ${session.access_token}` },
    });
    if (error) throw error;
    const r = data?.results?.[0];
    if (r?.success === false) throw new Error(r.error || "Could not create the quests");
    return { made: (r?.data?.created?.length ?? chosen.length) as number, deduped: (r?.data?.deduped?.length ?? 0) as number };
  };

  const createPicked = async () => {
    const chosen = (proposals ?? []).filter((q) => picked.has(q.skill_id)).map(({ skill_id: _id, ...quest }) => quest);
    if (chosen.length === 0) return;
    setCreating(true);
    try {
      const { made, deduped } = await send(chosen);
      toast.success(`Created ${made} quest${made === 1 ? "" : "s"}${deduped ? `, ${deduped} already existed` : ""}`);
      setProposals(null);
      onCreated?.();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not create the quests");
    } finally {
      setCreating(false);
    }
  };

  // Train skill: one tap makes a doable quest for this one skill, from its real-world practice line.
  const trainOne = async (skill: NeglectedSkill) => {
    const { skill_id: _id, ...quest } = proposeQuest(skill);
    setCreating(true);
    try {
      const { made, deduped } = await send([quest]);
      toast.success(deduped && !made ? "That quest already exists" : `Quest created: ${quest.title}`);
      setSelectedId(null);
      onCreated?.();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not create the quest");
    } finally {
      setCreating(false);
    }
  };
  const selected = selectedId ? list.find((x) => x.id === selectedId) ?? null : null;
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
              <p className="text-xs font-mono text-muted-foreground">No open quest trains these, and none has moved in 21+ days.</p>
              {proposals === null ? (
                <button onClick={propose} className="inline-flex items-center gap-1 px-2 py-1 text-xs font-mono rounded border border-amber-500/40 text-amber-400 hover:bg-amber-500/10">
                  <Wand2 size={12} /> Propose quests for the top {Math.min(10, total)}
                </button>
              ) : (
                <div className="rounded border border-amber-500/30 p-2 space-y-1.5">
                  {proposals.map((q) => (
                    <label key={q.skill_id} className="flex items-start gap-2 text-xs font-mono cursor-pointer">
                      <input type="checkbox" className="mt-0.5" checked={picked.has(q.skill_id)} onChange={(e) => setPicked((prev) => { const n = new Set(prev); if (e.target.checked) n.add(q.skill_id); else n.delete(q.skill_id); return n; })} />
                      <span><span className="text-foreground">{q.title}</span><span className="text-muted-foreground"> — {q.completion_criteria[0].replace("Do the practice: ", "")}</span></span>
                    </label>
                  ))}
                  <div className="flex gap-2 pt-1">
                    <button onClick={createPicked} disabled={creating || picked.size === 0} className="inline-flex items-center gap-1 px-2 py-1 text-xs font-mono rounded border border-primary/40 text-primary hover:bg-primary/10 disabled:opacity-50">
                      {creating ? <Loader2 size={12} className="animate-spin" /> : null} Create {picked.size} quest{picked.size === 1 ? "" : "s"}
                    </button>
                    <button onClick={() => setProposals(null)} disabled={creating} className="px-2 py-1 text-xs font-mono text-muted-foreground hover:text-foreground">Cancel</button>
                  </div>
                </div>
              )}
              {groups.map((g) => (
                <div key={g.group}>
                  <div className="text-xs font-mono text-foreground mb-1">{g.group} <span className="text-muted-foreground">({g.skills.length})</span></div>
                  <div className="flex flex-wrap gap-1.5">
                    {g.skills.slice(0, 14).map((s) => (
                      <button key={s.id} onClick={() => setSelectedId(selectedId === s.id ? null : s.id)} title={`Tier ${s.tier}, ${s.proficiency}%. Tap to train it`}
                        className={`px-2 py-0.5 text-[11px] font-mono rounded border transition-colors ${selectedId === s.id ? "border-amber-400 text-amber-300 bg-amber-500/10" : "border-amber-500/30 text-muted-foreground hover:border-amber-400/60 hover:text-foreground"}`}>
                        {s.name} · {s.proficiency}%{s.days_idle !== null ? ` · ${s.days_idle}d` : ""}
                      </button>
                    ))}
                    {g.skills.length > 14 && <span className="text-[11px] font-mono text-muted-foreground">+{g.skills.length - 14} more</span>}
                  </div>
                </div>
              ))}
              {selected && (
                <div className="rounded border border-amber-400/40 p-3 space-y-2">
                  <div className="text-xs font-mono text-foreground">{selected.name} <span className="text-muted-foreground">· {selected.group} · Tier {selected.tier} · {selected.proficiency}%{selected.days_idle !== null ? ` · ${selected.days_idle} days idle` : ""}</span></div>
                  <p className="text-xs font-mono text-muted-foreground">Trains by: {practiceFor(selected)}</p>
                  <div className="flex gap-2">
                    <button onClick={() => void trainOne(selected)} disabled={creating} className="inline-flex items-center gap-1 px-2 py-1 text-xs font-mono rounded border border-primary/40 text-primary hover:bg-primary/10 disabled:opacity-50">
                      {creating ? <Loader2 size={12} className="animate-spin" /> : <Wand2 size={12} />} Train skill
                    </button>
                    <button onClick={() => setSelectedId(null)} disabled={creating} className="px-2 py-1 text-xs font-mono text-muted-foreground hover:text-foreground">Close</button>
                  </div>
                </div>
              )}
            </div>
      )}
    </HudCard>
  );
}
