// Why your numbers moved: every stat, energy and skill gain with the day and the thing that caused it.
import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { HudCard } from "@/components/SharedUI";

type Row = { id: string; event_type: string; description: string; created_at: string };
const KINDS = { stat_xp: "Stats", skill_up: "Skills", energy_xp: "Energy", quest_completed: "Quests" } as const;

export default function StatEvidence() {
  const { user } = useAuth() as any;
  const [kind, setKind] = useState<keyof typeof KINDS>("stat_xp");
  const [rows, setRows] = useState<Row[] | null>(null);

  useEffect(() => {
    if (!user?.id) return;
    let current = true;
    setRows(null);
    supabase.from("activity_log").select("id,event_type,description,created_at").eq("user_id", user.id).eq("event_type", kind)
      .order("created_at", { ascending: false }).limit(20)
      .then(({ data }) => { if (current) setRows((data ?? []) as Row[]); });
    return () => { current = false; };
  }, [user?.id, kind]);

  return (
    <HudCard>
      <p className="text-xs font-mono text-muted-foreground uppercase tracking-widest mb-2">Evidence</p>
      <div className="flex flex-wrap gap-1.5 mb-2">
        {(Object.keys(KINDS) as Array<keyof typeof KINDS>).map((k) => (
          <button key={k} aria-pressed={k === kind} onClick={() => setKind(k)} className={`rounded border px-2 py-1 text-xs font-mono ${k === kind ? "border-primary text-primary" : "border-border text-muted-foreground"}`}>{KINDS[k]}</button>
        ))}
      </div>
      {rows?.length === 0 && <p className="text-xs font-mono text-muted-foreground">Nothing recorded yet.</p>}
      {rows?.map((r) => (
        <p key={r.id} className="text-xs font-mono py-1 border-b border-border/50">
          <span className="text-muted-foreground">{new Date(r.created_at).toLocaleDateString(undefined, { month: "short", day: "numeric" })} · </span>{r.description}
        </p>
      ))}
    </HudCard>
  );
}
