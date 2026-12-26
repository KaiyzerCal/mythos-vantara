// MAVIS Code Deploy — MAVIS writes code, this deploys it to Cloudflare Pages (docs/HOSTING.md).
// The code → deploy loop: generate → preview → ship, no manual steps.
//
// Request body:
//   { files: { "index.html": "<html>...</html>", "style.css": "..." }, title?: string }
//   OR { html: string, title?: string }  — single page shorthand
//
// Returns: { url, site_id, deploy_id, provider: "cloudflare", files }
//
// Requires: CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID in the function secrets.

import { operatorServe } from "../_shared/guard.ts";
import { deployMicrosite } from "../_shared/cloudflarePages.ts";
import { manifestStore, micrositeProject, pagesDeps } from "../_shared/hosting.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const SB_URL         = Deno.env.get("SUPABASE_URL")!;
const SB_KEY         = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const serve = operatorServe();
serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    const auth = req.headers.get("Authorization") ?? "";
    const sb = createClient(SB_URL, SB_KEY);
    const { data: { user }, error } = await sb.auth.getUser(auth.replace("Bearer ", ""));
    if (error || !user) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const body  = await req.json().catch(() => ({}));
    const title = String(body.title ?? "MAVIS Deploy");

    // Normalize to files map
    let files: Record<string, string> = {};
    if (typeof body.html === "string") {
      files["index.html"] = body.html;
    } else if (body.files && typeof body.files === "object") {
      files = body.files;
    }

    if (!Object.keys(files).length) {
      return new Response(
        JSON.stringify({ error: "Provide { html: '...' } or { files: { 'index.html': '...' } }" }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    // Ensure there's an index.html
    if (!files["index.html"]) {
      const firstHtml = Object.entries(files).find(([k]) => k.endsWith(".html"));
      if (firstHtml) files["index.html"] = firstHtml[1];
    }

    // Quick deploys are microsites: one shared project, not a project each.
    const project = micrositeProject();
    const { url, project: siteId, deploymentId: deployId } =
      await deployMicrosite(pagesDeps(), manifestStore(project), project, title, files, `v${Date.now()}`);

    // Log deploy to DB
    await sb.from("website_projects").insert({
      user_id: user.id,
      project_name: title,
      status: "published",
      preview_url: url,
      pages_count: Object.keys(files).length,
    }).then(undefined, () => {/* non-fatal */});

    return new Response(
      JSON.stringify({ url, site_id: siteId, deploy_id: deployId, provider: "cloudflare", files: Object.keys(files) }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  } catch (e: any) {
    console.error("[mavis-code-deploy]", e.message);
    return new Response(JSON.stringify({ error: e.message }), {
      status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
