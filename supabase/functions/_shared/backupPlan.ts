// Pure helpers for the nightly backup: splitting big tables into files that stay small enough to upload, finding an id in
// the many shapes Composio returns, and judging whether the last backup is fresh.

/** Splits rows into chunks whose JSON stays under maxBytes (a single oversized row still gets its own chunk). */
export function chunkRows(rows: unknown[], maxBytes = 400_000): unknown[][] {
  const chunks: unknown[][] = [];
  let cur: unknown[] = [];
  let size = 2;
  for (const r of rows) {
    const n = JSON.stringify(r).length + 1;
    if (cur.length > 0 && size + n > maxBytes) { chunks.push(cur); cur = []; size = 2; }
    cur.push(r); size += n;
  }
  if (cur.length > 0 || chunks.length === 0) chunks.push(cur);
  return chunks;
}

/** File names for a table's chunks: users.json, or users.part1of3.json when there is more than one. */
export function fileNames(table: string, parts: number): string[] {
  return parts <= 1 ? [`${table}.json`] : Array.from({ length: parts }, (_, i) => `${table}.part${i + 1}of${parts}.json`);
}

/** The first file or folder id in a Composio result, whatever envelope it came in. */
// deno-lint-ignore no-explicit-any
export function pickId(r: any, depth = 0): string | null {
  if (!r || depth > 4) return null;
  if (Array.isArray(r)) return r.length ? pickId(r[0], depth + 1) : null;
  if (typeof r !== "object") return null;
  if (typeof r.id === "string" && r.id) return r.id;
  for (const k of ["data", "response_data", "files", "folders", "items", "file", "folder", "result"]) {
    const id = pickId(r[k], depth + 1);
    if (id) return id;
  }
  return null;
}

export const BACKUP_NOTE_TITLE = "MAVIS Backup Status";

/** A backup older than 36 hours (one missed night plus slack) is stale. */
export function backupAgeHours(finishedAt: string | null | undefined, now = Date.now()): number | null {
  if (!finishedAt) return null;
  const t = Date.parse(finishedAt);
  return Number.isFinite(t) ? Math.floor((now - t) / 3_600_000) : null;
}
export const BACKUP_STALE_HOURS = 36;
