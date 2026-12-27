// One-tap logging: sleep, training, a person you reached out to and finished quests, without filling in a form.
import { useState } from "react";
import { Check, Zap } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useAppData } from "@/contexts/AppDataContext";
import { PageHeader, HudCard } from "@/components/SharedUI";

const SLEEP_HOURS = [5, 6, 7, 8, 9];
const TRAINING_MINUTES = [15, 30, 45, 60, 90];
const chip = "min-h-12 min-w-16 px-4 rounded-lg border border-primary/30 bg-primary/5 text-primary font-mono text-sm active:bg-primary/20 disabled:opacity-40";

export default function QuickLogPage() {
  const { allies, updateAlly, quests, completeQuest } = useAppData();
  const [busy, setBusy] = useState(false);
  const [reached, setReached] = useState<string[]>([]);

  const logHealth = async (metric_type: "sleep" | "workout_minutes", value: number, label: string) => {
    setBusy(true);
    const { data, error } = await supabase.functions.invoke("mavis-actions", {
      body: { actions: [{ type: "log_health_metric", params: { metric_type, value } }] },
    });
    const result = data?.results?.[0];
    if (error || result?.success === false) toast.error(result?.error ?? "That did not save. Try again.");
    else toast.success(result?.data?.xp_paid ? `${label} logged, +${result.data.xp_paid} XP` : `${label} logged`);
    setBusy(false);
  };

  const reachOut = async (ally: { id: string; name: string; affinity?: number | null }) => {
    setReached((r) => [...r, ally.id]);
    await updateAlly(ally.id, { affinity: Math.min(100, (ally.affinity ?? 0) + 3) });
    toast.success(`Logged: you reached out to ${ally.name}`);
  };

  const finish = async (id: string, title: string) => {
    setBusy(true);
    try {
      await completeQuest(id);
      toast.success(`Done: ${title}`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "That quest did not complete.");
    }
    setBusy(false);
  };

  const open = quests.filter((q) => q.status === "active")
    .sort((a, b) => Number(b.type === "daily") - Number(a.type === "daily")).slice(0, 8);
  // Longest since you touched them first.
  const people = [...allies].sort((a: any, b: any) => String(a.updated_at ?? "").localeCompare(String(b.updated_at ?? ""))).slice(0, 8);

  return (
    <div className="space-y-5">
      <PageHeader title="Quick log" subtitle="One tap each" icon={<Zap size={18} />} />
      <HudCard>
        <p className="text-xs font-mono uppercase tracking-widest text-primary mb-3">Sleep last night (hours)</p>
        <div className="flex flex-wrap gap-2">
          {SLEEP_HOURS.map((h) => <button key={h} disabled={busy} className={chip} onClick={() => logHealth("sleep", h, `${h} hours of sleep`)}>{h}</button>)}
        </div>
      </HudCard>
      <HudCard>
        <p className="text-xs font-mono uppercase tracking-widest text-primary mb-3">Training today (minutes)</p>
        <div className="flex flex-wrap gap-2">
          {TRAINING_MINUTES.map((m) => <button key={m} disabled={busy} className={chip} onClick={() => logHealth("workout_minutes", m, `${m} minutes of training`)}>{m}</button>)}
        </div>
      </HudCard>
      <HudCard>
        <p className="text-xs font-mono uppercase tracking-widest text-primary mb-3">Finish a quest</p>
        {!open.length && <p className="text-sm text-muted-foreground">No active quests.</p>}
        <div className="space-y-2">
          {open.map((q) => (
            <button key={q.id} disabled={busy} onClick={() => finish(q.id, q.title)} className="w-full min-h-12 flex items-center gap-3 text-left px-3 rounded-lg border border-border text-sm active:bg-primary/10 disabled:opacity-40">
              <Check size={16} className="text-primary shrink-0" />{q.title}
            </button>
          ))}
        </div>
      </HudCard>
      <HudCard>
        <p className="text-xs font-mono uppercase tracking-widest text-primary mb-3">I reached out to</p>
        {!people.length && <p className="text-sm text-muted-foreground">No allies yet.</p>}
        <div className="flex flex-wrap gap-2">
          {people.map((a: any) => <button key={a.id} disabled={reached.includes(a.id)} className={chip} onClick={() => reachOut(a)}>{a.name}</button>)}
        </div>
      </HudCard>
    </div>
  );
}
