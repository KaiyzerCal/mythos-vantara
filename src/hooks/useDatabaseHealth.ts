import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { connectionLevel, ioBudgetLevel, jobHistoryLevel, worst, type Level } from "@/lib/dbHealth";

export interface DbHealth {
  error?: string;
  current?: { db_bytes: number; job_history_bytes: number; job_history_rows: number; oldest_job_run: string | null; connections: number; max_connections: number; active_jobs: number; failed_runs_24h: number };
  io_budget?: { pct: number; recorded_at: string } | null;
  history?: { recorded_at: string; io_budget_pct: number | null; db_bytes: number; job_history_bytes: number; connections: number; failed_runs_24h: number }[];
}

export function useDatabaseHealth() {
  const q = useQuery({
    queryKey: ["database-health"],
    queryFn: async () => {
      const { data, error } = await (supabase as any).rpc("get_system_health");
      if (error) throw error;
      return data as DbHealth;
    },
    refetchInterval: 5 * 60 * 1000,
    retry: 1,
  });
  const c = q.data?.current;
  const levels = c ? {
    io: ioBudgetLevel(q.data?.io_budget?.pct),
    jobs: jobHistoryLevel(c.job_history_bytes, c.oldest_job_run),
    conn: connectionLevel(c.connections, c.max_connections),
  } : null;
  const overall: Level = levels ? worst(levels.io, levels.jobs, levels.conn) : "ok";
  return { ...q, levels, overall, forbidden: q.data?.error === "forbidden" };
}
