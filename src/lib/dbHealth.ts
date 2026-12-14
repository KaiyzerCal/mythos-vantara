// Warning levels for the database health panel. Freezes have followed the disk
// read/write budget dropping below 50%, so that is the first warning line.
export type Level = "ok" | "warn" | "crit";

export function ioBudgetLevel(pct: number | null | undefined): Level {
  if (pct == null) return "ok";
  if (pct < 25) return "crit";
  if (pct < 50) return "warn";
  return "ok";
}

const MB = 1024 * 1024;
export function jobHistoryLevel(bytes: number, oldestIso: string | null | undefined, now = Date.now()): Level {
  const days = oldestIso ? (now - new Date(oldestIso).getTime()) / 86400000 : 0;
  if (bytes > 250 * MB || days > 7) return "crit";
  if (bytes > 100 * MB || days > 4) return "warn";
  return "ok";
}

export function connectionLevel(used: number, max: number): Level {
  const r = max > 0 ? used / max : 0;
  if (r >= 0.8) return "crit";
  if (r >= 0.6) return "warn";
  return "ok";
}

export function worst(...levels: Level[]): Level {
  return levels.includes("crit") ? "crit" : levels.includes("warn") ? "warn" : "ok";
}

export function formatBytes(b: number): string {
  if (b >= 1024 * MB) return `${(b / (1024 * MB)).toFixed(2)} GB`;
  if (b >= MB) return `${(b / MB).toFixed(1)} MB`;
  return `${Math.round(b / 1024)} KB`;
}
