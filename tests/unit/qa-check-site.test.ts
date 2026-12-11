import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { after, test } from "node:test";
import { promisify } from "node:util";

/**
 * Runs the real check_site.mjs (the Website Builder's and QA Reviewer's visual check) in a real
 * browser against a tiny site. The sandbox uses @sparticuz/chromium; here a stand-in points at the
 * browser installed on this machine. Skipped where there is no browser.
 */
const CHROME = "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome";
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const root = mkdtempSync(join(tmpdir(), "qa-check-site-"));
after(() => rmSync(root, { recursive: true, force: true }));

const page = (title: string, images: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title></head>` +
  `<body style="margin:0;font:16px sans-serif;color:#111;background:#fff"><h1>${title}</h1><div style="height:2600px">Tall content</div>${images}</body></html>`;

test("check_site: lazy images below the fold aren't reported as broken, screenshot paths are exact and absolute", { skip: !existsSync(CHROME) && "no browser here", timeout: 120_000 }, async () => {
  // The tools folder, as in the sandbox: the script, puppeteer-core, and a stand-in for @sparticuz/chromium
  const tools = join(root, "qa-tools");
  const stub = join(tools, "node_modules/@sparticuz/chromium");
  mkdirSync(stub, { recursive: true });
  copyFileSync(join(process.cwd(), "baba/qa-tools/check_site.mjs"), join(tools, "check_site.mjs"));
  symlinkSync(join(process.cwd(), "node_modules/puppeteer-core"), join(tools, "node_modules/puppeteer-core"));
  writeFileSync(join(stub, "package.json"), JSON.stringify({ name: "@sparticuz/chromium", type: "module", main: "index.js" }));
  writeFileSync(join(stub, "index.js"), `export default { args: ["--no-sandbox", "--disable-gpu"], executablePath: async () => ${JSON.stringify(CHROME)} };`);

  // A site like a Next.js export with trailing slashes; next/image renders loading="lazy"
  const files: Record<string, Buffer | string> = {
    "/index.html": page("Home", `<img loading="lazy" src="/__baba_base__/pic.png" alt="A picture" width="40" height="40"><img src="/__baba_base__/missing.png" alt="Gone" width="40" height="40">`),
    "/contact-us/index.html": page("Contact us", `<img loading="lazy" src="/__baba_base__/pic.png?2" alt="Map" width="40" height="40">`),
    "/pic.png": PNG,
  };
  const server = createServer((req, res) => {
    let path = (req.url ?? "/").split("?")[0].replace(/^\/__baba_base__/, "") || "/";
    if (path.endsWith("/")) path += "index.html";
    const body = files[path];
    res.writeHead(body ? 200 : 404, { "content-type": path.endsWith(".png") ? "image/png" : "text/html" });
    res.end(body ?? "not found");
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/__baba_base__`;

  // Run from another folder (agents often run it from their project folder)
  const project = join(root, "project");
  mkdirSync(project);
  let out = "";
  try {
    ({ stdout: out } = await promisify(execFile)("node", [join(tools, "check_site.mjs"), base, "/contact-us/"], { cwd: project, timeout: 100_000 }));
  } finally {
    server.close();
  }

  assert.doesNotMatch(out, /image doesn't load: \S*pic\.png/, out);
  assert.match(out, /image doesn't load: \S*missing\.png/, "a real missing image is still reported");

  const shots = [...out.matchAll(/look at: (.*?)  \(whole page: (\S+)\)/g)].flatMap((m) => [...m[1].split(" "), m[2]]);
  assert.equal(out.match(/look at: /g)?.length, 4, out); // 2 sizes x 2 pages
  assert.ok(shots.length >= 4 * 3, out); // each page: at least 2 parts (2600px+ tall) and the whole page
  for (const shot of shots) {
    assert.ok(isAbsolute(shot), `${shot} is a full path`);
    assert.ok(existsSync(shot) && readFileSync(shot).length > 0, `${shot} exists`);
    assert.equal(dirname(shot), join(tools, "qa-shots"), "screenshots are kept next to the tool");
    assert.doesNotMatch(shot, /--/, "no double dash from a trailing slash");
  }
  assert.ok(shots.includes(join(tools, "qa-shots/desktop-contact-us-part1.png")), out);
  assert.ok(shots.includes(join(tools, "qa-shots/phone-home-part1.png")), out);
});

test("check_site: a page that shows, then crashes into Next.js's error screen, is reported", { skip: !existsSync(CHROME) && "no browser here", timeout: 120_000 }, async () => {
  const tools = join(root, "qa-tools");
  // Set up by the first test (same folder); make sure it's there when run alone
  if (!existsSync(join(tools, "check_site.mjs"))) {
    const stub = join(tools, "node_modules/@sparticuz/chromium");
    mkdirSync(stub, { recursive: true });
    symlinkSync(join(process.cwd(), "node_modules/puppeteer-core"), join(tools, "node_modules/puppeteer-core"));
    writeFileSync(join(stub, "package.json"), JSON.stringify({ name: "@sparticuz/chromium", type: "module", main: "index.js" }));
    writeFileSync(join(stub, "index.js"), `export default { args: ["--no-sandbox", "--disable-gpu"], executablePath: async () => ${JSON.stringify(CHROME)} };`);
  }
  copyFileSync(join(process.cwd(), "baba/qa-tools/check_site.mjs"), join(tools, "check_site.mjs"));

  // Like the black page users saw: the page appears, then a second later React's error boundary
  // replaces it (the error is caught, so it's logged to the console, not thrown)
  const crash = `<script>setTimeout(() => { console.error("Error: Minified React error #412"); document.body.innerHTML = "<h2>This page couldn\u2019t load</h2><p>Reload to try again, or go back.</p>"; }, 1000);</script>`;
  const files: Record<string, string> = {
    "/index.html": page("Home", crash),
    "/menu/index.html": page("Menu", `<script>console.error("Refused to connect to 'https://api.example.com/menu' because it violates the following Content Security Policy directive");</script>`),
  };
  const server = createServer((req, res) => {
    let path = (req.url ?? "/").split("?")[0].replace(/^\/__baba_base__/, "") || "/";
    if (path.endsWith("/")) path += "index.html";
    const body = files[path];
    res.writeHead(body ? 200 : 404, { "content-type": "text/html" });
    res.end(body ?? "not found");
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/__baba_base__`;
  let out = "";
  try {
    ({ stdout: out } = await promisify(execFile)("node", [join(tools, "check_site.mjs"), base, "/menu/"], { cwd: root, timeout: 100_000 }));
  } finally {
    server.close();
  }
  // Each page's result: its first line, then "  - problem" lines
  const block = (label: string) => out.split(/\n(?=(?:OK|PROBLEMS) {2})/).find((b) => b.startsWith(`PROBLEMS  ${label}  `)) ?? "";
  assert.match(block("desktop /"), /error screen/, out);
  assert.match(block("desktop /"), /browser error: Error: Minified React error #412/, out);
  assert.match(block("phone /"), /error screen/, out);
  assert.match(block("desktop /menu/"), /browser error: Refused to connect/, out);
  assert.doesNotMatch(block("desktop /menu/"), /error screen/, out);
  assert.doesNotMatch(out, /No problems found/, out);
});
