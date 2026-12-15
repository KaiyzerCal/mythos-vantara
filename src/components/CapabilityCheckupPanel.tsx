import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, XCircle, MinusCircle, HelpCircle, Loader2, ShieldCheck, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { HudCard } from "@/components/SharedUI";
import { parseCheckupNote, countByStatus, groupByCategory, daysSince, type Checkup, type CheckupStatus } from "@/mavis/capabilityCheckup";

const META: Record<CheckupStatus, { label: string; color: string; icon: React.ElementType }> = {
  verified:     { label: "Works",       color: "text-neon-green border-neon-green/40 bg-neon-green/10", icon: CheckCircle2 },
  broken:       { label: "Broken",      color: "text-red-400 border-red-400/40 bg-red-400/10",          icon: XCircle },
  unconfigured: { label: "Not set up",  color: "text-amber-400 border-amber-400/40 bg-amber-400/10",    icon: MinusCircle },
  unproven:     { label: "Untested",    color: "text-sky-400 border-sky-400/40 bg-sky-400/10",          icon: HelpCircle },
};

function RunButton({ running, onClick }: { running: boolean; onClick: () => void }) {
  return (
    <button onClick={onClick} disabled={running} className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-primary/40 text-primary text-[11px] font-mono hover:bg-primary/10 disabled:opacity-50 mt-2 first:mt-0">
      {running ? <Loader2 className="w-3 h-3 animate-spin" /> : <RefreshCw className="w-3 h-3" />}
      {running ? "Running… about 30s" : "Run now"}
    </button>
  );
}

// What a weekly live check of MAVIS's own tools found. Same data MAVIS reads before it claims it can do something.
export function CapabilityCheckupPanel() {
  const { user } = useAuth();
  const [state, setState] = useState<"loading" | "none" | "error" | Checkup>("loading");

  const [running, setRunning] = useState(false);

  const uid = user?.id;
  const load = useCallback(async () => {
    if (!uid) return;
    const { data, error } = await supabase.from("mavis_notes").select("content, updated_at").eq("user_id", uid).eq("title", "MAVIS Capability Checkup").maybeSingle();
    setState(error ? "error" : (parseCheckupNote(data?.content) ?? "none"));
  }, [uid]);

  useEffect(() => { void load(); }, [load]);

  // Asks the backend to run every probe now (about 30 seconds), then re-reads the saved results.
  const runNow = async () => {
    setRunning(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.access_token) throw new Error("Not signed in");
      const { data, error } = await supabase.functions.invoke("mavis-actions", {
        body: { actions: [{ type: "run_capability_checkup", params: {} }] },
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      if (error) throw error;
      const r = data?.results?.[0];
      if (r?.success === false) throw new Error(r.error || "Checkup failed");
      await load();
      toast.success(r?.data?.reused ? "A checkup just ran, showing those results" : "Checkup finished");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Checkup failed");
    } finally {
      setRunning(false);
    }
  };

  if (state === "loading") return <HudCard><Loader2 className="w-4 h-4 animate-spin text-muted-foreground" /></HudCard>;
  if (state === "error" || state === "none") {
    return (
      <HudCard>
        <p className="text-xs font-mono text-muted-foreground">
          {state === "error" ? "Could not read the capability checkup right now." : "No checkup has run yet. It runs every Monday and saves its results here."}
        </p>
        <RunButton running={running} onClick={runNow} />
      </HudCard>
    );
  }

  const counts = countByStatus(state.results);
  const age = daysSince(state.at);
  const groups = groupByCategory(state.results);
  return (
    <HudCard className="border-primary/20">
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <ShieldCheck className="w-4 h-4 text-primary" />
        <span className="text-xs font-mono uppercase tracking-widest text-primary">Live checkup</span>
        <span className={`text-[11px] font-mono ${age > 10 ? "text-amber-400" : "text-muted-foreground"}`}>
          {age === 0 ? "ran today" : `ran ${age}d ago`}{age > 10 ? " · overdue" : ""}
        </span>
        <RunButton running={running} onClick={runNow} />
        <div className="flex flex-wrap gap-1.5 ml-auto">
          {(Object.keys(META) as CheckupStatus[]).map((s) => (
            <span key={s} className={`px-1.5 py-0.5 rounded border text-[10px] font-mono ${META[s].color}`}>{counts[s]} {META[s].label.toLowerCase()}</span>
          ))}
        </div>
      </div>
      <p className="text-[11px] font-mono text-muted-foreground mb-3">Only "works" is proven by a live call. "Untested" means a key exists but there is no safe way to test it, so MAVIS does not claim it.</p>
      <div className="space-y-3">
        {groups.map((g) => (
          <div key={g.category}>
            <div className="text-xs font-mono text-foreground mb-1">{g.category}</div>
            <div className="divide-y divide-border/40 rounded border border-border/40">
              {g.items.map((r) => {
                const m = META[r.status]; const Icon = m.icon;
                return (
                  <div key={r.key} className="flex items-start gap-2 px-2 py-1.5">
                    <span className={`inline-flex items-center gap-1 shrink-0 px-1.5 py-0.5 rounded border text-[10px] font-mono uppercase ${m.color}`}><Icon className="w-3 h-3" />{m.label}</span>
                    <div className="min-w-0">
                      <div className="text-xs font-mono text-foreground">{r.label}</div>
                      <div className="text-[11px] font-mono text-muted-foreground break-words">{r.detail}</div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </HudCard>
  );
}
