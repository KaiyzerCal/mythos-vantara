/** Turns a phone's post into a health_metrics row, or null when it carries no usable reading. */
export function healthEntry(body: Record<string, unknown>, now: Date) {
  const num = (v: unknown, max: number) => (Number(v) > 0 && Number(v) <= max ? Number(v) : null);
  const sleep = num(body.sleep_hours, 24), workout = num(body.workout_minutes, 1440);
  const hr = num(body.resting_hr, 250), hrv = num(body.hrv, 500), steps = num(body.steps, 200_000);
  if (sleep === null && workout === null && hr === null && hrv === null && steps === null) return null;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(body.date))
    ? String(body.date)
    : now.toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  return {
    date,
    ...(sleep === null ? {} : { sleep_duration_minutes: Math.round(sleep * 60) }),
    ...(hr === null ? {} : { resting_hr: Math.round(hr) }),
    ...(hrv === null ? {} : { hrv_avg: hrv }),
    raw_data: { ...(workout === null ? {} : { workout_minutes: Math.round(workout) }), ...(steps === null ? {} : { steps: Math.round(steps) }) },
  };
}
