/**
 * Which addresses (hostnames) the Baba app itself may be opened on. Anything else is refused, so
 * nobody can point their own domain or subdomain at Baba's servers (a DNS record, a Cloudflare
 * proxy) and show the real Baba app, its sign-in page or its data under their name.
 * Pure, so it can be tested without a server.
 */

type Env = Record<string, string | undefined>;

const LOCAL = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/** "Example.com:443" -> "example.com"; null for something that isn't a hostname. */
export function hostnameOf(value: string | null | undefined) {
  if (!value) return null;
  const first = value.split(",")[0].trim().toLowerCase();
  if (first.startsWith("[")) {
    const end = first.indexOf("]");
    return end > 0 ? first.slice(0, end + 1) : null;
  }
  const host = first.replace(/:\d{1,5}$/, "").replace(/\.$/, "");
  return /^[a-z0-9.-]+$/.test(host) && host.length <= 253 ? host : null;
}

const fromUrl = (url: string | undefined) => {
  if (!url) return null;
  try {
    return hostnameOf(new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`).host);
  } catch {
    return null;
  }
};

const wwwPartner = (host: string) => (host.startsWith("www.") ? host.slice(4) : `www.${host}`);

/**
 * Baba's own hostnames: the public address (NEXT_PUBLIC_SITE_URL) and its www twin, Vercel's own
 * addresses when it runs there, and any extra ones listed in APP_HOSTNAMES (comma-separated).
 */
export function appHostnames(env: Env = process.env) {
  const hosts = new Set<string>();
  const site = fromUrl(env.NEXT_PUBLIC_SITE_URL);
  if (site) {
    hosts.add(site);
    if (!LOCAL.has(site) && site.split(".").length >= 2) hosts.add(wwwPartner(site));
  }
  for (const v of [env.VERCEL_URL, env.VERCEL_BRANCH_URL, env.VERCEL_PROJECT_PRODUCTION_URL]) {
    const h = fromUrl(v);
    if (h) hosts.add(h);
  }
  for (const extra of (env.APP_HOSTNAMES ?? "").split(",")) {
    const h = fromUrl(extra.trim() || undefined);
    if (h) hosts.add(h);
  }
  return hosts;
}

/**
 * Whether the check is on: in production, once the public address is set (without it the app
 * can't know its own name). APP_HOST_CHECK=off turns it off (for an unusual proxy setup).
 */
export function hostCheckEnabled(env: Env = process.env) {
  return env.NODE_ENV === "production" && Boolean(env.NEXT_PUBLIC_SITE_URL) && env.APP_HOST_CHECK !== "off";
}

/** Paths that answer on any address: the load balancer's and Docker's health checks call by IP. */
const ANY_HOST_PATHS = new Set(["/api/health"]);

/**
 * True when a request may be served. `host` is the Host header, `forwardedHost` the
 * X-Forwarded-Host header (set by a proxy in front of the app): both must be Baba's own, or the
 * machine itself (localhost) for the Host header.
 */
export function isAllowedAppRequest(
  req: { host: string | null; forwardedHost: string | null; path: string },
  env: Env = process.env,
) {
  if (!hostCheckEnabled(env) || ANY_HOST_PATHS.has(req.path)) return true;
  const allowed = appHostnames(env);
  const host = hostnameOf(req.host);
  if (!host || !(allowed.has(host) || LOCAL.has(host))) return false;
  if (req.forwardedHost) {
    const forwarded = hostnameOf(req.forwardedHost);
    // Next.js itself copies the Host header here, so the machine's own addresses are fine too
    if (!forwarded || !(allowed.has(forwarded) || LOCAL.has(forwarded))) return false;
  }
  return true;
}

/**
 * True when a URL or hostname is Baba's own (the app, its www twin or an extra app hostname), or
 * a subdomain of it. Tools use it so Baba never copies, proxies, redirects or points a domain at
 * Baba itself.
 */
export function isBabaHost(urlOrHost: string, env: Env = process.env) {
  const host = /^[a-z][a-z0-9+.-]*:\/\//i.test(urlOrHost) ? fromUrl(urlOrHost) : hostnameOf(urlOrHost);
  if (!host) return false;
  // Customers' own websites (live sites and previews) live under Baba's sites domains: those are theirs
  const under = (base: string | null) => Boolean(base && (host === base || host.endsWith(`.${base}`)));
  if (under(hostnameOf(env.SITES_PUBLIC_DOMAIN)) || under(fromUrl(env.SITES_PREVIEW_URL))) return false;
  for (const own of appHostnames(env)) {
    if (LOCAL.has(own)) continue;
    const base = own.startsWith("www.") ? own.slice(4) : own;
    if (host === own || host === base || host.endsWith(`.${base}`)) return true;
  }
  return false;
}

/** What tools answer when asked to aim something at Baba's own website or app. */
export const OWN_SITE_REFUSAL =
  "That's Baba's own website. For safety, Baba never copies it, re-hosts it, or points a domain, subdomain, path, DNS record, redirect or proxy at it. Share a normal link to Baba instead, or put your own website there.";

/**
 * True when a DNS record value aims at Baba: a CNAME/ALIAS target, the target in an SRV value
 * ("10 5 443 host") or an HTTPS/SVCB target. Values for other record types (A, TXT, MX…) aren't
 * hostnames we can match, and an A record pointed at Baba's servers is refused by the app itself.
 */
export function dnsValuePointsAtBaba(type: string, value: string, env: Env = process.env) {
  const t = type.toUpperCase();
  if (!["CNAME", "ALIAS", "ANAME", "SRV", "HTTPS", "SVCB"].includes(t)) return false;
  const parts = value.trim().split(/\s+/);
  const target = t === "SRV" ? parts[3] : t === "HTTPS" || t === "SVCB" ? parts[1] : parts[0];
  return Boolean(target && isBabaHost(target, env));
}

/** Files that decide where requests go (rewrites, redirects, proxies), across Vercel, Cloudflare and Netlify. */
const ROUTING_FILE = /(^|\/)(vercel\.json|_redirects|_routes\.json|_worker\.js|netlify\.toml|wrangler\.(toml|json|jsonc)|(src\/)?middleware\.[cm]?[jt]s|(src\/)?proxy\.[cm]?[jt]s|next\.config\.[cm]?[jt]s)$/i;
const TEXT_FILE = /\.(html?|[cm]?[jt]sx?|json[c5]?|toml|ya?ml|txt|conf|env\.example|svelte|vue|astro|php|py|rb|go)$|(^|\/)_redirects$|(^|\/)_headers$/i;
/** What follows Baba's address in a Baba website's own links: its form address or booking page. */
const SITE_LINK = /^(?::\d+)?\/(?:api\/forms|book)\/[a-z0-9-]+(?![a-z0-9/_.-])/i;
const HOSTNAME = /(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}/gi;

/**
 * The first file in a website or app that sends visitors to Baba's own website (a rewrite,
 * redirect, proxy or fetch to it), or null. Routing files are always checked. With `allText`
 * (an app's own source code, which has no reason to name Baba's address) every text file is.
 * Websites Baba builds keep a link to Baba's form endpoint in their pages, so pages aren't checked
 * for them. With `siteLinks` (code of unknown origin, e.g. a GitHub repository that may hold a Baba
 * website), every text file is read but a Baba website's own links are allowed in pages: its form
 * address (/api/forms/<slug>) and booking page (/book/<slug>). Routing files never get this.
 */
export function fileAimingAtBaba(files: { path: string; bytes: Uint8Array }[], opts: { allText?: boolean; siteLinks?: boolean } = {}, env: Env = process.env) {
  if (!appHostnames(env).size) return null;
  const decoder = new TextDecoder();
  for (const file of files) {
    const checked = ROUTING_FILE.test(file.path) || (opts.allText && TEXT_FILE.test(file.path));
    if (!checked || file.bytes.byteLength > 3 * 1024 * 1024) continue;
    const text = decoder.decode(file.bytes);
    const routing = ROUTING_FILE.test(file.path);
    for (const match of text.matchAll(HOSTNAME)) {
      if (!isBabaHost(match[0], env)) continue;
      if (opts.siteLinks && !routing && SITE_LINK.test(text.slice(match.index + match[0].length, match.index + match[0].length + 80))) continue;
      return file.path;
    }
  }
  return null;
}

const DOMAIN_KEY = /domain|host|alias|route|pattern|zone|origin|target|redirect|url/i;

/**
 * True when a tool's input names Baba's own address in a domain-like field (domain, domains,
 * aliases, host, route pattern, redirect target…), at any depth. Values like "app.example.com/*"
 * or "https://app.example.com/x" count too.
 */
export function inputNamesBabaHost(input: unknown, env: Env = process.env, key = "", depth = 0): boolean {
  if (depth > 5 || input == null) return false;
  if (typeof input === "string") {
    if (!DOMAIN_KEY.test(key)) return false;
    const value = input.trim().replace(/^\*\./, "");
    const host = /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : value.split(/[/*?#\s]/)[0];
    return Boolean(host) && isBabaHost(host, env);
  }
  if (Array.isArray(input)) return input.some((v) => inputNamesBabaHost(v, env, key, depth + 1));
  if (typeof input === "object") {
    return Object.entries(input as Record<string, unknown>).some(([k, v]) => inputNamesBabaHost(v, env, DOMAIN_KEY.test(k) ? k : key || k, depth + 1));
  }
  return false;
}
