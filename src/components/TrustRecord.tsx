// MAVIS's track record per kind of action. A clean run earns an offer to stop asking; nothing changes until you tap.
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { ACTION_LABELS, TRUST_STREAK, trustRecord } from "../../supabase/functions/_shared/autonomyTiers";

export default function TrustRecord() {
  const { user } = useAuth() as any;
  const [record, setRecord] = useState<ReturnType<typeof trustRecord>>([]);

  const load = useCallback(async () => {
    if (!user?.id) return;
    const [queue, config] = await Promise.all([
      supabase.from("mavis_action_queue").select("action_type,status,created_at").eq("user_id", user.id).order("created_at", { ascending: false }).limit(500),
      supabase.from("mavis_autonomy_config").select("action_type,tier").eq("user_id", user.id),
    ]);
    setRecord(trustRecord((queue.data ?? []) as any, (config.data ?? []) as any));
  }, [user?.id]);
  useEffect(() => { load(); }, [load]);

  const setTier = async (action_type: string, tier: "auto" | "approve"): Promise<void> => {
    const { error } = await supabase.from("mavis_autonomy_config").upsert({ user_id: user.id, action_type, tier, updated_at: new Date().toISOString() }, { onConflict: "user_id,action_type" });
    if (error) return void toast.error(`That did not save: ${error.message}`);
    load();
  };

  return (
    <div className="rounded-lg border border-border p-3">
      <p className="text-[10px] font-mono uppercase text-muted-foreground">Trust MAVIS has earned</p>
      <p className="text-[10px] font-mono text-muted-foreground mt-1">{TRUST_STREAK} approvals in a row unlocks "stop asking" for things that stay inside your accounts. Email, calendar, posts and calls always wait for your tap here.</p>
      {!record.length && <p className="text-xs font-mono mt-2">No decisions recorded yet.</p>}
      {record.map((r) => (
        <div key={r.type} className="mt-2 flex items-center justify-between gap-2 border-t border-border/50 pt-2">
          <p className="text-xs font-mono">
            {ACTION_LABELS[r.type] ?? r.type.replace(/_/g, " ")}
            <span className="block text-[10px] text-muted-foreground">{r.yes} approved · {r.no} rejected or failed · {r.streak} in a row{r.tier === "auto" ? " · doing this on its own" : ""}</span>
          </p>
          {r.offer && <button onClick={() => setTier(r.type, "auto")} className="shrink-0 rounded bg-primary text-primary-foreground px-2 py-1 text-[10px] font-mono">Stop asking</button>}
          {r.earnable && r.tier === "auto" && <button onClick={() => setTier(r.type, "approve")} className="shrink-0 rounded border border-border px-2 py-1 text-[10px] font-mono text-muted-foreground">Ask me again</button>}
        </div>
      ))}
    </div>
  );
}
