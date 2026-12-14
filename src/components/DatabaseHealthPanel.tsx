// Database early-warning panel: disk read/write budget, job history size, size, connections, with 14-day trends.
import { Database, Loader2, RefreshCw } from "lucide-react";
import { HudCard } from "@/components/SharedUI";
import { useDatabaseHealth } from "@/hooks/useDatabaseHealth";
import { formatBytes, type Level } from "@/lib/dbHealth";

const tone: Record<Level, string> = { ok: "text-neon-green", warn: "text-amber-400", crit: "text-red-400" };
const label: Record<Level, string> = { ok: "OK", warn: "WATCH", crit: "DANGER" };

function Spark({ values }: { values: number[] }) {
  if (values.length < 2) return <div className="h-6 text-[10px] text-muted-foreground">trend builds every 6h</div>;
  const max = Math.max(...values), min = Math.min(...values), span = max - min || 1;
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * 100},${24 - ((v - min) / span) * 22}`).join(" ");
  return <svg viewBox="0 0 100 24" className="h-6 w-full" preserveAspectRatio="none"><polyline points={pts} fill="none" stroke="currentColor" strokeWidth="1.5" className="text-primary" /></svg>;
}

function Tile({ title, value, sub, level, trend }: { title: string; value: string; sub: string; level: Level; trend: number[] }) {
  return (
    <div className="rounded border border-border/50 bg-background/40 p-3 space-y-1">
      <div className="flex justify-between text-[11px] uppercase tracking-wider text-muted-foreground font-display">
        <span>{title}</span><span className={tone[level]}>{label[level]}</span>
      </div>
      <div className={`text-xl font-display ${tone[level]}`}>{value}</div>
      <div className="text-xs text-muted-foreground">{sub}</div>
      <Spark values={trend} />
    </div>
  );
}

export function DatabaseHealthPanel() {
  const { data, isLoading, error, refetch, isFetching, levels, forbidden } = useDatabaseHealth();
  const c = data?.current;
  const h = data?.history ?? [];
  const days = (iso?: string | null) => iso ? ((Date.now() - new Date(iso).getTime()) / 86400000).toFixed(1) : "—";

  return (
    <HudCard className="p-4 space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="font-display text-sm tracking-wider flex items-center gap-2"><Database size={16} /> DATABASE EARLY WARNING</h3>
        <button onClick={() => refetch()} aria-label="Refresh database health" className="text-muted-foreground hover:text-primary">
          {isFetching ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
        </button>
      </div>
      {isLoading && <p className="text-xs text-muted-foreground">Reading database…</p>}
      {error && <p className="text-xs text-red-400">Database didn't answer — this is often the first sign of a freeze.</p>}
      {forbidden && <p className="text-xs text-muted-foreground">Only the operator can see database health.</p>}
      {c && levels && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Tile title="Disk read/write budget" level={levels.io}
            value={data?.io_budget ? `${Math.round(data.io_budget.pct)}%` : "Not recorded"}
            sub={data?.io_budget ? `Measured ${new Date(data.io_budget.recorded_at).toLocaleString()} · warns below 50%` : "Hosting-level number; recorded when MAVIS's builder checks backend health"}
            trend={h.filter(r => r.io_budget_pct != null).map(r => Number(r.io_budget_pct))} />
          <Tile title="Job history" level={levels.jobs}
            value={formatBytes(c.job_history_bytes)}
            sub={`${c.job_history_rows.toLocaleString()} runs · oldest ${days(c.oldest_job_run)} days`}
            trend={h.map(r => r.job_history_bytes)} />
          <Tile title="Connections" level={levels.conn}
            value={`${c.connections} / ${c.max_connections}`} sub="warns at 60% in use"
            trend={h.map(r => r.connections)} />
          <Tile title="Database size" level="ok"
            value={formatBytes(c.db_bytes)} sub={`${c.active_jobs} active jobs · ${c.failed_runs_24h} failed runs in 24h`}
            trend={h.map(r => r.db_bytes)} />
        </div>
      )}
    </HudCard>
  );
}
