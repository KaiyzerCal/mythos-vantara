import { useEffect, useState, useCallback } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { supabase } from "@/integrations/supabase/client";
import { Check, X, AlertTriangle, Inbox, Clock } from "lucide-react";
import { toast } from "sonner";

interface PendingAction {
  id: string;
  action_type: string;
  action_payload: Record<string, any>;
  source_context: string;
  priority: number;
  created_at: string;
  expires_at: string | null;
}

const ACTION_DESCRIPTIONS: Record<string, (p: Record<string, any>) => string> = {
  send_message: (p) => `Send message to ${p.contact_name ?? p.to ?? "contact"}`,
  make_call:    (p) => `Call ${p.contact_name ?? p.phone ?? "contact"}`,
  // The executor sends a draft_email as soon as it is approved, so the label says so.
  draft_email:  (p) => `Send email to ${p.to ?? "unknown"}: "${(p.subject ?? "").slice(0, 60)}"`,
  create_event: (p) => `Add to calendar: "${(p.title ?? "event").slice(0, 80)}"`,
  web_post:     (p) => `Post to ${p.platform ?? "social"}`,
  schedule_event:(p) => `Schedule "${(p.title ?? "event").slice(0, 40)}"`,
  update_quest: (p) => `Update quest: "${(p.title ?? "").slice(0, 40)}"`,
  nora_tweet:   (p) => `Tweet as Nora: "${(p.content ?? "").slice(0, 60)}..."`,
};

function describe(action: PendingAction) {
  const fn = ACTION_DESCRIPTIONS[action.action_type];
  if (fn) return fn(action.action_payload ?? {});
  return action.source_context ?? action.action_type;
}

/** What will actually happen on approve: the email's text, or the event's time. */
export function preview(p: Record<string, any>): string {
  if (typeof p?.body === "string") return p.body;
  if (typeof p?.start === "string") return `${p.start.replace("T", " ").slice(0, 16)} to ${String(p.end ?? "").slice(11, 16)}`;
  return typeof p?.content === "string" ? p.content : "";
}

function priorityLabel(p: number) {
  if (p <= 2) return { label: "Critical", cls: "text-red-400 border-red-500/30 bg-red-900/20" };
  if (p <= 4) return { label: "High", cls: "text-amber-400 border-amber-500/30 bg-amber-900/20" };
  return { label: "Normal", cls: "text-muted-foreground border-border bg-muted/30" };
}

export function ApprovalQueue({ userId, onCountChange, hideEmpty }: { userId: string; onCountChange?: (n: number) => void; hideEmpty?: boolean }) {
  const [items, setItems] = useState<PendingAction[]>([]);
  const [loading, setLoading] = useState(true);
  const [acting, setActing] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data } = await (supabase as any)
      .from("mavis_action_queue")
      .select("id,action_type,action_payload,source_context,priority,created_at,expires_at")
      .eq("user_id", userId)
      .eq("status", "pending")
      .eq("autonomy_tier", "approve")
      .order("priority", { ascending: true })
      .limit(10);
    const valid = (data ?? []).filter((a: PendingAction) =>
      !a.expires_at || new Date(a.expires_at) > new Date()
    );
    setItems(valid);
    onCountChange?.(valid.length);
    setLoading(false);
  }, [userId, onCountChange]);

  useEffect(() => {
    load();
    const channel = (supabase as any)
      .channel(`approval-queue-${userId}`)
      .on("postgres_changes", {
        event: "*", schema: "public", table: "mavis_action_queue",
        filter: `user_id=eq.${userId}`,
      }, () => load())
      .subscribe();
    return () => { (supabase as any).removeChannel(channel); };
  }, [load, userId]);

  // Approving must EXECUTE, not just flip a status. The queue processor only
  // looks at "pending" rows, so a row merely marked "approved" is never run
  // (8 such rows were stranded). mavis-action-executor runs a pending or
  // approved item and records executed/failed itself.
  async function decide(id: string, decision: "approved" | "rejected") {
    setActing(id);
    try {
      const { data, error } = await supabase.functions.invoke("mavis-action-executor", {
        body: { action: decision === "approved" ? "execute" : "reject", queue_item_id: id },
      });
      if (error || data?.ok === false) {
        const msg = (data as any)?.error ?? error?.message ?? "unknown error";
        toast.error(decision === "approved" ? `Approved, but it failed to run: ${String(msg).slice(0, 160)}` : `Failed to reject: ${String(msg).slice(0, 160)}`);
        load(); // item may now be 'failed'; refresh the list either way
      } else {
        toast.success(decision === "approved" ? "Approved and executed" : "Rejected");
        setItems(prev => {
          const next = prev.filter(i => i.id !== id);
          onCountChange?.(next.length);
          return next;
        });
      }
    } finally {
      setActing(null);
    }
  }

  if (loading) return (
    <div className="space-y-2 py-2">
      {[...Array(2)].map((_, i) => (
        <div key={i} className="hud-border rounded-lg p-3 space-y-2 animate-pulse">
          <div className="h-3 bg-muted rounded w-3/4" />
          <div className="h-2.5 bg-muted rounded w-1/2" />
        </div>
      ))}
    </div>
  );

  if (!items.length) return hideEmpty ? null : (
    <div className="py-8 text-center">
      <Inbox size={20} className="text-muted-foreground mx-auto mb-2" />
      <p className="text-xs font-mono text-muted-foreground">No pending approvals.</p>
    </div>
  );

  return (
    <div className="space-y-2">
      <AnimatePresence>
        {items.map(item => {
          const pri = priorityLabel(item.priority);
          const isExpiringSoon = item.expires_at && new Date(item.expires_at).getTime() - Date.now() < 6 * 3600 * 1000;
          return (
            <motion.div
              key={item.id}
              initial={{ opacity: 0, y: -6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, height: 0, marginBottom: 0 }}
              transition={{ duration: 0.2 }}
              className="hud-border rounded-lg p-3 space-y-2"
            >
              <div className="flex items-start gap-2">
                <AlertTriangle size={12} className="text-amber-400 shrink-0 mt-0.5" />
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-mono text-foreground leading-snug">{describe(item)}</p>
                  {preview(item.action_payload ?? {}) && (
                    <p className="text-xs text-muted-foreground mt-1 whitespace-pre-wrap break-words max-h-40 overflow-y-auto">{preview(item.action_payload ?? {})}</p>
                  )}
                </div>
                <span className={`text-xs font-mono px-1.5 py-0.5 rounded border shrink-0 ${pri.cls}`}>
                  {pri.label}
                </span>
              </div>
              {isExpiringSoon && (
                <div className="flex items-center gap-1 text-xs text-amber-400 font-mono">
                  <Clock size={10} /> Expires soon
                </div>
              )}
              <div className="flex gap-2">
                <button
                  onClick={() => decide(item.id, "approved")}
                  disabled={acting === item.id}
                  className="flex-1 flex items-center justify-center gap-1.5 py-1 text-xs font-mono bg-green-900/20 border border-green-700/40 text-green-400 rounded hover:bg-green-900/40 transition-all disabled:opacity-50 active:scale-[0.97]"
                >
                  <Check size={11} /> Approve
                </button>
                <button
                  onClick={() => decide(item.id, "rejected")}
                  disabled={acting === item.id}
                  className="flex-1 flex items-center justify-center gap-1.5 py-1 text-xs font-mono bg-red-900/20 border border-red-700/40 text-red-400 rounded hover:bg-red-900/40 transition-all disabled:opacity-50 active:scale-[0.97]"
                >
                  <X size={11} /> Reject
                </button>
              </div>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}
