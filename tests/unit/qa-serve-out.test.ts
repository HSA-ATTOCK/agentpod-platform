import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

/**
 * QA's local server (baba/qa-tools/serve_out.py) sends the same security rules as the AWS preview
 * (infrastructure/terraform/sites.tf), so a site that breaks on the preview also breaks in QA's own
 * test, before it's published.
 */
const root = mkdtempSync(join(tmpdir(), "qa-serve-out-"));
after(() => rmSync(root, { recursive: true, force: true }));

const previewPolicy = () => {
  const tf = readFileSync(join(process.cwd(), "infrastructure/terraform/sites.tf"), "utf8");
  const policy = tf.match(/content_security_policy = "([^"]*)"/)?.[1];
  assert.ok(policy, "the preview's policy is in sites.tf");
  // Baba's own address isn't part of a local test
  return policy.replace(/ \$\{local\.app_url\}/g, "");
};

const freePort = () =>
  new Promise<number>((done) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => done(port));
    });
  });

test("serve_out.py sends the preview's security rules with every page, the not-found page included", { timeout: 30_000 }, async () => {
  writeFileSync(join(root, "index.html"), "<!doctype html><title>Home</title><h1>Home</h1>");
  writeFileSync(join(root, "404.html"), "<!doctype html><title>Not found</title><h1>Not found</h1>");
  const port = await freePort();
  const server = spawn("python3", ["-I", join(process.cwd(), "baba/qa-tools/serve_out.py"), root, String(port)], { stdio: "ignore" });
  try {
    let home: Response | null = null;
    for (let i = 0; i < 50 && !home; i++) {
      home = await fetch(`http://127.0.0.1:${port}/__baba_base__/`).catch(() => null);
      if (!home) await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(home, "the server started");
    assert.equal(home.status, 200);
    assert.equal(home.headers.get("content-security-policy"), previewPolicy());
    const missing = await fetch(`http://127.0.0.1:${port}/__baba_base__/no-such-page`);
    assert.equal(missing.status, 404);
    assert.equal(missing.headers.get("content-security-policy"), previewPolicy());
  } finally {
    server.kill();
  }
});
