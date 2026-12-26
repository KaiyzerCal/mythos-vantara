// health_metrics holds one row per day with a column per reading. These jobs read one {metric_type, value} row per reading.
export const HEALTH_COLUMNS = "date, source, sleep_duration_minutes, hrv_avg, resting_hr, readiness_score";

type Reading = { metric_type: string; value: number; unit: string; source: string; recorded_at: string };

export function healthReadings(rows: any[] | null | undefined): Reading[] {
  return (rows ?? []).flatMap((r) =>
    ([
      ["sleep_duration", r.sleep_duration_minutes == null ? null : r.sleep_duration_minutes * 60, "seconds"],
      ["hrv", r.hrv_avg, "ms"],
      ["resting_hr", r.resting_hr, "bpm"],
      ["readiness_score", r.readiness_score, "score"],
    ] as const)
      .filter(([, value]) => value != null)
      .map(([metric_type, value, unit]) => ({ metric_type, value, unit, source: r.source, recorded_at: String(r.date) })),
  );
}
