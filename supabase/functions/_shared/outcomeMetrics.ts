// Outcome metrics: real-world numbers you choose (income, workouts per week, case milestones), kept as a note so no schema
// change is needed. The balance report compares them with your level so XP never becomes the whole point.
import type { Metric } from "./balanceReport.ts";

export const METRICS_NOTE_TITLE = "MAVIS Outcome Metrics";

export function readMetrics(content: string | null | undefined): Metric[] {
  const m = (content ?? "").match(/```json\n([\s\S]*?)\n```/);
  if (!m) return [];
  try {
    const j = JSON.parse(m[1]);
    return (Array.isArray(j.metrics) ? j.metrics : []).filter((x: Metric) => x && typeof x.name === "string" && Array.isArray(x.history));
  } catch { return []; }
}

export function renderMetrics(metrics: Metric[]): string {
  const lines = metrics.map((m) => {
    const h = [...m.history].sort((a, b) => a.date.localeCompare(b.date));
    const last = h[h.length - 1];
    return `- ${m.name}: ${last ? `${last.value}${m.unit ? " " + m.unit : ""} on ${last.date}` : "no readings"}${m.target != null ? ` (target ${m.target})` : ""}`;
  });
  return `# ${METRICS_NOTE_TITLE}\n\nReal-world numbers that show whether life is moving with your level.\n\n${lines.join("\n") || "(none yet)"}\n\n\`\`\`json\n${JSON.stringify({ metrics })}\n\`\`\``;
}

/** Adds a reading to a metric (creating it if new). The same date replaces that day's reading; history keeps the last 120. */
export function upsertReading(metrics: Metric[], r: { name: string; value: number; unit?: string; target?: number | null; date?: string }): Metric[] {
  const date = r.date ?? new Date().toISOString().slice(0, 10);
  const key = r.name.trim().toLowerCase();
  const out = metrics.map((m) => ({ ...m, history: [...m.history] }));
  let m = out.find((x) => x.name.trim().toLowerCase() === key);
  if (!m) { m = { name: r.name.trim(), history: [] }; out.push(m); }
  if (r.unit !== undefined) m.unit = r.unit;
  if (r.target !== undefined) m.target = r.target;
  m.history = [...m.history.filter((h) => h.date !== date), { date, value: r.value }].sort((a, b) => a.date.localeCompare(b.date)).slice(-120);
  return out;
}
