// MAVIS Spotify Sync
// Syncs recently played Spotify tracks → reports how many tracks were played recently.

import { operatorServe } from "../_shared/guard.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { resolveAuthedUid } from "../_shared/auth.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

async function refreshSpotifyToken(config: any, adminSb: any, uid: string): Promise<string> {
  if (config.expires_at && config.expires_at > Date.now() / 1000 + 300) return config.access_token;
  const creds = btoa(`${config.client_id}:${config.client_secret}`);
  const res = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: { Authorization: `Basic ${creds}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: config.refresh_token }),
  });
  const data = await res.json();
  if (!data.access_token) throw new Error("Spotify refresh failed");
  const newConfig = {
    ...config,
    access_token: data.access_token,
    expires_at: Math.floor(Date.now() / 1000) + (data.expires_in ?? 3600),
  };
  await adminSb
    .from("mavis_user_integrations")
    .update({ config: newConfig })
    .eq("user_id", uid)
    .eq("provider", "spotify");
  return data.access_token;
}

const serve = operatorServe();
serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

    const adminSb = createClient(supabaseUrl, serviceKey);

    // Auth → uid (real user JWT, or trusted internal caller via service-role key)
    const uid = await resolveAuthedUid(req, adminSb);
    if (!uid) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Get Spotify config from mavis_user_integrations
    const { data: integration } = await adminSb
      .from("mavis_user_integrations")
      .select("config")
      .eq("user_id", uid)
      .eq("provider", "spotify")
      .single();

    if (!integration?.config) {
      return new Response(
        JSON.stringify({ error: "Spotify not connected. Add OAuth credentials in Integrations." }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    const config = integration.config;

    // Refresh token if needed
    const token = await refreshSpotifyToken(config, adminSb, uid);

    // Fetch recently played tracks
    const spotifyRes = await fetch(
      "https://api.spotify.com/v1/me/player/recently-played?limit=50",
      { headers: { Authorization: `Bearer ${token}` } },
    );

    if (!spotifyRes.ok) {
      const errText = await spotifyRes.text();
      throw new Error(`Spotify API error (${spotifyRes.status}): ${errText.slice(0, 200)}`);
    }

    const spotifyData = await spotifyRes.json();
    const items: any[] = spotifyData.items ?? [];

    // Nothing is stored: no table holds plays, and health_metrics is one row per day.
    return new Response(JSON.stringify({ synced: 0, recent: items.length }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err: any) {
    return new Response(JSON.stringify({ error: err.message }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
