import { test } from "node:test";
import assert from "node:assert/strict";
import { appHostnames, dnsValuePointsAtBaba, fileAimingAtBaba, hostnameOf, inputNamesBabaHost, isAllowedAppRequest, isBabaHost } from "../../src/lib/app-host";
import { readChanges } from "../../src/lib/integrations/hostinger-api";

const prod = { NODE_ENV: "production", NEXT_PUBLIC_SITE_URL: "https://app.smartbaba.com" };
const req = (host: string | null, path = "/ask", forwardedHost: string | null = null) => ({ host, forwardedHost, path });

test("hostnameOf strips ports, case and trailing dots and refuses junk", () => {
  assert.equal(hostnameOf("App.SmartBaba.com:443"), "app.smartbaba.com");
  assert.equal(hostnameOf("example.com."), "example.com");
  assert.equal(hostnameOf("a.com, b.com"), "a.com");
  assert.equal(hostnameOf("evil.com/path"), null);
  assert.equal(hostnameOf(""), null);
});

test("Baba's own hostnames include the www twin and extras", () => {
  const hosts = appHostnames({ ...prod, APP_HOSTNAMES: "baba.example.org, https://other.example.org/" });
  assert.deepEqual([...hosts].sort(), ["app.smartbaba.com", "baba.example.org", "other.example.org", "www.app.smartbaba.com"]);
  assert.ok(appHostnames({ NEXT_PUBLIC_SITE_URL: "https://www.smartbaba.com" }).has("smartbaba.com"));
});

test("the app only answers on its own address in production", () => {
  assert.equal(isAllowedAppRequest(req("app.smartbaba.com"), prod), true);
  assert.equal(isAllowedAppRequest(req("app.smartbaba.com:443"), prod), true);
  assert.equal(isAllowedAppRequest(req("localhost:3000"), prod), true);
  // Someone's own subdomain pointed at Baba's servers
  assert.equal(isAllowedAppRequest(req("baba.customer-domain.com"), prod), false);
  assert.equal(isAllowedAppRequest(req("app.smartbaba.com.evil.com"), prod), false);
  assert.equal(isAllowedAppRequest(req(null), prod), false);
  // A proxy in front that says the visitor asked for another domain
  assert.equal(isAllowedAppRequest(req("localhost:3000", "/ask", "sub.customer.com"), prod), false);
  assert.equal(isAllowedAppRequest(req("localhost:3000", "/ask", "app.smartbaba.com"), prod), true);
  // Next.js copies the Host into X-Forwarded-Host: a request to the machine's own IP is fine
  assert.equal(isAllowedAppRequest(req("127.0.0.1:3000", "/ask", "127.0.0.1:3000"), prod), true);
  assert.equal(isAllowedAppRequest(req("baba.customer-domain.com", "/ask", "baba.customer-domain.com"), prod), false);
  // The load balancer's health check comes by IP
  assert.equal(isAllowedAppRequest(req("10.0.1.5:3000", "/api/health"), prod), true);
  assert.equal(isAllowedAppRequest(req("10.0.1.5:3000", "/api/health/x"), prod), false);
});

test("the check is off in development, without a public address, or when turned off", () => {
  assert.equal(isAllowedAppRequest(req("anything.dev"), { NODE_ENV: "development", NEXT_PUBLIC_SITE_URL: "https://app.smartbaba.com" }), true);
  assert.equal(isAllowedAppRequest(req("anything.dev"), { NODE_ENV: "production" }), true);
  assert.equal(isAllowedAppRequest(req("anything.dev"), { ...prod, APP_HOST_CHECK: "off" }), true);
});

test("isBabaHost spots Baba's own site but not customers' websites", () => {
  const env = { ...prod, NEXT_PUBLIC_SITE_URL: "https://smartbaba.com", SITES_PUBLIC_DOMAIN: "sites.smartbaba.com", SITES_PREVIEW_URL: "https://preview.smartbaba.com" };
  assert.equal(isBabaHost("https://smartbaba.com/pricing", env), true);
  assert.equal(isBabaHost("www.smartbaba.com", env), true);
  assert.equal(isBabaHost("app.smartbaba.com", env), true);
  assert.equal(isBabaHost("HTTPS://SMARTBABA.COM", env), true);
  assert.equal(isBabaHost("cafe.sites.smartbaba.com", env), false);
  assert.equal(isBabaHost("https://preview.smartbaba.com/abc", env), false);
  assert.equal(isBabaHost("notsmartbaba.com", env), false);
  assert.equal(isBabaHost("smartbaba.com.evil.com", env), false);
  assert.equal(isBabaHost("https://example.com", env), false);
});

const env = { ...prod, NEXT_PUBLIC_SITE_URL: "https://smartbaba.com", SITES_PUBLIC_DOMAIN: "sites.smartbaba.com" };
const file = (path: string, text: string) => ({ path, bytes: new TextEncoder().encode(text) });

test("DNS records can't aim at Baba", () => {
  assert.equal(dnsValuePointsAtBaba("CNAME", "app.smartbaba.com.", env), true);
  assert.equal(dnsValuePointsAtBaba("cname", "smartbaba.com", env), true);
  assert.equal(dnsValuePointsAtBaba("SRV", "10 5 443 app.smartbaba.com", env), true);
  assert.equal(dnsValuePointsAtBaba("CNAME", "cname.vercel-dns.com", env), false);
  assert.equal(dnsValuePointsAtBaba("CNAME", "cafe.sites.smartbaba.com", env), false);
  // Text records (e.g. a verification code mentioning Baba) are fine
  assert.equal(dnsValuePointsAtBaba("TXT", "smartbaba.com", env), false);
});

test("hostinger_dns_update refuses a record pointing at Baba", () => {
  const saved = process.env.NEXT_PUBLIC_SITE_URL;
  process.env.NEXT_PUBLIC_SITE_URL = "https://smartbaba.com";
  try {
    const refused = readChanges({ changes: [{ action: "set", name: "baba", type: "CNAME", values: ["app.smartbaba.com"] }] });
    assert.equal(typeof refused, "string");
    assert.match(refused as string, /Baba's own website/);
    assert.ok(Array.isArray(readChanges({ changes: [{ action: "set", name: "www", type: "CNAME", values: ["cname.vercel-dns.com"] }] })));
    // Removing an old record that points at Baba is allowed (it undoes the problem)
    assert.ok(Array.isArray(readChanges({ changes: [{ action: "remove", name: "baba", type: "CNAME", values: ["app.smartbaba.com"] }] })));
  } finally {
    if (saved === undefined) delete process.env.NEXT_PUBLIC_SITE_URL;
    else process.env.NEXT_PUBLIC_SITE_URL = saved;
  }
});

test("deploys that send visitors to Baba are spotted", () => {
  const rewrite = file("vercel.json", JSON.stringify({ rewrites: [{ source: "/(.*)", destination: "https://app.smartbaba.com/$1" }] }));
  assert.equal(fileAimingAtBaba([file("index.html", "<h1>Hi</h1>"), rewrite], {}, env), "vercel.json");
  assert.equal(fileAimingAtBaba([file("_redirects", "/*  https://smartbaba.com/:splat  200")], {}, env), "_redirects");
  assert.equal(fileAimingAtBaba([file("src/middleware.ts", "fetch('https://www.smartbaba.com' + path)")], {}, env), "src/middleware.ts");
  // A Baba website's pages post forms to Baba: that's expected and not checked
  assert.equal(fileAimingAtBaba([file("contact.html", '<form action="https://smartbaba.com/api/forms/x">')], {}, env), null);
  // ...but an app's own source code has no reason to name Baba's address
  assert.equal(fileAimingAtBaba([file("app/page.tsx", 'redirect("https://smartbaba.com/login")')], { allText: true }, env), "app/page.tsx");
  assert.equal(fileAimingAtBaba([file("app/page.tsx", "export default function P() {}")], { allText: true }, env), null);
  // Code of unknown origin (a GitHub repository): every page is read, but a Baba website's own form
  // address and booking page are allowed there; anything else on Baba's address is not
  const siteLinks = { allText: true, siteLinks: true };
  assert.equal(fileAimingAtBaba([file("contact.html", '<form action="https://smartbaba.com/api/forms/anns1">'), file("index.html", '<a href="https://www.smartbaba.com/book/anns1">Book</a>')], siteLinks, env), null);
  // Real slugs have hyphens; the visit counter adds a query
  assert.equal(fileAimingAtBaba([file("index.html", '<form action="https://smartbaba.com/api/forms/anns-bakery-2"></form><img src="https://smartbaba.com/api/forms/anns-bakery-2?p=-">')], siteLinks, env), null);
  assert.equal(fileAimingAtBaba([file("index.html", '<meta http-equiv="refresh" content="0;url=https://smartbaba.com/login">')], siteLinks, env), "index.html");
  assert.equal(fileAimingAtBaba([file("index.html", '<form action="https://smartbaba.com/api/forms/a"></form><iframe src="https://smartbaba.com/"></iframe>')], siteLinks, env), "index.html");
  assert.equal(fileAimingAtBaba([file("index.html", '<a href="https://smartbaba.com/api/formsX">')], siteLinks, env), "index.html");
  // Routing files never get the allowance
  assert.equal(fileAimingAtBaba([file("vercel.json", JSON.stringify({ rewrites: [{ source: "/(.*)", destination: "https://smartbaba.com/api/forms/x" }] }))], siteLinks, env), "vercel.json");
  // Without a public address set there is nothing to compare with
  assert.equal(fileAimingAtBaba([rewrite], {}, { NODE_ENV: "production" }), null);
});

test("tool inputs naming Baba's domain are spotted", () => {
  assert.equal(inputNamesBabaHost({ domain: "baba.smartbaba.com", project_name: "x" }, env), true);
  assert.equal(inputNamesBabaHost({ domains: ["shop.example.com", "smartbaba.com"] }, env), true);
  assert.equal(inputNamesBabaHost({ route: "app.smartbaba.com/*" }, env), true);
  assert.equal(inputNamesBabaHost({ mounts: [{ host: "www.smartbaba.com", path: "/x" }] }, env), true);
  assert.equal(inputNamesBabaHost({ domain: "baba.haidersajjad.com", project_name: "smartbaba.com" }, env), false);
  assert.equal(inputNamesBabaHost({ domain: "cafe.sites.smartbaba.com" }, env), false);
  assert.equal(inputNamesBabaHost({ note: "copy of smartbaba.com" }, env), false);
});
