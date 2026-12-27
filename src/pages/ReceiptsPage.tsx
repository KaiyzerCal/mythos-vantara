// What MAVIS actually did in the last seven days, from the tables that record it, with undo for the last change.
import { useCallback, useEffect, useState } from "react";
import { Receipt, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { PageHeader, HudCard } from "@/components/SharedUI";

interface Line { at: string; what: string; status: string }

export default function ReceiptsPage() {
  const { user } = useAuth() as any;
  const [lines, setLines] = useState<Line[] | null>(null);
  const [undoable, setUndoable] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!user?.id) return;
    const sb = supabase as any;
    const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
    const read = (table: string, columns: string, time: string) =>
      sb.from(table).select(columns).eq("user_id", user.id).gte(time, since).order(time, { ascending: false }).limit(100);
    const [queue, approvals, tasks, undo] = await Promise.all([
      read("mavis_action_queue", "action_type,status,action_payload,created_at", "created_at"),
      read("approvals", "action_summary,status,created_at", "created_at"),
      read("mavis_tasks", "type,description,status,created_at", "created_at"),
      sb.from("action_undo_log").select("table_name,row_data,deleted_at").eq("user_id", user.id).is("undone_at", null)
        .order("deleted_at", { ascending: false }).limit(10),
    ]);
    const failed = queue.error ?? approvals.error ?? tasks.error ?? undo.error;
    if (failed) { setError(failed.message); return; }
    const words = (s: string) => s.replace(/_/g, " ");
    setLines([
      ...queue.data.map((r: any) => ({ at: r.created_at, status: r.status, what: `${words(r.action_type)}: ${r.action_payload?.subject ?? r.action_payload?.title ?? r.action_payload?.to ?? ""}` })),
      ...approvals.data.map((r: any) => ({ at: r.created_at, status: r.status, what: r.action_summary })),
      ...tasks.data.map((r: any) => ({ at: r.created_at, status: r.status, what: r.description || words(r.type) })),
    ].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 100));
    setUndoable(undo.data.map((r: any) => {
      const row = r.row_data ?? {};
      return `${row.__edit ? "Edited" : "Deleted"} ${row.name ?? row.title ?? "an entry"} (${words(r.table_name)})`;
    }));
  }, [user?.id]);

  useEffect(() => { load(); }, [load]);

  async function undoLast() {
    setBusy(true);
    const { data, error: failed } = await supabase.functions.invoke("mavis-actions", { body: { actions: [{ type: "undo_last_action", params: { count: 1 } }] } });
    setBusy(false);
    const result = data?.results?.[0];
    if (failed || !result?.success) toast.error(result?.error ?? failed?.message ?? "Couldn't undo.");
    else { toast.success("Undone"); load(); }
  }

  return (
    <div className="space-y-4">
      <PageHeader title="Receipts" subtitle="What MAVIS did in the last seven days" icon={<Receipt size={20} />} />
      {error && <p className="text-sm text-destructive">{error}</p>}
      {undoable.length > 0 && (
        <HudCard>
          <div className="flex items-center justify-between gap-3">
            <p className="text-sm font-mono">Last change: {undoable[0]}</p>
            <button onClick={undoLast} disabled={busy} className="flex items-center gap-1.5 shrink-0 px-3 py-1.5 rounded border border-primary/30 text-primary text-xs font-mono disabled:opacity-50"><Undo2 size={12} /> Undo</button>
          </div>
        </HudCard>
      )}
      {lines && lines.length === 0 && <p className="text-sm font-mono text-muted-foreground">Nothing in the last seven days.</p>}
      {lines?.map((l, i) => (
        <HudCard key={i}>
          <p className="text-sm font-mono break-words">{l.what}</p>
          <p className="text-xs font-mono text-muted-foreground">{new Date(l.at).toLocaleString()} · {l.status}</p>
        </HudCard>
      ))}
    </div>
  );
}
