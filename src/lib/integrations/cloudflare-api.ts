import { createHash } from "node:crypto";
import { cleanDomain } from "./vercel-api";

/**
 * A small client for the parts of Cloudflare's API Baba uses (api.cloudflare.com/client/v4), with the
 * workspace's own API token:
 * - hosting a finished static website as a Cloudflare Worker with static assets (Cloudflare's
 *   recommended way to host a static site now; Pages is in maintenance). The upload is Cloudflare's
 *   documented "Direct Upload" flow: a list of files with their hashes, then only the files Cloudflare
 *   doesn't already have, then the Worker version that serves them;
 * - giving the site its <name>.<account>.workers.dev address;
 * - custom domains: the domain's zone (its DNS at Cloudflare), its DNS records, and attaching the
 *   domain to the Worker (Cloudflare then makes the DNS record and the https certificate itself).
 *
 * No "server-only" import: the unit tests drive it with a fake fetch.
 */

export class CloudflareError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: number,
  ) {
    super(message);
  }
}

type Fetch = typeof fetch;
type CfMessage = { code?: number; message?: string };
type CfResponse<T> = { success?: boolean; errors?: CfMessage[]; messages?: CfMessage[]; result?: T; result_info?: { page?: number; total_pages?: number } };

export type CloudflareAccount = { id: string; name: string };
export type CloudflareZone = { id: string; name: string; status: string; nameServers: string[]; originalNameServers: string[] };
export type CloudflareDnsRecord = { id: string; type: string; name: string; content: string; proxied: boolean; ttl: number; readOnly: boolean };
export type WorkerDomain = { id: string; hostname: string; service: string; zoneId: string; zoneName: string };
export type WorkerRoute = { id: string; pattern: string; script: string | null };
export type SiteFile = { path: string; bytes: Uint8Array };

/** The permissions Baba's token needs, in Cloudflare's words (shown when a call is refused). */
export const TOKEN_HELP =
  "Use the \"Edit Cloudflare Workers\" template at dash.cloudflare.com/profile/api-tokens, then add Zone → DNS → Edit and Zone → Zone → Edit, with Zone Resources set to all zones.";

function friendly(status: number, errors: CfMessage[]) {
  const said = errors.map((e) => e.message).filter(Boolean).join("; ");
  const codes = new Set(errors.map((e) => e.code));
  if (status === 401 || codes.has(10000) || codes.has(9109)) {
    return `Cloudflare didn't accept the token, or it's missing a permission for this (${said || "authentication error"}). ${TOKEN_HELP}`;
  }
  if (status === 403) return `Cloudflare refused this: the token is missing a permission (${said || "forbidden"}). ${TOKEN_HELP}`;
  if (status === 429) return "Cloudflare's rate limit was reached. Wait a minute and try again.";
  if (status >= 500) return `Cloudflare had a problem (${status}${said ? `: ${said}` : ""}). Try again in a minute.`;
  return `Cloudflare said: ${said || `error ${status}`}.`;
}

/** A Worker's name: lowercase letters, numbers and dashes, at most 63 characters (it's part of the web address). */
export function workerName(raw: string) {
  const name = raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63)
    .replace(/-+$/g, "");
  if (!name) throw new Error("Give the site a name with letters or numbers, e.g. acme-website.");
  return name;
}

/** A domain the user owns (not a workers.dev address). */
export function cloudflareDomain(raw: string) {
  const domain = cleanDomain(raw);
  if (domain.endsWith(".workers.dev") || domain.endsWith(".pages.dev")) throw new Error("That's a Cloudflare address already. Give the user's own domain, like example.co.uk.");
  return domain;
}

/** Common two-part endings (example.co.uk): the domain to add to Cloudflare is the part before them plus one label. */
const TWO_PART_ENDINGS = new Set([
  "co.uk", "org.uk", "me.uk", "ltd.uk", "plc.uk", "ac.uk", "gov.uk", "com.au", "net.au", "org.au", "co.nz", "org.nz", "co.za", "com.br", "com.mx",
  "co.in", "co.jp", "com.sg", "com.my", "com.pk", "com.tr", "com.cn", "com.hk", "co.id", "co.kr", "com.ar", "com.co", "com.ng", "co.ke", "com.eg",
]);

/** The registrable domain of a host: shop.example.co.uk → example.co.uk. */
export function apexOf(host: string) {
  const labels = host.split(".");
  const lastTwo = labels.slice(-2).join(".");
  const keep = TWO_PART_ENDINGS.has(lastTwo) ? 3 : 2;
  return labels.slice(-keep).join(".");
}

/** The zone names that could hold a host, longest first: a.b.example.com, b.example.com, example.com. */
export function zoneCandidates(host: string) {
  const labels = host.split(".");
  const out: string[] = [];
  for (let i = 0; i <= labels.length - 2; i++) out.push(labels.slice(i).join("."));
  return out;
}

/** The other half of a "with www" pair: example.com ↔ www.example.com. */
export function wwwPartner(host: string) {
  return host.startsWith("www.") ? host.slice(4) : `www.${host}`;
}

/** Records that stop a Worker custom domain on this exact host: its website records (email and TXT are left alone). */
export function conflictingRecords(records: CloudflareDnsRecord[], host: string) {
  return records.filter((r) => r.name === host && ["A", "AAAA", "CNAME"].includes(r.type) && !r.readOnly);
}

const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  json: "application/json",
  map: "application/json",
  txt: "text/plain; charset=utf-8",
  xml: "application/xml",
  webmanifest: "application/manifest+json",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  ico: "image/x-icon",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  mp4: "video/mp4",
  webm: "video/webm",
  mp3: "audio/mpeg",
  pdf: "application/pdf",
  wasm: "application/wasm",
};

export function contentTypeFor(path: string) {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  return TYPES[ext] ?? "application/octet-stream";
}

/** Cloudflare's limits for one static asset (25 MiB) and one Worker's files (20,000 on the free plan). */
export const MAX_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_FILES = 20_000;

export type Manifest = Record<string, { hash: string; size: number }>;

/**
 * The file list Cloudflare asks for: each path (starting with "/") with a 32-character hash of its
 * contents and its size. Any consistent hash works; this is the first half of a SHA-256.
 */
export function assetManifest(files: SiteFile[]) {
  if (!files.length) throw new Error("The website has no files to upload.");
  if (files.length > MAX_FILES) throw new Error(`The website has ${files.length} files; Cloudflare takes ${MAX_FILES} at most.`);
  const manifest: Manifest = {};
  const byHash = new Map<string, SiteFile>();
  for (const file of files) {
    if (file.bytes.byteLength > MAX_FILE_BYTES) throw new Error(`${file.path} is bigger than Cloudflare's 25 MB limit for one file.`);
    const path = `/${file.path.replace(/^\/+/, "")}`;
    const hash = createHash("sha256").update(file.bytes).update(path.split(".").pop() ?? "").digest("hex").slice(0, 32);
    manifest[path] = { hash, size: file.bytes.byteLength };
    byHash.set(hash, { ...file, path });
  }
  return { manifest, byHash };
}

/** A website shown under a path of another domain: 6wix.com/bb is { host: "6wix.com", path: "/bb" }. */
export type SiteMount = { host: string; path: string };

/** A path like /bb or /shop/cafe (letters, numbers, - _ . ~; up to 3 parts), without the trailing slash. */
export function sitePath(raw: string) {
  const path = `/${raw.trim().replace(/^\/+|\/+$/g, "")}`;
  const parts = path.split("/").slice(1);
  if (path === "/" || parts.length > 3 || path.length > 60 || parts.some((p) => !/^[A-Za-z0-9._~-]+$/.test(p) || p === "." || p === "..")) {
    throw new Error("Give a path like /bb or /shop (letters, numbers and dashes; up to 3 parts).");
  }
  return path;
}

/** "6wix.com/bb", "https://6wix.com/bb/" → { host: "6wix.com", path: "/bb" }; the path can also be given on its own. */
export function siteMount(domain: string, path?: string): SiteMount {
  const raw = domain.trim().replace(/^https?:\/\//i, "");
  const slash = raw.indexOf("/");
  const host = cloudflareDomain(slash === -1 ? raw : raw.slice(0, slash));
  const fromDomain = slash === -1 ? "" : raw.slice(slash);
  const given = (path ?? "").trim();
  if (given && fromDomain.replace(/\/+$/, "") && sitePath(given) !== sitePath(fromDomain)) throw new Error(`Two different paths were given (${fromDomain} and ${given}).`);
  return { host, path: sitePath(given || fromDomain) };
}

export const mountUrl = (m: SiteMount) => `https://${m.host}${m.path}/`;
/** The two route patterns for a mount: the path itself and everything under it (not /bbx). */
export const mountPatterns = (m: SiteMount) => [`${m.host}${m.path}`, `${m.host}${m.path}/*`];

/**
 * The Worker in front of the files. Normally it hands every request to them (the 404 page for unknown
 * paths). For a website shown under a path of another domain (BABA_PATHS, e.g. 6wix.com/bb), it takes the
 * path off before looking up the file and adds it back to the site's own links (/menu/ → /bb/menu/) in
 * HTML attributes and CSS, so the pages, pictures and styles still load. Scripts that build addresses
 * themselves aren't changed.
 */
export const WORKER_SCRIPT = `const ATTRS = ["href", "src", "action", "formaction", "poster", "data-src", "data-href"];

export function mountFor(url, mounts) {
  return mounts.find((m) => m.host === url.hostname && (url.pathname === m.path || url.pathname.startsWith(m.path + "/")));
}
export function fixUrl(base, value) {
  return typeof value === "string" && value.startsWith("/") && !value.startsWith("//") ? base + value : value;
}
export function fixSrcset(base, value) {
  return value
    .split(",")
    .map((part) => {
      const bits = part.trim().split(/\\s+/);
      bits[0] = fixUrl(base, bits[0]);
      return bits.join(" ");
    })
    .join(", ");
}
export function fixCss(base, text) {
  return text.replace(/url\\(\\s*(['"]?)\\/(?!\\/)/g, (_m, quote) => "url(" + quote + base + "/");
}

function readMounts(env) {
  try {
    const list = JSON.parse(env.BABA_PATHS || "[]");
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function rewriteHtml(base, response) {
  let css = "";
  return new HTMLRewriter()
    .on("*", {
      element(el) {
        for (const name of ATTRS) {
          const v = el.getAttribute(name);
          if (v !== null) el.setAttribute(name, fixUrl(base, v));
        }
        const srcset = el.getAttribute("srcset");
        if (srcset) el.setAttribute("srcset", fixSrcset(base, srcset));
        const style = el.getAttribute("style");
        if (style && style.includes("url(")) el.setAttribute("style", fixCss(base, style));
      },
    })
    .on("meta[content]", {
      element(el) {
        const key = (el.getAttribute("property") || el.getAttribute("name") || "").toLowerCase();
        if (key.startsWith("og:") || key.startsWith("twitter:")) el.setAttribute("content", fixUrl(base, el.getAttribute("content")));
      },
    })
    .on("style", {
      text(chunk) {
        css += chunk.text;
        if (chunk.lastInTextNode) {
          chunk.replace(fixCss(base, css), { html: true });
          css = "";
        } else {
          chunk.remove();
        }
      },
    })
    .transform(response);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const mount = mountFor(url, readMounts(env));
    if (!mount) return env.ASSETS.fetch(request);
    const base = mount.path;
    if (url.pathname === base) {
      url.pathname = base + "/";
      return Response.redirect(url.toString(), 301);
    }
    const inner = new URL(url.toString());
    inner.pathname = url.pathname.slice(base.length) || "/";
    const response = await env.ASSETS.fetch(new Request(inner.toString(), request));
    const location = response.headers.get("Location");
    if (location && response.status >= 300 && response.status < 400) {
      const to = new URL(location, inner);
      if (to.host === inner.host) {
        const headers = new Headers(response.headers);
        headers.set("Location", base + to.pathname + to.search);
        return new Response(null, { status: response.status, headers });
      }
      return response;
    }
    const type = response.headers.get("Content-Type") || "";
    if (type.includes("text/html")) return rewriteHtml(base, response);
    if (type.includes("text/css")) {
      const headers = new Headers(response.headers);
      headers.delete("Content-Length");
      headers.delete("ETag");
      return new Response(fixCss(base, await response.text()), { status: response.status, headers });
    }
    return response;
  },
};
`;
const COMPATIBILITY_DATE = "2026-11-01";

export type DeployStep = "checking" | "uploading" | "publishing" | "address";

export function createCloudflareApi(token: string, options: { fetch?: Fetch; baseUrl?: string } = {}) {
  const doFetch = options.fetch ?? fetch;
  const base = (options.baseUrl ?? "https://api.cloudflare.com/client/v4").replace(/\/+$/, "");

  async function call<T>(method: string, path: string, opts: { body?: unknown; form?: FormData; bearer?: string; allow404?: boolean } = {}): Promise<{ result: T; info?: CfResponse<T>["result_info"] } | null> {
    let response: Response;
    try {
      response = await doFetch(`${base}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${opts.bearer ?? token}`,
          ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        body: opts.form ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined),
        signal: AbortSignal.timeout(90_000),
      });
    } catch (error) {
      throw new CloudflareError(`Couldn't reach Cloudflare: ${error instanceof Error ? error.message : "no answer"}.`, 0);
    }
    const data = (await response.json().catch(() => ({}))) as CfResponse<T>;
    if (response.status === 404 && opts.allow404) return null;
    if (!response.ok || data.success === false) {
      const errors = data.errors ?? [];
      throw new CloudflareError(friendly(response.status, errors), response.status, errors[0]?.code);
    }
    return { result: data.result as T, info: data.result_info };
  }
  const must = async <T>(method: string, path: string, opts?: Parameters<typeof call>[2]) => (await call<T>(method, path, opts))!.result;

  type RawZone = { id: string; name: string; status: string; name_servers?: string[]; original_name_servers?: string[] | null };
  const zoneOf = (z: RawZone): CloudflareZone => ({ id: z.id, name: z.name, status: z.status, nameServers: z.name_servers ?? [], originalNameServers: z.original_name_servers ?? [] });
  type RawRecord = { id: string; type: string; name: string; content: string; proxied?: boolean; ttl?: number; meta?: { read_only?: boolean }; read_only?: boolean };
  const recordOf = (r: RawRecord): CloudflareDnsRecord => ({
    id: r.id,
    type: r.type,
    name: r.name,
    content: r.content,
    proxied: Boolean(r.proxied),
    ttl: r.ttl ?? 1,
    readOnly: Boolean(r.meta?.read_only ?? r.read_only),
  });

  const api = {
    async accounts(): Promise<CloudflareAccount[]> {
      const list = await must<{ id: string; name: string }[]>("GET", "/accounts?per_page=50");
      return (list ?? []).map((a) => ({ id: a.id, name: a.name }));
    },
    async account(id: string): Promise<CloudflareAccount> {
      const a = await must<{ id: string; name: string }>("GET", `/accounts/${encodeURIComponent(id)}`);
      return { id: a.id, name: a.name };
    },
    /** The account's workers.dev name (acme in acme.workers.dev), or null if it hasn't picked one. */
    async workersSubdomain(accountId: string): Promise<string | null> {
      try {
        const got = await call<{ subdomain?: string }>("GET", `/accounts/${accountId}/workers/subdomain`, { allow404: true });
        return got?.result?.subdomain || null;
      } catch (error) {
        // "This account doesn't have a workers.dev subdomain yet"
        if (error instanceof CloudflareError && error.code === 10007) return null;
        throw error;
      }
    },
    async workers(accountId: string): Promise<{ name: string; modifiedOn: string | null }[]> {
      const list = await must<{ id: string; modified_on?: string }[]>("GET", `/accounts/${accountId}/workers/scripts`);
      return (list ?? []).map((s) => ({ name: s.id, modifiedOn: s.modified_on ?? null }));
    },

    /**
     * Puts a static website on a Worker (creating it, or replacing its files) and turns on its
     * workers.dev address. Only files Cloudflare doesn't have yet are sent.
     */
    async deployStatic(accountId: string, name: string, files: SiteFile[], onStep?: (step: DeployStep, detail?: string) => void, options: { mounts?: SiteMount[] } = {}) {
      const { manifest, byHash } = assetManifest(files);
      onStep?.("checking");
      const session = await must<{ jwt: string; buckets?: string[][] }>("POST", `/accounts/${accountId}/workers/scripts/${name}/assets-upload-session`, { body: { manifest } });
      const buckets = session.buckets ?? [];
      let completion = session.jwt;
      let uploaded = 0;
      const toUpload = buckets.reduce((n, b) => n + b.length, 0);
      for (const bucket of buckets) {
        const form = new FormData();
        for (const hash of bucket) {
          const file = byHash.get(hash);
          if (!file) throw new CloudflareError(`Cloudflare asked for a file Baba didn't list (${hash}).`, 0);
          form.append(hash, new File([Buffer.from(file.bytes).toString("base64")], hash, { type: contentTypeFor(file.path) }), hash);
        }
        const done = await must<{ jwt?: string }>("POST", `/accounts/${accountId}/workers/assets/upload?base64=true`, { form, bearer: session.jwt });
        if (done?.jwt) completion = done.jwt;
        uploaded += bucket.length;
        onStep?.("uploading", `${uploaded} of ${toUpload} files`);
      }
      onStep?.("publishing");
      const mounts = options.mounts ?? [];
      // Paths of other domains (6wix.com/bb) go through the Worker first: without it a visit to /bb/menu/
      // would get the site's 404 page straight from the files
      const firstPaths = [...new Set(mounts.flatMap((m) => [m.path, `${m.path}/*`]))];
      const metadata = {
        main_module: "index.js",
        compatibility_date: COMPATIBILITY_DATE,
        assets: { jwt: completion, config: { html_handling: "auto-trailing-slash", not_found_handling: "404-page", ...(firstPaths.length ? { run_worker_first: firstPaths } : {}) } },
        bindings: [{ type: "assets", name: "ASSETS" }, ...(mounts.length ? [{ type: "plain_text", name: "BABA_PATHS", text: JSON.stringify(mounts) }] : [])],
        tags: ["baba"],
      };
      const form = new FormData();
      form.append("metadata", new Blob([JSON.stringify(metadata)], { type: "application/json" }));
      form.append("index.js", new File([WORKER_SCRIPT], "index.js", { type: "application/javascript+module" }), "index.js");
      await must("PUT", `/accounts/${accountId}/workers/scripts/${name}`, { form });
      onStep?.("address");
      await must("POST", `/accounts/${accountId}/workers/scripts/${name}/subdomain`, { body: { enabled: true, previews_enabled: false } });
      return { files: files.length, uploaded: toUpload };
    },

    async zone(name: string, accountId: string): Promise<CloudflareZone | null> {
      const list = await must<RawZone[]>("GET", `/zones?name=${encodeURIComponent(name)}&account.id=${encodeURIComponent(accountId)}`);
      return list?.[0] ? zoneOf(list[0]) : null;
    },
    /** The account's zone that holds this host (example.com for shop.example.com), if any. */
    async findZone(host: string, accountId: string): Promise<CloudflareZone | null> {
      for (const name of zoneCandidates(host)) {
        const zone = await api.zone(name, accountId);
        if (zone) return zone;
      }
      return null;
    },
    async zones(accountId: string): Promise<CloudflareZone[]> {
      const list = await must<RawZone[]>("GET", `/zones?per_page=50&account.id=${encodeURIComponent(accountId)}`);
      return (list ?? []).map(zoneOf);
    },
    async createZone(accountId: string, name: string): Promise<CloudflareZone> {
      return zoneOf(await must<RawZone>("POST", "/zones", { body: { account: { id: accountId }, name, type: "full" } }));
    },
    /** Asks Cloudflare to look up the domain's existing records (best effort; the user still checks them). */
    async scanDns(zoneId: string) {
      try {
        await must("POST", `/zones/${zoneId}/dns_records/scan/trigger`, { body: {} });
      } catch (error) {
        if (!(error instanceof CloudflareError) || error.status !== 404) throw error;
        await must("POST", `/zones/${zoneId}/dns_records/scan`, { body: {} });
      }
    },
    async dnsRecords(zoneId: string, name?: string): Promise<CloudflareDnsRecord[]> {
      const list = await must<RawRecord[]>("GET", `/zones/${zoneId}/dns_records?per_page=500${name ? `&name=${encodeURIComponent(name)}` : ""}`);
      return (list ?? []).map(recordOf);
    },
    async deleteDnsRecord(zoneId: string, id: string) {
      await must("DELETE", `/zones/${zoneId}/dns_records/${id}`);
    },
    async createDnsRecord(zoneId: string, record: Pick<CloudflareDnsRecord, "type" | "name" | "content" | "proxied" | "ttl">) {
      return recordOf(await must<RawRecord>("POST", `/zones/${zoneId}/dns_records`, { body: record }));
    },

    async workerDomains(accountId: string, filter: { service?: string; hostname?: string } = {}): Promise<WorkerDomain[]> {
      const query = new URLSearchParams();
      if (filter.service) query.set("service", filter.service);
      if (filter.hostname) query.set("hostname", filter.hostname);
      const list = await must<{ id: string; hostname: string; service: string; zone_id: string; zone_name: string }[]>("GET", `/accounts/${accountId}/workers/domains${query.toString() ? `?${query}` : ""}`);
      return (list ?? []).map((d) => ({ id: d.id, hostname: d.hostname, service: d.service, zoneId: d.zone_id, zoneName: d.zone_name }));
    },
    async updateDnsRecord(zoneId: string, id: string, change: Partial<Pick<CloudflareDnsRecord, "proxied">>) {
      return recordOf(await must<RawRecord>("PATCH", `/zones/${zoneId}/dns_records/${id}`, { body: change }));
    },

    /** The zone's Worker routes (which addresses run which Worker; script is null for "no Worker"). */
    async workerRoutes(zoneId: string): Promise<WorkerRoute[]> {
      const list = await must<{ id: string; pattern: string; script?: string | null }[]>("GET", `/zones/${zoneId}/workers/routes`);
      return (list ?? []).map((r) => ({ id: r.id, pattern: r.pattern, script: r.script ?? null }));
    },
    async createWorkerRoute(zoneId: string, pattern: string, script: string): Promise<WorkerRoute> {
      const r = await must<{ id: string; pattern?: string; script?: string | null }>("POST", `/zones/${zoneId}/workers/routes`, { body: { pattern, script } });
      return { id: r.id, pattern: r.pattern || pattern, script: r.script ?? script };
    },
    async deleteWorkerRoute(zoneId: string, id: string) {
      await must("DELETE", `/zones/${zoneId}/workers/routes/${id}`);
    },

    /** Serves the Worker on this host. Cloudflare makes the DNS record and the certificate. */
    async attachDomain(accountId: string, input: { hostname: string; service: string; zoneId: string }) {
      await must("PUT", `/accounts/${accountId}/workers/domains`, {
        body: { hostname: input.hostname, service: input.service, zone_id: input.zoneId, environment: "production" },
      });
    },
  };
  return api;
}

export type CloudflareApi = ReturnType<typeof createCloudflareApi>;

/** The records a zone has, in a short readable list for Baba. */
export function recordsText(records: CloudflareDnsRecord[], limit = 60) {
  if (!records.length) return "No records.";
  const lines = records.slice(0, limit).map((r) => `- ${r.type} ${r.name} → ${r.content}${r.proxied ? " (through Cloudflare)" : ""}${r.readOnly ? " (managed by Cloudflare)" : ""}`);
  if (records.length > limit) lines.push(`…and ${records.length - limit} more.`);
  return lines.join("\n");
}
