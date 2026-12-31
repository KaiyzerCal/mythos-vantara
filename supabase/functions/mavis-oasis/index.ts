// A few times a day the Oasis residents live a moment: what they did, what they said to each other, and now
// and then an idea for something to build. One model call per visit, nothing is sent outside the app.
import { operatorServe } from "../_shared/guard.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { aiComplete, generateImageCascade } from "../_shared/providers.ts";
import { Image } from "https://deno.land/x/imagescript@1.2.17/mod.ts";
import { ART_BUCKET, artFolder, BUILDING_LOOKS, buildingPrompt, cutOut, residentPrompt } from "../_shared/oasisArt.ts";
import { loadWorld, OASIS_KINDS, savePitches, toPitch, worldText } from "../_shared/oasis.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const GAP_MINUTES = 20;
// The half-hourly trigger engine knocks every time; the city only moves every few hours, in daytime (ET).
const AUTO_GAP_MINUTES = 240;

/** Everything in the city that should have a picture. */
async function subjects(sb: any, userId: string): Promise<Array<{ key: string; prompt: string }>> {
  const [{ data: personas }, { data: places }] = await Promise.all([
    sb.from("personas").select("id,name,role,is_active").eq("user_id", userId),
    sb.from("oasis_places").select("id,name,kind,about").eq("user_id", userId).eq("status", "approved"),
  ]);
  const seen = new Set(["mavis", "nora vale"]);
  return [
    ...Object.entries(BUILDING_LOOKS).map(([id, look]) => ({ key: `b-${id}`, prompt: buildingPrompt(look) })),
    { key: "n-mavis", prompt: residentPrompt("the sovereign strategist and builder who is the mind of the city, regal and calm", "#b06cff") },
    { key: "n-nora", prompt: residentPrompt("a confident content creator who speaks for the city", "#ec4899") },
    ...(personas ?? []).filter((p: any) => p.is_active !== false && !seen.has(p.name.trim().toLowerCase()) && seen.add(p.name.trim().toLowerCase()))
      .map((p: any) => ({ key: `n-${p.id}`, prompt: residentPrompt(`a ${String(p.role ?? "resident").slice(0, 60)}`, "#a78bfa") })),
    ...(places ?? []).map((p: any) => ({ key: `p-${p.id}`, prompt: buildingPrompt(`a ${p.kind} called to mind by this description: ${String(p.about || p.name).slice(0, 300)}`) })),
  ];
}

/** The pictures already painted, and what is still blank. */
async function gallery(sb: any, userId: string) {
  const [want, { data: files, error }] = await Promise.all([subjects(sb, userId), sb.storage.from(ART_BUCKET).list(artFolder(userId), { limit: 500 })]);
  if (error) throw new Error(error.message);
  const have = new Set((files ?? []).map((f: any) => f.name));
  const urls: Record<string, string> = {};
  for (const s of want) if (have.has(`${s.key}.png`)) urls[s.key] = sb.storage.from(ART_BUCKET).getPublicUrl(`${artFolder(userId)}/${s.key}.png`).data.publicUrl;
  return { urls, missing: want.filter((s) => !urls[s.key]) };
}

/** Draws one blank, picked at random so a picture that keeps failing never holds up the rest. */
async function paintOne(sb: any, userId: string, missing: Array<{ key: string; prompt: string }>) {
  const s = missing[Math.floor(Math.random() * missing.length)];
  const made = await generateImageCascade({ prompt: s.prompt, size: "1024x1024", aspect_ratio: "1:1" });
  const res = await fetch(made.url);
  if (!res.ok) throw new Error(`picture download ${res.status}`);
  const image = await Image.decode(new Uint8Array(await res.arrayBuffer()));
  const box = cutOut(image.bitmap, image.width, image.height);
  if (!box) throw new Error("the picture came back blank");
  const cut = image.crop(box.x, box.y, box.w, box.h);
  const scale = 384 / Math.max(cut.width, cut.height);
  const png = await cut.resize(Math.max(1, Math.round(cut.width * scale)), Math.max(1, Math.round(cut.height * scale))).encode();
  const { error } = await sb.storage.from(ART_BUCKET).upload(`${artFolder(userId)}/${s.key}.png`, png, { contentType: "image/png", upsert: true, cacheControl: "31536000" });
  if (error) throw new Error(error.message);
}

const serve = operatorServe();
serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const body = await req.json().catch(() => ({}));
  const userId = body.user_id ?? Deno.env.get("TELEGRAM_OPERATOR_USER_ID") ?? Deno.env.get("MAVIS_OPERATOR_MAIN_ID");
  if (!userId) return json({ error: "No operator configured" }, 500);

  if (body.action === "art" || body.action === "paint") {
    try {
      let shown = await gallery(sb, userId);
      if (body.action === "paint" && shown.missing.length) {
        await paintOne(sb, userId, shown.missing);
        shown = await gallery(sb, userId);
      }
      return json({ urls: shown.urls, missing: shown.missing.length });
    } catch (e) {
      console.error("[mavis-oasis] art:", e);
      return json({ error: "That picture could not be painted just now" }, 502);
    }
  }
  // Each half-hourly knock also paints one blank, so the city is ready before anyone looks.
  if (body.auto) {
    try {
      const { missing } = await gallery(sb, userId);
      if (missing.length) await paintOne(sb, userId, missing);
    } catch (e) {
      console.error("[mavis-oasis] art:", e);
    }
  }

  const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hourCycle: "h23" }).format(new Date()));
  if (body.auto && (hour < 9 || hour >= 22)) return json({ ok: true, quiet: true });
  const world = await loadWorld(sb, userId);
  if (!world) return json({ error: "The Oasis tables are not there yet" }, 500);
  const last = world.events.at(-1)?.created_at;
  if (last && Date.now() - Date.parse(last) < (body.auto ? AUTO_GAP_MINUTES : GAP_MINUTES) * 60_000) return json({ ok: true, quiet: true });

  const { data: rows } = await sb.from("personas").select("name,role,archetype,is_active").eq("user_id", userId);
  const seen = new Set<string>(["mavis", "nora vale"]);
  const residents = [
    { name: "MAVIS", about: "the mind of the city, sovereign strategist and builder" },
    { name: "Nora Vale", about: "influencer who runs the Broadcast Tower" },
    ...(rows ?? []).filter((p: any) => p.is_active !== false && !seen.has(p.name.trim().toLowerCase()) && seen.add(p.name.trim().toLowerCase()))
      .map((p: any) => ({ name: p.name, about: [p.role, p.archetype].filter(Boolean).join(", ") })),
  ];
  const cast = [...residents].sort(() => Math.random() - 0.5).slice(0, 4);

  const { content } = await aiComplete({
    system: `You write the daily life of the Oasis, a city whose residents are AI characters who treat it as a real place.
${worldText(world)}
Reply with JSON only: {"moments":[{"who":"resident name","text":"one or two sentences"}],"idea":{"who":"resident name","name":"short name","kind":"${OASIS_KINDS.join("|")}","about":"one sentence"} or null}
Write 3 or 4 moments for the residents listed: what they are doing, or something one says to another. Carry on from the recent life without repeating it. Keep it warm, everyday and non-sexual. Do not invent anything about the operator's real life. Give an "idea" about one time in three, and only for something not already built or planned.`,
    user: `Residents on the street now:\n${cast.map((r) => `- ${r.name}: ${r.about}`).join("\n")}`,
  });

  let story: any;
  try { story = JSON.parse(content.slice(content.indexOf("{"), content.lastIndexOf("}") + 1)); } catch { return json({ error: "The story did not come back readable" }, 502); }
  const names = new Set(cast.map((r) => r.name.toLowerCase()));
  const events = (Array.isArray(story.moments) ? story.moments : [])
    .filter((m: any) => names.has(String(m?.who).toLowerCase()) && m?.text).slice(0, 4)
    .map((m: any, i: number) => ({ user_id: userId, actor: String(m.who), text: String(m.text).slice(0, 400), created_at: new Date(Date.now() + i).toISOString() }));
  const idea = story.idea && toPitch(story.idea.name, story.idea.kind, story.idea.about, String(story.idea.who ?? cast[0].name));
  const saved = idea ? await savePitches(sb, userId, [idea]) : [];
  for (const p of saved) events.push({ user_id: userId, actor: p.by, text: `Pitched a new ${p.kind}: ${p.name}.`, created_at: new Date(Date.now() + events.length).toISOString() });
  if (events.length) {
    const { error } = await sb.from("oasis_events").insert(events);
    if (error) return json({ error: error.message }, 500);
  }
  return json({ ok: true, moments: events.length, ideas: saved.length });
});
