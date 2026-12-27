/**
 * Puts something MAVIS said on its own into the shared chat thread, so a reply to it is read in context.
 * `note` stands in for the user turn that did not happen, which keeps the turns alternating.
 */
export async function remember(sb: any, uid: string, note: string, said: string): Promise<void> {
  const { data: found } = await sb.from("chat_conversations").select("id").eq("user_id", uid)
    .not("title", "ilike", "Council Board%").order("updated_at", { ascending: false }).limit(1).maybeSingle();
  const id = found?.id
    ?? (await sb.from("chat_conversations").insert({ user_id: uid, title: "MAVIS Session" }).select("id").single()).data?.id;
  if (!id) return;
  const at = Date.now();
  const { error } = await sb.from("chat_messages").insert([
    { conversation_id: id, user_id: uid, role: "user", content: note, mode: "TELEGRAM", created_at: new Date(at).toISOString() },
    { conversation_id: id, user_id: uid, role: "assistant", content: said, mode: "TELEGRAM", created_at: new Date(at + 1).toISOString() },
  ]);
  if (error) console.warn("[thread] could not save:", error.message);
  else await sb.from("chat_conversations").update({ updated_at: new Date().toISOString() }).eq("id", id);
}
