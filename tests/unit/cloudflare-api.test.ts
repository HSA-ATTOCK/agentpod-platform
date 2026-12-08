import assert from "node:assert/strict";
import { test } from "node:test";
import {
  apexOf,
  assetManifest,
  CloudflareError,
  cloudflareDomain,
  conflictingRecords,
  contentTypeFor,
  createCloudflareApi,
  workerName,
  wwwPartner,
  zoneCandidates,
  type CloudflareDnsRecord,
} from "../../src/lib/integrations/cloudflare-api";

type Call = { method: string; url: string; auth: string | null; body: unknown; form: Record<string, { type: string; text: string }> | null };

/** A fake Cloudflare: answers by "METHOD /path" (without the query), and records every call. */
function fakeCloudflare(routes: Record<string, (call: Call) => { status?: number; body: unknown }>) {
  const calls: Call[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    const u = new URL(url);
    let form: Call["form"] = null;
    if (init.body instanceof FormData) {
      form = {};
      for (const [key, value] of init.body.entries()) {
        form[key] = typeof value === "string" ? { type: "text/plain", text: value } : { type: value.type, text: await value.text() };
      }
    }
    const call: Call = {
      method: init.method ?? "GET",
      url: u.pathname.replace("/client/v4", "") + u.search,
      auth: new Headers(init.headers).get("Authorization"),
      body: typeof init.body === "string" ? JSON.parse(init.body) : null,
      form,
    };
    calls.push(call);
    const handler = routes[`${call.method} ${u.pathname.replace("/client/v4", "")}`];
    if (!handler) return new Response(JSON.stringify({ success: false, errors: [{ code: 7003, message: "No route" }] }), { status: 404 });
    const answer = handler(call);
    return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200 });
  }) as typeof globalThis.fetch;
  return { calls, api: createCloudflareApi("cf-token", { fetch }) };
}

const ok = (result: unknown) => ({ body: { success: true, errors: [], result } });
const files = [
  { path: "index.html", bytes: new TextEncoder().encode("<h1>Hi</h1>") },
  { path: "about/index.html", bytes: new TextEncoder().encode("<h1>About</h1>") },
  { path: "logo.png", bytes: new Uint8Array([137, 80, 78, 71]) },
];

test("names and domains are cleaned the way Cloudflare needs them", () => {
  assert.equal(workerName("Acme Café Website!"), "acme-caf-website");
  assert.throws(() => workerName("!!!"));
  assert.equal(workerName("a".repeat(80)).length, 63);
  assert.equal(cloudflareDomain("https://Example.co.uk/menu"), "example.co.uk");
  assert.throws(() => cloudflareDomain("acme.example.workers.dev"), /Cloudflare address/);
  assert.equal(apexOf("shop.example.co.uk"), "example.co.uk");
  assert.equal(apexOf("www.example.com"), "example.com");
  assert.deepEqual(zoneCandidates("a.b.example.com"), ["a.b.example.com", "b.example.com", "example.com"]);
  assert.equal(wwwPartner("example.com"), "www.example.com");
  assert.equal(wwwPartner("www.example.com"), "example.com");
  assert.equal(contentTypeFor("styles/site.CSS"), "text/css; charset=utf-8");
});

test("the file list has a 32-character hash per file, and the same file always gets the same hash", () => {
  const { manifest } = assetManifest(files);
  assert.deepEqual(Object.keys(manifest), ["/index.html", "/about/index.html", "/logo.png"]);
  for (const entry of Object.values(manifest)) assert.match(entry.hash, /^[0-9a-f]{32}$/);
  assert.equal(manifest["/logo.png"].size, 4);
  assert.equal(assetManifest(files).manifest["/index.html"].hash, manifest["/index.html"].hash);
  assert.throws(() => assetManifest([]), /no files/);
  assert.throws(() => assetManifest([{ path: "big.mp4", bytes: new Uint8Array(26 * 1024 * 1024) }]), /25 MB/);
});

test("a deploy sends only the files Cloudflare asks for, then the Worker that serves them, then turns on its address", async () => {
  const { manifest } = assetManifest(files);
  const wanted = manifest["/index.html"].hash;
  const { calls, api } = fakeCloudflare({
    "POST /accounts/acc1/workers/scripts/acme/assets-upload-session": () => ok({ jwt: "upload-jwt", buckets: [[wanted]] }),
    "POST /accounts/acc1/workers/assets/upload": () => ({ status: 201, body: { success: true, result: { jwt: "done-jwt" } } }),
    "PUT /accounts/acc1/workers/scripts/acme": () => ok({ id: "acme" }),
    "POST /accounts/acc1/workers/scripts/acme/subdomain": () => ok({ enabled: true }),
  });
  const steps: string[] = [];
  const result = await api.deployStatic("acc1", "acme", files, (step) => steps.push(step));
  assert.deepEqual(result, { files: 3, uploaded: 1 });
  assert.deepEqual(steps, ["checking", "uploading", "publishing", "address"]);

  const [session, upload, script, address] = calls;
  assert.deepEqual(Object.keys((session.body as { manifest: object }).manifest).length, 3);
  assert.equal(session.auth, "Bearer cf-token");
  // The files go up with the short-lived upload token, base64-encoded, with their type
  assert.equal(upload.url, "/accounts/acc1/workers/assets/upload?base64=true");
  assert.equal(upload.auth, "Bearer upload-jwt");
  assert.deepEqual(Object.keys(upload.form!), [wanted]);
  assert.equal(Buffer.from(upload.form![wanted].text, "base64").toString(), "<h1>Hi</h1>");
  assert.equal(upload.form![wanted].type, "text/html; charset=utf-8");
  // The Worker version uses the completion token and serves 404.html for unknown paths
  const metadata = JSON.parse(script.form!.metadata.text);
  assert.equal(metadata.assets.jwt, "done-jwt");
  assert.equal(metadata.assets.config.not_found_handling, "404-page");
  assert.match(script.form!["index.js"].text, /env\.ASSETS\.fetch/);
  assert.deepEqual(address.body, { enabled: true, previews_enabled: false });
});

test("when Cloudflare already has every file, nothing is uploaded and the first token is used", async () => {
  const { calls, api } = fakeCloudflare({
    "POST /accounts/acc1/workers/scripts/acme/assets-upload-session": () => ok({ jwt: "already-complete", buckets: [] }),
    "PUT /accounts/acc1/workers/scripts/acme": () => ok({}),
    "POST /accounts/acc1/workers/scripts/acme/subdomain": () => ok({}),
  });
  await api.deployStatic("acc1", "acme", files);
  assert.equal(calls.length, 3);
  assert.equal(JSON.parse(calls[1].form!.metadata.text).assets.jwt, "already-complete");
});

test("a missing permission gives a plain message that says which permissions to add", async () => {
  const { api } = fakeCloudflare({
    "GET /accounts": () => ({ status: 403, body: { success: false, errors: [{ code: 10000, message: "Authentication error" }] } }),
  });
  await assert.rejects(api.accounts(), (error: unknown) => {
    assert.ok(error instanceof CloudflareError);
    assert.equal(error.status, 403);
    assert.match(error.message, /Edit Cloudflare Workers/);
    return true;
  });
});

test("an account without a workers.dev name yet is reported as null", async () => {
  const { api } = fakeCloudflare({
    "GET /accounts/acc1/workers/subdomain": () => ({ status: 404, body: { success: false, errors: [{ code: 10007, message: "not found" }] } }),
  });
  assert.equal(await api.workersSubdomain("acc1"), null);
});

test("the zone for a subdomain is found by trying the longer names first", async () => {
  const { calls, api } = fakeCloudflare({
    "GET /zones": (call) =>
      call.url.includes("name=example.com&") ? ok([{ id: "z1", name: "example.com", status: "active", name_servers: ["a.ns.cloudflare.com"] }]) : ok([]),
  });
  const zone = await api.findZone("shop.example.com", "acc1");
  assert.equal(zone?.id, "z1");
  assert.deepEqual(zone?.nameServers, ["a.ns.cloudflare.com"]);
  assert.equal(calls.length, 2);
  assert.match(calls[0].url, /name=shop\.example\.com&account\.id=acc1/);
});

test("only the website records on the exact host stand in the way; email and Cloudflare's own records stay", () => {
  const record = (type: string, name: string, readOnly = false): CloudflareDnsRecord => ({ id: `${type}-${name}`, type, name, content: "x", proxied: false, ttl: 1, readOnly });
  const records = [
    record("A", "example.com"),
    record("MX", "example.com"),
    record("TXT", "example.com"),
    record("CNAME", "www.example.com"),
    record("AAAA", "example.com", true),
    record("A", "shop.example.com"),
  ];
  assert.deepEqual(
    conflictingRecords(records, "example.com").map((r) => r.id),
    ["A-example.com"],
  );
});

test("attaching a domain sends the host, the Worker and the zone", async () => {
  const { calls, api } = fakeCloudflare({ "PUT /accounts/acc1/workers/domains": () => ok({ id: "d1" }) });
  await api.attachDomain("acc1", { hostname: "example.com", service: "acme", zoneId: "z1" });
  assert.deepEqual(calls[0].body, { hostname: "example.com", service: "acme", zone_id: "z1", environment: "production" });
});

test("a site shown under a path: the Worker learns the path and runs first there; routes are made per zone", async () => {
  const { calls, api } = fakeCloudflare({
    "POST /accounts/acc1/workers/scripts/acme/assets-upload-session": () => ok({ jwt: "done", buckets: [] }),
    "PUT /accounts/acc1/workers/scripts/acme": () => ok({}),
    "POST /accounts/acc1/workers/scripts/acme/subdomain": () => ok({}),
    "GET /zones/z1/workers/routes": () => ok([{ id: "r1", pattern: "6wix.com/*", script: "old-site" }]),
    "POST /zones/z1/workers/routes": () => ok({ id: "r2", pattern: "6wix.com/bb", script: "acme" }),
    "DELETE /zones/z1/workers/routes/r1": () => ok({ id: "r1" }),
    "PATCH /zones/z1/dns_records/d1": () => ok({ id: "d1", type: "A", name: "6wix.com", content: "203.0.113.5", proxied: true }),
  });
  await api.deployStatic("acc1", "acme", files, undefined, { mounts: [{ host: "6wix.com", path: "/bb" }] });
  const metadata = JSON.parse(calls[1].form!.metadata.text);
  assert.deepEqual(metadata.assets.config.run_worker_first, ["/bb", "/bb/*"]);
  assert.deepEqual(metadata.bindings[1], { type: "plain_text", name: "BABA_PATHS", text: '[{"host":"6wix.com","path":"/bb"}]' });

  // Without paths nothing changes from before
  await api.deployStatic("acc1", "acme", files);
  const plain = JSON.parse(calls[4].form!.metadata.text);
  assert.equal(plain.assets.config.run_worker_first, undefined);
  assert.equal(plain.bindings.length, 1);

  assert.deepEqual(await api.workerRoutes("z1"), [{ id: "r1", pattern: "6wix.com/*", script: "old-site" }]);
  assert.deepEqual(await api.createWorkerRoute("z1", "6wix.com/bb", "acme"), { id: "r2", pattern: "6wix.com/bb", script: "acme" });
  assert.deepEqual(calls.at(-1)!.body, { pattern: "6wix.com/bb", script: "acme" });
  await api.deleteWorkerRoute("z1", "r1");
  assert.equal((await api.updateDnsRecord("z1", "d1", { proxied: true })).proxied, true);
  assert.deepEqual(calls.at(-1)!.body, { proxied: true });
});
