// Cloudflare Pages Direct Upload, the same calls wrangler makes: upload token, check-missing, upload,
// upsert-hashes, then a deployment that carries only a path -> hash manifest. No imports, so tests can run it.

export interface PagesDeps {
  token: string;
  accountId: string;
  fetch: typeof fetch;
  /** 32 hex characters identifying a file by its base64 content and extension. */
  hash: (base64: string, extension: string) => string;
}

export type Manifest = Record<string, string>;

const API = "https://api.cloudflare.com/client/v4";
const BATCH = 500;
// Sent with the deployment itself, not served as files.
const CONFIG_FILES = ["_headers", "_redirects"];
const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8", css: "text/css; charset=utf-8", js: "application/javascript; charset=utf-8",
  json: "application/json", txt: "text/plain; charset=utf-8", xml: "application/xml", svg: "image/svg+xml",
  webmanifest: "application/manifest+json", md: "text/markdown; charset=utf-8",
};

/** Cloudflare if its secrets are set and nobody forced Netlify; until then nothing changes. */
export function chooseProvider(env: { forced?: string; token?: string; accountId?: string }): "cloudflare" | "netlify" {
  if (env.forced === "netlify" || env.forced === "cloudflare") return env.forced;
  return env.token && env.accountId ? "cloudflare" : "netlify";
}

export function slugify(name: string, max = 58): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, max).replace(/^-+|-+$/g, "") || "site";
}

export function safePath(name: string): string {
  const parts = name.replace(/^\/+/, "").split("/");
  if (parts.some((p) => p === "" || p === "." || p === "..")) throw new Error(`Bad file path: ${name}`);
  return parts.join("/");
}

function toBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

async function call<T>(deps: PagesDeps, path: string, init: RequestInit = {}, bearer = deps.token): Promise<T> {
  const res = await deps.fetch(`${API}${path}`, { ...init, headers: { Authorization: `Bearer ${bearer}`, ...init.headers } });
  const data = await res.json().catch((): any => null);
  if (!res.ok || !data?.success) {
    const why = data?.errors?.[0]?.message ?? `HTTP ${res.status}`;
    throw Object.assign(new Error(`Cloudflare: ${why}`), { status: res.status });
  }
  return data.result as T;
}

const post = (body: unknown): RequestInit => ({
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});

const projects = (deps: PagesDeps) => `/accounts/${deps.accountId}/pages/projects`;

/** Returns the project's pages.dev host, which may carry a suffix when the name was taken. */
export async function ensureProject(deps: PagesDeps, name: string): Promise<string> {
  try {
    return (await call<{ subdomain: string }>(deps, `${projects(deps)}/${name}`)).subdomain;
  } catch (e) {
    if ((e as { status?: number }).status !== 404) throw e;
  }
  return (await call<{ subdomain: string }>(deps, projects(deps), post({ name, production_branch: "main" }))).subdomain;
}

/** Uploads whatever Cloudflare does not already hold and returns the manifest for these files. */
export async function uploadFiles(deps: PagesDeps, project: string, files: Record<string, string>): Promise<Manifest> {
  const manifest: Manifest = {};
  const assets = new Map<string, { value: string; contentType: string }>();
  for (const [name, content] of Object.entries(files)) {
    if (CONFIG_FILES.includes(name)) continue;
    const path = safePath(name);
    const extension = path.includes(".") ? path.slice(path.lastIndexOf(".") + 1) : "";
    const value = toBase64(content);
    const key = deps.hash(value, extension);
    manifest[`/${path}`] = key;
    assets.set(key, { value, contentType: TYPES[extension] ?? "application/octet-stream" });
  }

  const { jwt } = await call<{ jwt: string }>(deps, `${projects(deps)}/${project}/upload-token`);
  const hashes = [...assets.keys()];
  const missing = await call<string[]>(deps, "/pages/assets/check-missing", post({ hashes }), jwt);
  for (let i = 0; i < missing.length; i += BATCH) {
    const payload = missing.slice(i, i + BATCH).map((key) => {
      const asset = assets.get(key)!;
      return { key, value: asset.value, metadata: { contentType: asset.contentType }, base64: true };
    });
    await call(deps, "/pages/assets/upload", post(payload), jwt);
  }
  await call(deps, "/pages/assets/upsert-hashes", post({ hashes }), jwt);
  return manifest;
}

/** A production deployment replaces the whole site, so `manifest` must list every file it should serve. */
export async function createDeployment(
  deps: PagesDeps, project: string, manifest: Manifest, config: Record<string, string> = {},
): Promise<{ id: string; url: string }> {
  const form = new FormData();
  form.append("manifest", JSON.stringify(manifest));
  form.append("branch", "main");
  for (const name of CONFIG_FILES) if (config[name]) form.append(name, new Blob([config[name]]), name);
  return await call(deps, `${projects(deps)}/${project}/deployments`, { method: "POST", body: form });
}

/** One site with its own project. */
export async function deploySite(deps: PagesDeps, name: string, files: Record<string, string>) {
  const project = slugify(name);
  const host = await ensureProject(deps, project);
  const manifest = await uploadFiles(deps, project, files);
  const deployment = await createDeployment(deps, project, manifest, files);
  return { url: `https://${host}`, project, deploymentId: deployment.id };
}

export interface ManifestStore {
  load: () => Promise<Manifest>;
  save: (manifest: Manifest) => Promise<void>;
}

const KEEP_VERSIONS = 3;

/**
 * Small sites share one project (an account is capped at 100), each under /<slug>/<version>/ with
 * /<slug>/ always serving the newest. Links inside those pages must be relative.
 */
export async function deployMicrosite(
  deps: PagesDeps, store: ManifestStore, project: string, name: string, files: Record<string, string>, version: string,
) {
  const slug = slugify(name, 40);
  const host = await ensureProject(deps, project);
  const uploaded = await uploadFiles(deps, project, files);
  const manifest = await store.load();

  // Drop the previous "latest" copy and all but the newest versions of this site.
  const versionOf = (path: string) => path.match(new RegExp(`^/${slug}/(v\\d+)/`))?.[1];
  const keep = [...new Set(Object.keys(manifest).map(versionOf).filter(Boolean) as string[])]
    .sort().slice(-(KEEP_VERSIONS - 1));
  for (const path of Object.keys(manifest)) {
    const v = versionOf(path);
    if (path.startsWith(`/${slug}/`) && (!v || !keep.includes(v))) delete manifest[path];
  }
  for (const [path, hash] of Object.entries(uploaded)) {
    manifest[`/${slug}${path}`] = hash;
    manifest[`/${slug}/${version}${path}`] = hash;
  }

  const deployment = await createDeployment(deps, project, manifest);
  await store.save(manifest);
  return { url: `https://${host}/${slug}/`, versionUrl: `https://${host}/${slug}/${version}/`, project, deploymentId: deployment.id };
}
