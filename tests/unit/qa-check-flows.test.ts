import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { promisify } from "node:util";

/**
 * Runs the real check_flows.mjs (the QA Reviewer's click-through check) in a real browser against a tiny site
 * with a "Book now" button. The button links to __BABA_BOOKING_URL__, which only gets its real address when the
 * site is published: during checks it must open a stand-in page, not count as a broken link. Skipped where
 * there is no browser.
 */
const CHROME = "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome";
const root = mkdtempSync(join(tmpdir(), "qa-check-flows-"));
after(() => rmSync(root, { recursive: true, force: true }));

test("check_flows: a Book button to __BABA_BOOKING_URL__ opens a stand-in booking page, not a broken link", { skip: !existsSync(CHROME) && "no browser here", timeout: 120_000 }, async () => {
  const tools = join(root, "qa-tools");
  const stub = join(tools, "node_modules/@sparticuz/chromium");
  mkdirSync(stub, { recursive: true });
  copyFileSync(join(process.cwd(), "baba/qa-tools/check_flows.mjs"), join(tools, "check_flows.mjs"));
  symlinkSync(join(process.cwd(), "node_modules/puppeteer-core"), join(tools, "node_modules/puppeteer-core"));
  writeFileSync(join(stub, "package.json"), JSON.stringify({ name: "@sparticuz/chromium", type: "module", main: "index.js" }));
  writeFileSync(join(stub, "index.js"), `export default { args: ["--no-sandbox", "--disable-gpu"], executablePath: async () => ${JSON.stringify(CHROME)} };`);

  const home =
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="icon" href="data:,"><title>Smile Dental</title></head><body>' +
    '<h1>Smile Dental</h1><a href="__BABA_BOOKING_URL__?service=check-up">Book now</a> <a href="/__baba_base__/gone/">Old page</a> <a href="/__baba_base__/menu/">Menu</a></body></html>';
  // Shows, then a second later turns into Next.js's error screen (React caught the crash and only logged it)
  const menu =
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="icon" href="data:,"><title>Menu</title></head><body><h1>Menu</h1>' +
    '<script>setTimeout(() => { console.error("Error: Connection closed."); document.body.innerHTML = "<h2>This page couldn\\u2019t load</h2>"; }, 800);</script></body></html>';
  const pages: Record<string, string> = { "/": home, "/menu/": menu };
  const server = createServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0].replace(/^\/__baba_base__/, "") || "/";
    res.writeHead(pages[path] ? 200 : 404, { "content-type": "text/html" });
    res.end(pages[path] ?? "not found");
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/__baba_base__`;
  const flows = join(root, "flows.json");
  writeFileSync(
    flows,
    JSON.stringify([
      { name: "book", steps: [{ go: "/" }, { clickText: "Book now" }, { expectUrl: "__BABA_BOOKING_URL__" }, { expectText: "Online booking" }] },
      { name: "a real broken link is still caught", steps: [{ go: "/" }, { clickText: "Old page" }, { wait: 300 }] },
      { name: "a page that crashes after it appears is caught", steps: [{ go: "/" }, { clickText: "Menu" }, { expectText: "Menu" }] },
    ]),
  );

  const project = join(root, "project");
  mkdirSync(project);
  let out = "";
  try {
    ({ stdout: out } = await promisify(execFile)("node", [join(tools, "check_flows.mjs"), base, flows], { cwd: project, timeout: 100_000 }));
  } finally {
    server.close();
  }
  assert.match(out, /PASS {2}book \(desktop\)/, out);
  assert.doesNotMatch(out, /ERROR 404 \S*__BABA_BOOKING_URL__/, out);
  assert.match(out, /FAIL {2}a real broken link is still caught[\s\S]*ERROR 404 \S*\/gone\//, out);
  assert.match(out, /FAIL {2}a page that crashes after it appears is caught[\s\S]*ERROR the page turned into the error screen[\s\S]*ERROR browser error: Error: Connection closed\./, out);
  assert.match(out, /2 of 3 flow\(s\) failed/, out);
});
