import { useCallback, useEffect, useState } from "react";
import { ChevronRight, SlidersHorizontal } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { DEFAULT_TIERS, ACTION_LABELS, OUTWARD_ACTIONS, resolveTier, type Tier } from "../../supabase/functions/_shared/autonomyTiers";

const TIER_LABEL: Record<Tier, string> = { auto: "Do it, tell me after", queue: "Prepare it, I tap Execute", approve: "Ask me first" };

// Per-action control over what MAVIS may do outside the app. Anything outward starts on "ask me first"; raising it to auto
// asks you to confirm, because from then on it happens without asking. Saved in mavis_autonomy_config.
export function AutonomyLevels({ userId }: { userId: string }) {
  const [open, setOpen] = useState(false);
  const [overrides, setOverrides] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data } = await (supabase as any).from("mavis_autonomy_config").select("action_type, tier").eq("user_id", userId);
    setOverrides(Object.fromEntries(((data ?? []) as Array<{ action_type: string; tier: string }>).map((r) => [r.action_type, r.tier])));
  }, [userId]);
  useEffect(() => { if (open) void load(); }, [open, load]);

  const change = async (action: string, tier: Tier) => {
    if (tier === "auto" && OUTWARD_ACTIONS.has(action) && !window.confirm(`Let MAVIS ${ACTION_LABELS[action].toLowerCase()} without asking you first? You will only be told afterwards.`)) return;
    setSaving(action);
    try {
      const isDefault = tier === DEFAULT_TIERS[action];
      const q = (supabase as any).from("mavis_autonomy_config");
      const { error } = isDefault
        ? await q.delete().eq("user_id", userId).eq("action_type", action)
        : await q.upsert({ user_id: userId, action_type: action, tier, updated_at: new Date().toISOString() }, { onConflict: "user_id,action_type" });
      if (error) throw error;
      setOverrides((prev) => { const n = { ...prev }; if (isDefault) delete n[action]; else n[action] = tier; return n; });
      toast.success(`${ACTION_LABELS[action]}: ${TIER_LABEL[tier].toLowerCase()}`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not save");
    } finally {
      setSaving(null);
    }
  };

  return (
    <div>
      <button onClick={() => setOpen((v) => !v)} className="w-full flex items-center gap-2 text-xs font-mono text-muted-foreground hover:text-foreground">
        <SlidersHorizontal size={12} /> Autonomy levels
        <ChevronRight size={12} className={`ml-auto transition-transform ${open ? "rotate-90" : ""}`} />
      </button>
      {open && (
        <div className="mt-2 space-y-1.5">
          <p className="text-[11px] font-mono text-muted-foreground">How much MAVIS may do on her own outside the app. Anything that reaches other people starts on "ask me first".</p>
          {Object.keys(DEFAULT_TIERS).map((a) => (
            <label key={a} className="flex items-center justify-between gap-2 text-xs font-mono">
              <span className="text-foreground">{ACTION_LABELS[a] ?? a}{OUTWARD_ACTIONS.has(a) && <span className="ml-1 text-amber-400">· reaches others</span>}</span>
              <select
                aria-label={ACTION_LABELS[a] ?? a}
                value={resolveTier(a, overrides[a])}
                disabled={saving === a}
                onChange={(e) => void change(a, e.target.value as Tier)}
                className="bg-background border border-border rounded px-1.5 py-1 text-[11px]"
              >
                {(Object.keys(TIER_LABEL) as Tier[]).map((t) => <option key={t} value={t}>{TIER_LABEL[t]}</option>)}
              </select>
            </label>
          ))}
        </div>
      )}
    </div>
  );
}
