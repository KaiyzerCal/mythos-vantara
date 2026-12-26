// mavis-video-asset-worker — stage 3 of the video pipeline.
//
// Walks productions that have been storyboarded and fills in each beat's
// picture and voiceover, then hands the production to the composition stage.
//
// Runs on cron rather than inline because a production is minutes of wall clock
// across several paid providers — far past an edge function's budget. Each tick
// does a bounded slice of the work and returns; the next tick continues. That
// is the same shape mavis-action-processor already runs on.
//
// Every scheduling decision (what to generate, what to retry, when a production
// is finished, when to stop spending) lives in _shared/videoAssets.ts so it can
// be unit-tested. This file is the loop and the I/O around those decisions.
//
// Actions:
//   tick — cron entry; advances the oldest productions with work outstanding
//   run  — { production_id } advance one production now

import { operatorServe } from "../_shared/guard.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { submitVideoCascade, videoPollHandlers } from "../_shared/providers.ts";
import { FORMAT_DIMENSIONS, type VideoFormat } from "../_shared/storyboard.ts";
import {
  type AvatarProfile,
  normalizeAvatarProfile,
  presetByKey,
  styleVisualPrompt,
  imageProviderFor,
  videoProviderFor,
} from "../_shared/avatarProfile.ts";
import { buildComposition, type CompositionBeat } from "../_shared/composition.ts";
import {
  selectBeatsToProcess,
  nextProductionStatus,
  beatNeeds,
  beatAudioPath,
  MAX_BEAT_ATTEMPTS,
  type BeatRow,
  type ProductionRow,
} from "../_shared/videoAssets.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const sb = createClient(SUPABASE_URL, SERVICE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
});

// Wall-clock budget for one tick. Leaves room to write results back and
// respond before the platform cuts the invocation off mid-update.
const TICK_BUDGET_MS = 100_000;
// Beats attempted per production per tick. Small enough that one slow provider
// cannot consume the whole tick, large enough that a short video finishes in
// one or two passes.
const BEATS_PER_TICK = 4;
const PRODUCTIONS_PER_TICK = 2;
// Signed asset URLs must outlive composition and render comfortably.
const ASSET_URL_TTL = 60 * 60 * 24 * 30;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

interface ProductionFull extends ProductionRow {
  user_id: string;
  format: VideoFormat;
  voice_id: string | null;
  title: string;
  status: string;
  render_id: string | null;
  avatar_key: string | null;
  persona_id: string | null;
}

/**
 * Resolve the identity a production was planned under.
 *
 * The producer wrote both the persona row id (when the identity was forged) and
 * the preset key (which is all a not-yet-forged preset has). The row wins when
 * present, because the operator may have edited it since.
 */
async function loadProfile(production: ProductionFull): Promise<AvatarProfile | null> {
  if (production.persona_id) {
    const { data } = await sb
      .from("personas")
      .select("id,name,avatar_key,system_prompt,voice_id,voice_settings,voice_style," +
              "content_niche,rendering_style,overlay_style,domain_tags,asset_paths")
      .eq("id", production.persona_id)
      .maybeSingle();
    const row = data as unknown as Record<string, unknown> | null;
    if (row) return normalizeAvatarProfile(row);
  }
  return presetByKey(production.avatar_key);
}

async function generateImage(
  prompt: string,
  format: VideoFormat,
  profile: AvatarProfile | null = null,
): Promise<string> {
  const { width, height } = FORMAT_DIMENSIONS[format];
  const provider = imageProviderFor(profile);
  const res = await fetch(`${SUPABASE_URL}/functions/v1/mavis-image-gen`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${SERVICE_KEY}` },
    body: JSON.stringify({
      prompt,
      width,
      height,
      size: `${width}x${height}`,
      aspect_ratio: format,
      quality: "high",
      // Undefined leaves the automatic cascade in charge, which is the default
      // for every identity that has not pinned a provider — see avatarProfile.
      ...(provider ? { provider } : {}),
    }),
    signal: AbortSignal.timeout(120_000),
  });
  const data = await res.json().catch(() => ({})) as Record<string, unknown>;
  if (!res.ok || !data.url) {
    throw new Error(String(data.error ?? `image generation failed (${res.status})`));
  }
  return String(data.url);
}

/**
 * Narration is returned by mavis-tts as base64 in JSON, which cannot be handed
 * to a renderer. Persist it and give back a URL the composition can reference.
 */
async function generateNarration(
  text: string,
  voiceId: string | null,
  userId: string,
  productionId: string,
  idx: number,
): Promise<string> {
  const res = await fetch(`${SUPABASE_URL}/functions/v1/mavis-tts`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${SERVICE_KEY}` },
    body: JSON.stringify({ text, ...(voiceId ? { voice_id: voiceId } : {}) }),
    signal: AbortSignal.timeout(90_000),
  });
  const data = await res.json().catch(() => ({})) as Record<string, unknown>;
  if (!res.ok || !data.audioContent) {
    throw new Error(String(data.error ?? `narration failed (${res.status})`));
  }

  const bytes = Uint8Array.from(atob(String(data.audioContent)), (c) => c.charCodeAt(0));
  const path = beatAudioPath(userId, productionId, idx);
  const { error: upErr } = await sb.storage
    .from("vault-media")
    .upload(path, bytes, { contentType: "audio/mpeg", upsert: true });
  if (upErr) throw new Error(`could not store narration: ${upErr.message}`);

  // vault-media is private, so a public URL would 404 — sign it.
  const { data: signed } = await sb.storage
    .from("vault-media")
    .createSignedUrl(path, ASSET_URL_TTL);
  if (!signed?.signedUrl) throw new Error("could not sign narration URL");
  return signed.signedUrl;
}

/**
 * Submit or poll a per-beat video clip. Returns a URL only once ready.
 *
 * VideoGenResult's status is only "processing" | "complete" — a provider
 * failure surfaces as a thrown error, not a status, so anything that is not
 * complete is simply still running.
 *
 * The job identifier is request_id for every provider except veo, which uses
 * operation_name. Each poll handler takes its own provider's id form, so
 * storing whichever one came back and handing it straight back works for all
 * of them. fal's poll defaults to the same model its submit defaults to, so
 * the model does not need storing — but that is a coupling: if a caller ever
 * passes a non-default model to submitVideoCascade, the model must be
 * persisted alongside the job id too.
 */
async function advanceVideoBeat(
  beat: BeatRow,
  production: ProductionFull,
  profile: AvatarProfile | null = null,
): Promise<{ url?: string; provider?: string; job_id?: string; pending: boolean }> {
  if (beat.provider_job_id && beat.provider) {
    const poll = videoPollHandlers[beat.provider];
    if (!poll) throw new Error(`no poll handler for provider "${beat.provider}"`);
    const r = await poll(beat.provider_job_id);
    if (r.status === "complete" && r.url) return { url: r.url, pending: false };
    return { pending: true };
  }

  const videoProvider = videoProviderFor(profile);
  const r = await submitVideoCascade({
    // Same visual register as the stills path — a production that switches
    // between photoreal and stylized frames mid-piece reads as broken.
    prompt: styleVisualPrompt(beat.visual_prompt, profile),
    duration: Math.max(1, Math.round(beat.seconds)),
    aspect_ratio: production.format,
    ...(videoProvider ? { provider: videoProvider } : {}),
  });
  if (r.status === "complete" && r.url) return { url: r.url, pending: false };

  const jobId = r.request_id ?? r.operation_name;
  if (r.status === "processing" && jobId) {
    return { provider: r.provider, job_id: jobId, pending: true };
  }
  throw new Error("video generation returned neither a clip nor a job id");
}

/** Work one beat as far as it can go this tick. Returns paid calls made. */
async function processBeat(
  beat: BeatRow,
  production: ProductionFull,
  profile: AvatarProfile | null = null,
): Promise<number> {
  const needs = beatNeeds(beat, production);
  const patch: Record<string, unknown> = {};
  let spent = 0;
  const problems: string[] = [];

  if (needs.visual) {
    try {
      if (production.visual_mode === "video") {
        const r = await advanceVideoBeat(beat, production, profile);
        spent += beat.provider_job_id ? 0 : 1;
        if (r.url) {
          patch.asset_url = r.url;
          patch.provider_job_id = null;
        } else {
          if (r.provider) patch.provider = r.provider;
          if (r.job_id) patch.provider_job_id = r.job_id;
        }
      } else {
        patch.asset_url = await generateImage(
          styleVisualPrompt(beat.visual_prompt, profile), production.format, profile,
        );
        spent += 1;
      }
    } catch (e) {
      problems.push(`visual: ${(e as Error).message}`);
    }
  }

  if (needs.audio) {
    try {
      patch.audio_url = await generateNarration(
        beat.narration, production.voice_id ?? profile?.voice_id ?? null,
        production.user_id, production.id, beat.idx,
      );
      spent += 1;
    } catch (e) {
      problems.push(`narration: ${(e as Error).message}`);
    }
  }

  // An attempt is counted whenever real work was tried, so a persistently
  // failing beat runs out of attempts instead of retrying forever. Polling an
  // in-flight job is not an attempt — it has already been paid for.
  const isPoll = production.visual_mode === "video" && !!beat.provider_job_id && needs.visual;
  const attempts = isPoll ? beat.attempts : beat.attempts + 1;

  const merged: BeatRow = { ...beat, ...(patch as Partial<BeatRow>), attempts };
  const stillNeeds = beatNeeds(merged, production);
  const settled = !stillNeeds.visual && !stillNeeds.audio;

  patch.attempts = attempts;
  patch.error_message = problems.length ? problems.join("; ").slice(0, 500) : null;
  patch.status = settled
    ? "ready"
    : attempts >= MAX_BEAT_ATTEMPTS && problems.length
      ? "failed"
      : "generating";

  await sb.from("mavis_video_beats").update(patch).eq("id", beat.id);
  return spent;
}

async function callHyperframes(userId: string, body: Record<string, unknown>) {
  const res = await fetch(`${SUPABASE_URL}/functions/v1/mavis-hyperframes`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${SERVICE_KEY}` },
    body: JSON.stringify({ ...body, user_id: userId }),
    signal: AbortSignal.timeout(30_000),
  });
  const data = await res.json().catch(() => ({})) as Record<string, unknown>;
  if (!res.ok) throw new Error(String(data.error ?? `mavis-hyperframes ${res.status}`));
  return data;
}

/**
 * Build the timeline from finished beats and hand it to the renderer.
 *
 * The composition is derived from beats every time rather than stored, so a
 * revised beat simply produces a different video on the next pass — there is
 * no second copy of the plan to keep in step.
 */
async function composeProduction(production: ProductionFull): Promise<Record<string, unknown>> {
  const { data: rows } = await sb
    .from("mavis_video_beats")
    .select("idx,narration,on_screen_text,seconds,asset_url,audio_url")
    .eq("production_id", production.id)
    .order("idx", { ascending: true });

  const beats = (rows ?? []) as CompositionBeat[];
  if (beats.length === 0) {
    await sb.from("mavis_video_productions")
      .update({ status: "failed", error_message: "This production has no beats to compose." })
      .eq("id", production.id);
    return { production_id: production.id, status: "failed" };
  }

  const composition = buildComposition({
    production_id: production.id,
    title: production.title,
    format: production.format,
    visual_mode: production.visual_mode,
    beats,
  });

  try {
    const render = await callHyperframes(production.user_id, {
      action: "render",
      composition_html: composition.html,
      assets: composition.assets,
      width: composition.width,
      height: composition.height,
      fps: composition.fps,
    });
    await sb.from("mavis_video_productions")
      .update({ status: "rendering", render_id: String(render.id), error_message: null })
      .eq("id", production.id);
    return {
      production_id: production.id,
      status: "rendering",
      render_id: render.id,
      seconds: composition.total_seconds,
      // Surfaced rather than swallowed: mavis-hyperframes forwards at most 20
      // asset URLs, and a long production references more than that. The HTML
      // still points at every asset by absolute URL, so this is only a
      // preload hint being truncated — but if the render service turns out to
      // require declared assets, this is the number that explains why a long
      // video came back with missing scenes.
      undeclared_assets: composition.asset_overflow,
    };
  } catch (e) {
    const message = (e as Error).message ?? "render submission failed";
    // A missing render service is the expected failure until that container
    // exists, so say so plainly instead of leaving a bare HTTP error.
    const hint = /HYPERFRAMES_RENDER_URL/.test(message)
      ? " — the HyperFrames render service is not configured yet; see DEPLOYMENT.md."
      : "";
    await sb.from("mavis_video_productions")
      .update({ status: "failed", error_message: (message + hint).slice(0, 500) })
      .eq("id", production.id);
    return { production_id: production.id, status: "failed", error: message + hint };
  }
}

/** Poll an in-flight render and store the finished film. */
async function pollRender(production: ProductionFull): Promise<Record<string, unknown>> {
  if (!production.render_id) {
    // Nothing to poll — drop back so the next tick recomposes.
    await sb.from("mavis_video_productions")
      .update({ status: "composing" }).eq("id", production.id);
    return { production_id: production.id, status: "composing" };
  }

  try {
    const r = await callHyperframes(production.user_id, { action: "status", id: production.render_id });
    if (r.status === "ready" && r.render_url) {
      await sb.from("mavis_video_productions")
        .update({ status: "ready", output_url: String(r.render_url), error_message: null })
        .eq("id", production.id);

      // Land it in the gallery alongside everything else the operator makes.
      await sb.from("vault_media").insert({
        user_id: production.user_id,
        file_name: production.title || "video production",
        file_url: String(r.render_url),
        file_type: "video/mp4",
        description: `MAVIS video production (${production.production_type}, ${production.format})`,
        tags: ["generated", "video-production", production.production_type],
      });

      return { production_id: production.id, status: "ready", output_url: r.render_url };
    }
    if (r.status === "failed") {
      await sb.from("mavis_video_productions")
        .update({ status: "failed", error_message: String(r.error_message ?? "render failed").slice(0, 500) })
        .eq("id", production.id);
      return { production_id: production.id, status: "failed" };
    }
    return { production_id: production.id, status: "rendering" };
  } catch (e) {
    // A transient status error should not fail a render that may still be
    // running — leave it rendering and try again next tick.
    return { production_id: production.id, status: "rendering", note: (e as Error).message };
  }
}

async function runProduction(production: ProductionFull, deadline: number): Promise<Record<string, unknown>> {
  if (production.status === "composing") return await composeProduction(production);
  if (production.status === "rendering") return await pollRender(production);

  const { data: beatRows } = await sb
    .from("mavis_video_beats")
    .select("id,idx,narration,visual_prompt,seconds,asset_url,audio_url,provider,provider_job_id,status,attempts")
    .eq("production_id", production.id)
    .order("idx", { ascending: true });

  const beats = (beatRows ?? []) as BeatRow[];
  const queue = selectBeatsToProcess(beats, production, { limit: BEATS_PER_TICK });

  if (queue.length === 0 && beats.length > 0) {
    // Nothing actionable — either finished, out of budget, or out of attempts.
    const decision = nextProductionStatus(beats, production);
    await sb.from("mavis_video_productions")
      .update({ status: decision.status, error_message: decision.error_message })
      .eq("id", production.id);
    return { production_id: production.id, processed: 0, status: decision.status };
  }

  await sb.from("mavis_video_productions")
    .update({ status: "generating" })
    .eq("id", production.id);

  // Loaded once per tick, not per beat: every beat in a production shares one
  // identity, and re-reading it four times would be four queries for one answer.
  const profile = await loadProfile(production);

  let spent = 0;
  let processed = 0;
  for (const beat of queue) {
    if (Date.now() > deadline) break;
    spent += await processBeat(beat, production, profile);
    processed++;
  }

  if (spent > 0) {
    await sb.from("mavis_video_productions")
      .update({ generations_used: production.generations_used + spent })
      .eq("id", production.id);
  }

  // Re-read rather than reasoning from local state: processBeat has written
  // each beat individually and a concurrent revise_beat may have landed.
  const { data: after } = await sb
    .from("mavis_video_beats")
    .select("id,idx,narration,visual_prompt,seconds,asset_url,audio_url,provider,provider_job_id,status,attempts")
    .eq("production_id", production.id)
    .order("idx", { ascending: true });

  const decision = nextProductionStatus(
    (after ?? []) as BeatRow[],
    { ...production, generations_used: production.generations_used + spent },
  );
  await sb.from("mavis_video_productions")
    .update({ status: decision.status, error_message: decision.error_message })
    .eq("id", production.id);

  return {
    production_id: production.id,
    title: production.title,
    processed,
    generations: spent,
    status: decision.status,
  };
}

const PRODUCTION_COLUMNS =
  "id,user_id,title,production_type,visual_mode,format,voice_id," +
  "generation_budget,generations_used,status,render_id,avatar_key,persona_id";

const serve = operatorServe();
serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  // Service-role only: this spends money, so it is not reachable with a user
  // JWT. Operators drive it through MAVIS, which calls with the service key.
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (token !== SERVICE_KEY) return json({ error: "unauthorized" }, 401);

  const body = await req.json().catch(() => ({})) as Record<string, unknown>;
  const deadline = Date.now() + TICK_BUDGET_MS;

  try {
    if (body.action === "run") {
      const id = String(body.production_id ?? "").trim();
      if (!id) return json({ error: "production_id is required" }, 400);
      const { data } = await sb
        .from("mavis_video_productions").select(PRODUCTION_COLUMNS).eq("id", id).maybeSingle();
      if (!data) return json({ error: "Production not found" }, 404);
      // `as unknown as` rather than a direct cast: this client is untyped, so
      // supabase-js cannot resolve PRODUCTION_COLUMNS against a generated
      // Database type and infers GenericStringError. That does not overlap
      // ProductionFull, and TS2352 rejects the one-step cast — which is what
      // deno-check caught.
      return json({ ok: true, results: [await runProduction(data as unknown as ProductionFull, deadline)] });
    }

    const { data: due } = await sb
      .from("mavis_video_productions")
      .select(PRODUCTION_COLUMNS)
      .in("status", ["storyboarded", "generating", "composing", "rendering"])
      .order("updated_at", { ascending: true })
      .limit(PRODUCTIONS_PER_TICK);

    const results: Record<string, unknown>[] = [];
    for (const production of (due ?? []) as unknown as ProductionFull[]) {
      if (Date.now() > deadline) break;
      results.push(await runProduction(production, deadline));
    }
    return json({ ok: true, examined: due?.length ?? 0, results });
  } catch (e) {
    console.error("mavis-video-asset-worker", e);
    return json({ error: (e as Error).message ?? "Unhandled error" }, 500);
  }
});
