// A quest's deadline column is a timestamp. create_quest and update_quest silently dropped it, so every quest MAVIS made
// (including the System's daily quests) had no deadline: they never expired, no penalty ever fired and no new set was issued.

/** An ISO timestamp for a usable deadline, or null for empty or unparseable input. Accepts ISO strings, dates and epoch ms. */
export function parseDeadline(v: unknown): string | null {
  if (v === null || v === undefined || v === "") return null;
  const d = v instanceof Date ? v : new Date(typeof v === "number" ? v : String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
