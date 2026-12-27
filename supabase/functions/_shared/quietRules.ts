// When an unprompted Telegram message is worth interrupting the operator for.
export const DAILY_LIMIT = 6;
export const QUIET_FROM = 22; // New York hour, inclusive
export const QUIET_UNTIL = 7; // New York hour, exclusive

export type Verdict = "send" | "hold" | "drop";

/** The same alert with different counts or ids is still the same alert. */
export function fingerprint(text: string): string {
  return text.toLowerCase().replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}|[0-9]+/g, "#").replace(/[^a-z#]+/g, " ").trim().slice(0, 300);
}

export function nyHour(now: Date): number {
  return Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "2-digit", hourCycle: "h23" }).format(now));
}

/** `recent` is every message logged in the last 20 hours, short of a day so a daily message is not a repeat.
 *  Urgent ones (a meeting about to start) skip the filter; those functions already avoid repeating themselves. */
export function verdict(text: string, recent: { type: string; title: string; sent_at: string }[], now: Date, urgent = false): Verdict {
  if (urgent) return "send";
  const print = fingerprint(text);
  if (recent.some((r) => r.title === print)) return "drop";
  const hour = nyHour(now);
  if (hour >= QUIET_FROM || hour < QUIET_UNTIL) return "hold";
  const today = now.toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  const sentToday = recent.filter((r) => r.type === "telegram_sent" &&
    new Date(r.sent_at).toLocaleDateString("en-CA", { timeZone: "America/New_York" }) === today).length;
  return sentToday >= DAILY_LIMIT ? "hold" : "send";
}
