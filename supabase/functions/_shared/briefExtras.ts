// The parts of the morning brief that act: a gate to take on, a pattern to confirm, and follow-ups ready to approve.
import { callWithFallback } from "./providers.ts";
import { proposeQuest } from "./neglectQuests.ts";
import { loadNeglectedList } from "./skillCoverageLoad.ts";
import { PATTERN_HEADER, nyDate } from "./system.ts";
import { remember } from "./thread.ts";

export const keys = () => ({
  openai: Deno.env.get("OPENAI_API") ?? Deno.env.get("OPENAI_API_KEY") ?? "",
  claude: Deno.env.get("ANTHROPIC_API_KEY") ?? "",
  grok: Deno.env.get("GROK_API_KEY") ?? Deno.env.get("XAI_API_KEY") ?? "",
  gemini: Deno.env.get("GEMINI_API_KEY") ?? "",
  groq: Deno.env.get("GROQ_API_KEY") ?? "",
});

export async function telegram(body: Record<string, unknown>): Promise<boolean> {
  const token = Deno.env.get("TELEGRAM_BOT_TOKEN"), chat = Deno.env.get("TELEGRAM_OPERATOR_CHAT_ID");
  if (!token || !chat) return false;
  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chat, ...body }),
    signal: AbortSignal.timeout(10_000),
  });
  return res.ok;
}

/** Queues an action behind an Approve button, once per marker. Nothing runs until it is tapped. */
export async function queueForApproval(sb: any, uid: string, a: { type: string; marker: string; payload: Record<string, unknown>; text: string; yes: string; no: string }): Promise<boolean> {
  const { data: seen } = await sb.from("mavis_action_queue").select("id").eq("user_id", uid).eq("source_context", a.marker).limit(1);
  if (seen?.length) return false;
  const { data: row, error } = await sb.from("mavis_action_queue").insert({
    user_id: uid, action_type: a.type, action_payload: a.payload, source_context: a.marker,
    source_system: "morning-brief", autonomy_tier: "approve", status: "pending", priority: 5,
  }).select("id").single();
  if (error) throw new Error(error.message);
  return await telegram({
    text: a.text,
    reply_markup: { inline_keyboard: [[{ text: a.yes, callback_data: `approve:${row.id}` }, { text: a.no, callback_data: `reject:${row.id}` }]] },
  });
}

/** A skill that has gone quiet, offered as today's gate. */
export async function offeredGate(sb: any, uid: string): Promise<string | null> {
  const [first] = await loadNeglectedList(sb, uid);
  return first ? proposeQuest(first).title : null;
}

/** One pattern in the week's journal and quests, asked as a question so the operator can correct it. */
export async function weeklyPattern(sb: any, uid: string, now: Date): Promise<boolean> {
  const since = new Date(now.getTime() - 7 * 86_400_000).toISOString();
  const [journal, log] = await Promise.all([
    sb.from("journal_entries").select("title,content,mood,created_at").eq("user_id", uid).gte("created_at", since).order("created_at").limit(20),
    sb.from("activity_log").select("event_type,description,created_at").eq("user_id", uid).gte("created_at", since)
      .in("event_type", ["quest_completed", "quest_failed", "health_xp", "skill_up"]).order("created_at").limit(200),
  ]);
  const lines = [
    ...(journal.data ?? []).map((j: any) => `JOURNAL ${nyDate(new Date(j.created_at))} (${j.mood ?? "no mood"}): ${j.title} — ${String(j.content ?? "").slice(0, 400)}`),
    ...(log.data ?? []).map((e: any) => `${e.event_type} ${nyDate(new Date(e.created_at))}: ${String(e.description ?? "").slice(0, 120)}`),
  ];
  if (lines.length < 5) return false;
  const said = (await callWithFallback("claude", [{ role: "user", content: lines.join("\n") }],
    "You are a psychologist reading one week of one person's own records. Name one behaviour pattern the records clearly show, " +
    "useful to them and not flattering. Under 70 words: the pattern, then the dated evidence for it. Use only what is written; " +
    "journal entries may be fiction the person is authoring, so never read a story as a real act. If there is no clear pattern, reply NONE.",
    keys())).content?.trim();
  if (!said || /^none\b/i.test(said)) return false;
  const text = `${PATTERN_HEADER}\n${said}\n\nIs that right? Reply to correct me.`;
  if (!(await telegram({ text }))) return false;
  await remember(sb, uid, "(weekly pattern)", text);
  return true;
}

/** Drafts an email for each contact due a follow-up and queues it behind an Approve button. Nothing sends by itself. */
export async function followUpDrafts(sb: any, uid: string, now: Date, max = 3): Promise<number> {
  const { data: due, error } = await sb.from("contacts").select("id,name,email,company,relationship_type,notes,follow_up_date,last_contact_at")
    .eq("user_id", uid).not("email", "is", null).lte("follow_up_date", nyDate(now)).order("follow_up_date").limit(20);
  if (error) throw new Error(error.message);
  let made = 0;
  for (const c of due ?? []) {
    if (made >= max) break;
    // One draft per follow-up date, whether it was approved, rejected or left.
    const marker = `followup:${c.id}:${c.follow_up_date}`;
    const { data: seen } = await sb.from("mavis_action_queue").select("id").eq("user_id", uid).eq("source_context", marker).limit(1);
    if (seen?.length) continue;
    const raw = (await callWithFallback("claude",
      [{ role: "user", content: `Name: ${c.name}\nCompany: ${c.company ?? ""}\nRelationship: ${c.relationship_type ?? ""}\nLast contact: ${c.last_contact_at ?? "unknown"}\nNotes: ${String(c.notes ?? "").slice(0, 800)}` }],
      "Write a short, warm follow-up email from Cal to this person. Use only facts given; invent no meetings, offers, prices or dates. " +
      "First line 'SUBJECT: ...', a blank line, then the body, signed 'Cal'.", keys())).content?.trim() ?? "";
    const m = raw.match(/^SUBJECT:\s*(.+)\n+([\s\S]+)$/i);
    if (!m) continue;
    const payload = { to: c.email, subject: m[1].trim(), body: m[2].trim().slice(0, 2500) };
    await queueForApproval(sb, uid, {
      type: "draft_email", marker, payload,
      text: `Follow-up ready for ${c.name}\nTo: ${payload.to}\nSubject: ${payload.subject}\n\n${payload.body}`, yes: "✅ Send", no: "❌ Discard",
    });
    made++;
  }
  return made;
}
