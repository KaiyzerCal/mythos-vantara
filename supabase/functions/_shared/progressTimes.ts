// Dates for the progress report. The database already stamps skills.last_trained_at whenever progress goes up, but the
// report MAVIS reads did not include it, so MAVIS truthfully said she could not tell when a pathway last advanced.
//
// Skills that earned progress before that stamp existed were all backfilled to one baseline day. That day means "unknown",
// not "trained that day", so it is reported as unknown instead of as a date.
export const BASELINE_DAY = "2026-11-23";

export function realTrainedDay(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const day = String(iso).slice(0, 10);
  return day === BASELINE_DAY ? null : day;
}

/** "2026-12-21", or why there is no date. `hasProgress` is whether anything in the group is above 0%. */
export function describeLastAdvanced(dates: Array<string | null | undefined>, hasProgress: boolean): string {
  const real = dates.map(realTrainedDay).filter((d): d is string => !!d).sort();
  if (real.length > 0) return real[real.length - 1];
  return hasProgress ? "date unknown (progress was earned before dates were tracked)" : "never trained";
}

export interface Advance { skill: string; from: number; to: number }

/** Reads "Name proficiency: 40% -> 60%" lines from the activity log. Returns null for any other line. */
export function parseAdvance(description: string | null | undefined): Advance | null {
  const m = String(description ?? "").match(/^(.+?) proficiency: (\d+)% -> (\d+)%/);
  return m ? { skill: m[1].trim(), from: Number(m[2]), to: Number(m[3]) } : null;
}
