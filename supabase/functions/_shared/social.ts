// The social layer of the morning brief: an ally whose bond has gone quiet, and the Sunday council.
import { callWithFallback } from "./providers.ts";
import { keys, telegram } from "./briefExtras.ts";
import { remember } from "./thread.ts";
import { fadingAlly } from "./allies.ts";
import { loadSystem } from "./systemLoad.ts";
import { buildWeek, weekText } from "./system.ts";
import { CREATIVE_PRACTICE_BLOCK } from "./creativePractice.ts";

export async function allyNudge(sb: any, uid: string, now: Date): Promise<boolean> {
  const [allies, profile] = await Promise.all([
    sb.from("allies").select("name,affinity,relationship,updated_at").eq("user_id", uid).limit(200),
    sb.from("profiles").select("display_name,inscribed_name,true_name").eq("id", uid).maybeSingle(),
  ]);
  if (allies.error) throw new Error(allies.error.message);
  const a = fadingAlly(allies.data ?? [], now, Object.values(profile.data ?? {}) as string[]);
  if (!a) return false;
  const text = `◼ THE SYSTEM — a bond is going quiet\nNothing logged with ${a.name} in ${a.quiet} days (bond ${a.affinity ?? 0}).\nReply "reached out to ${a.name}" to log it, or "draft a message to ${a.name}".`;
  if (!(await telegram({ text }))) return false;
  await remember(sb, uid, "(ally nudge)", text);
  return true;
}

/** Three council members, rotating weekly, argue the week and give one verdict. */
export async function sundayCouncil(sb: any, uid: string, now: Date): Promise<boolean> {
  const { data: all, error } = await sb.from("councils").select("name,role,specialty,personality_prompt").eq("user_id", uid).order("name").limit(200);
  if (error) throw new Error(error.message);
  if (!all?.length) return false;
  const week = Math.floor(now.getTime() / (7 * 86_400_000));
  const seats = [...new Set([0, 1, 2].map((i) => (week * 3 + i) % all.length))].map((i) => all[i]);
  const data = await loadSystem(sb, uid, now);
  const said = (await callWithFallback("claude",
    [{ role: "user", content: `THE WEEK\n${weekText(buildWeek({ now, ...data }))}\n\nSEATED\n${seats.map((m: any) => `${m.name} (${m.role ?? ""}; ${m.specialty ?? ""}): ${String(m.personality_prompt ?? "").slice(0, 300)}`).join("\n")}` }],
    "Voice this council reviewing the operator's week. Each seated member gives one or two sharp sentences in their own voice, " +
    "disagreeing where they honestly would. End with 'VERDICT:' and one instruction for next week. Use only the facts given. Under 150 words, plain text." +
    CREATIVE_PRACTICE_BLOCK, keys())).content?.trim();
  if (!said) return false;
  const text = `◼ THE SYSTEM — Sunday council\n\n${said}`;
  if (!(await telegram({ text }))) return false;
  await remember(sb, uid, "(sunday council)", text);
  return true;
}
