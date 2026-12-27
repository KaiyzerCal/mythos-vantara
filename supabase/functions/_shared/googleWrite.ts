// Sending mail and creating events through Composio. The direct Google OAuth connection these actions were written for
// was never set up, so an approved email or event failed with "not connected" while Composio was connected.
import { composioReady, composioRun } from "./composio.ts";

/** Returns undefined when this is not one of ours, so the caller carries on with its direct path. */
export async function writeViaComposio(uid: string, type: string, p: Record<string, unknown>): Promise<Record<string, unknown> | undefined> {
  if ((type === "draft_email" || type === "send_email") && (await composioReady(uid, "gmail"))) {
    // A threaded reply needs the direct path; do not silently send it as a new message.
    if (p.reply_to_message_id) return undefined;
    const { to, subject, body, cc, bcc } = p as Record<string, string>;
    if (!to || !subject || !body) throw new Error("draft_email payload must include: to, subject, body");
    const list = (v?: string) => String(v ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    const sent = await composioRun(uid, "GMAIL_SEND_EMAIL", {
      recipient_email: to, subject, body,
      ...(cc ? { cc: list(cc) } : {}), ...(bcc ? { bcc: list(bcc) } : {}),
    });
    return { messageId: String(sent?.id ?? sent?.response_data?.id ?? ""), timestamp: new Date().toISOString(), via: "gmail" };
  }
  if ((type === "schedule_event" || type === "create_event") && (await composioReady(uid, "googlecalendar"))) {
    const { title, start, end, description, location, attendees } = p as Record<string, any>;
    if (!title || !start || !end) throw new Error("schedule_event payload must include: title, start, end");
    const minutes = Math.max(15, Math.round((Date.parse(end) - Date.parse(start)) / 60_000));
    if (!Number.isFinite(minutes)) throw new Error("start and end must be dates");
    // A time with no offset is the operator's own clock; one with an offset is converted to it.
    const local = /(Z|[+-]\d\d:?\d\d)$/.test(start)
      ? new Date(start).toLocaleString("sv-SE", { timeZone: "America/New_York" }).replace(" ", "T")
      : String(start);
    const r = await composioRun(uid, "GOOGLECALENDAR_CREATE_EVENT", {
      calendar_id: "primary", summary: title, start_datetime: local, timezone: "America/New_York",
      event_duration_hour: Math.floor(minutes / 60), event_duration_minutes: minutes % 60,
      ...(description ? { description } : {}), ...(location ? { location } : {}),
      ...(attendees?.length ? { attendees } : {}),
    });
    const ev = r?.response_data ?? r?.event ?? r;
    return { eventId: ev?.id ?? null, htmlLink: ev?.htmlLink ?? null, summary: title, timestamp: new Date().toISOString() };
  }
  return undefined;
}
