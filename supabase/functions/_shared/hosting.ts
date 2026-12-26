// Where generated sites get hosted. Cloudflare credentials come from function secrets only.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { blake3 } from "https://esm.sh/@noble/hashes@1.4.0/blake3";
import { chooseProvider, type ManifestStore, type PagesDeps } from "./cloudflarePages.ts";

export const hostingProvider = () =>
  chooseProvider({
    forced: Deno.env.get("HOSTING_PROVIDER"),
    token: Deno.env.get("CLOUDFLARE_API_TOKEN"),
    accountId: Deno.env.get("CLOUDFLARE_ACCOUNT_ID"),
  });

export function pagesDeps(): PagesDeps {
  const token = Deno.env.get("CLOUDFLARE_API_TOKEN") ?? "";
  const accountId = Deno.env.get("CLOUDFLARE_ACCOUNT_ID") ?? "";
  if (!token || !accountId) throw new Error("Set the CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID secrets");
  return {
    token,
    accountId,
    fetch,
    hash: (base64, extension) =>
      Array.from(blake3(new TextEncoder().encode(base64 + extension)) as Uint8Array)
        .map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32),
  };
}

export const micrositeProject = () => Deno.env.get("CLOUDFLARE_MICROSITE_PROJECT") || "vantara-sites";

const BUCKET = "hosting-manifests";

/** The shared project's file list, kept in a private bucket. One deploy at a time. */
export function manifestStore(project: string): ManifestStore {
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const path = `${project}.json`;
  return {
    async load() {
      await sb.storage.createBucket(BUCKET, { public: false }); // already existing is fine
      const { data: found, error: listError } = await sb.storage.from(BUCKET).list("", { search: path });
      if (listError) throw new Error(`Could not read the hosting manifest: ${listError.message}`);
      if (!found?.some((f: { name: string }) => f.name === path)) return {};
      // A failed read must stop the deploy: publishing without the list would take every other site down.
      const { data, error } = await sb.storage.from(BUCKET).download(path);
      if (error || !data) throw new Error(`Could not read the hosting manifest: ${error?.message}`);
      return JSON.parse(await data.text());
    },
    async save(manifest) {
      const { error } = await sb.storage.from(BUCKET)
        .upload(path, new Blob([JSON.stringify(manifest)], { type: "application/json" }), { upsert: true });
      if (error) throw new Error(`Could not save the hosting manifest: ${error.message}`);
    },
  };
}
