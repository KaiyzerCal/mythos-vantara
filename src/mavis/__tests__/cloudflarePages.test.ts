import { describe, expect, it } from "vitest";
import {
  chooseProvider, deployMicrosite, deploySite, safePath, slugify, type Manifest, type PagesDeps,
} from "../../../supabase/functions/_shared/cloudflarePages";

function fakeCloudflare() {
  const calls: { path: string; method: string; auth: string; body: any }[] = [];
  const held = new Set<string>();
  let exists = false;
  const reply = (result: unknown, status = 200) =>
    new Response(JSON.stringify(status === 200 ? { success: true, result } : { success: false, errors: [{ message: "nope" }] }), { status });
  const deps: PagesDeps = {
    token: "api-token",
    accountId: "acct",
    hash: (b64, ext) => `${ext}:${b64}`,
    fetch: (async (url: string, init: RequestInit) => {
      const path = url.replace("https://api.cloudflare.com/client/v4", "");
      const body = init.body instanceof FormData ? Object.fromEntries(init.body.entries())
        : init.body ? JSON.parse(init.body as string) : undefined;
      calls.push({ path, method: init.method ?? "GET", auth: (init.headers as any).Authorization, body });
      if (path === "/accounts/acct/pages/projects") { exists = true; return reply({ subdomain: "site-x1.pages.dev" }); }
      if (path.endsWith("/upload-token")) return reply({ jwt: "jwt" });
      if (path.endsWith("/check-missing")) return reply(body.hashes.filter((h: string) => !held.has(h)));
      if (path.endsWith("/assets/upload")) { body.forEach((a: any) => held.add(a.key)); return reply(null); }
      if (path.endsWith("/upsert-hashes")) return reply(null);
      if (path.endsWith("/deployments")) return reply({ id: "dep1", url: "https://abc.site-x1.pages.dev" });
      return exists ? reply({ subdomain: "site-x1.pages.dev" }) : reply(null, 404);
    }) as unknown as typeof fetch,
  };
  return { deps, calls };
}

describe("cloudflare pages", () => {
  it("creates the project, uploads only new files, then deploys a manifest", async () => {
    const { deps, calls } = fakeCloudflare();
    const files = { "index.html": "hi é", "/css/a.css": "b{}", "_redirects": "/a /b 301" };
    const site = await deploySite(deps, "My Site!", files);
    expect(site).toEqual({ url: "https://site-x1.pages.dev", project: "my-site", deploymentId: "dep1" });
    const upload = calls.find((c) => c.path.endsWith("/assets/upload"))!;
    expect(upload.auth).toBe("Bearer jwt");
    expect(upload.body.map((a: any) => a.metadata.contentType)).toEqual(["text/html; charset=utf-8", "text/css; charset=utf-8"]);
    const form = calls.at(-1)!.body;
    expect(Object.keys(JSON.parse(form.manifest))).toEqual(["/index.html", "/css/a.css"]);
    expect(form._redirects).toBeDefined();

    calls.length = 0;
    await deploySite(deps, "My Site!", files);
    expect(calls.some((c) => c.path.endsWith("/assets/upload"))).toBe(false);
  });

  it("keeps every other microsite, and only the newest three versions of one", async () => {
    const { deps } = fakeCloudflare();
    let saved: Manifest = { "/other/index.html": "keep", "/shop-2/index.html": "keep" };
    const store = { load: async () => ({ ...saved }), save: async (m: Manifest) => { saved = m; } };
    for (const v of ["v1", "v2", "v3", "v4"]) {
      const files: Record<string, string> = v === "v1" ? { "index.html": v, "old.html": v } : { "index.html": v };
      await deployMicrosite(deps, store, "shared", "Shop", files, v);
    }
    expect(Object.keys(saved).sort()).toEqual([
      "/other/index.html", "/shop-2/index.html", "/shop/index.html",
      "/shop/v2/index.html", "/shop/v3/index.html", "/shop/v4/index.html",
    ]);
  });

  it("does not deploy when the manifest cannot be read", async () => {
    const { deps, calls } = fakeCloudflare();
    const store = { load: async () => { throw new Error("storage down"); }, save: async () => {} };
    await expect(deployMicrosite(deps, store, "shared", "a", { "index.html": "x" }, "v1")).rejects.toThrow("storage down");
    expect(calls.some((c) => c.path.endsWith("/deployments"))).toBe(false);
  });

  it("stays on Netlify until Cloudflare is configured, and can be forced back", () => {
    expect(chooseProvider({})).toBe("netlify");
    expect(chooseProvider({ token: "t", accountId: "a" })).toBe("cloudflare");
    expect(chooseProvider({ token: "t", accountId: "a", forced: "netlify" })).toBe("netlify");
  });

  it("rejects path tricks and cleans names", () => {
    expect(() => safePath("../x")).toThrow();
    expect(slugify("  Cal's Gym!! ")).toBe("cal-s-gym");
  });
});
