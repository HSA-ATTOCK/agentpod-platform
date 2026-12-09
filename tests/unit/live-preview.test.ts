import assert from "node:assert/strict";
import { test } from "node:test";
import { followThreadFiles, LIVE_FILE_MAX, siteFileEvent } from "../../src/lib/baba/live-site";
import type { BabaStreamEvent } from "../../src/lib/baba/protocol";
import { applySiteFile, buildSrcdoc, EMPTY_SITE, highlightText, LIVE_CSP, normalise, pagesOf, resolveRef } from "../../src/lib/live-preview";

test("siteFileEvent: writes and edits of web files only", () => {
  assert.deepEqual(siteFileEvent({ name: "write", input: { file_path: "/site/index.html", content: "<h1>Hi</h1>" } }), {
    type: "site_file",
    path: "/site/index.html",
    content: "<h1>Hi</h1>",
  });
  assert.deepEqual(siteFileEvent({ name: "edit", input: { file_path: "/site/a.css", old_string: "red", new_string: "blue", replace_all: true } }, "Website Builder"), {
    type: "site_file",
    path: "/site/a.css",
    edit: { old: "red", new: "blue", all: true },
    agent: "Website Builder",
  });
  assert.equal(siteFileEvent({ name: "write", input: { file_path: "/site/report.docx", content: "x" } }), null);
  assert.equal(siteFileEvent({ name: "read", input: { file_path: "/site/index.html" } }), null);
  assert.equal(siteFileEvent({ name: "write", input: { file_path: "/site/node_modules/x/index.js", content: "x" } }), null);
  assert.equal(siteFileEvent({ name: "write", input: { file_path: "/site/big.html", content: "x".repeat(LIVE_FILE_MAX + 1) } }), null);
  assert.equal(siteFileEvent({ name: "write", input: null }), null);
});

test("followThreadFiles: sends a specialist's website files and stops when its thread is done", async () => {
  const sent: BabaStreamEvent[] = [];
  const events = [
    { type: "agent.tool_use", name: "write", input: { file_path: "/w/index.html", content: "<p>one</p>" } },
    { type: "agent.tool_use", name: "bash", input: { command: "ls" } },
    { type: "session.thread_status_idle", stop_reason: { type: "requires_action" } },
    { type: "agent.tool_use", name: "edit", input: { file_path: "/w/index.html", old_string: "one", new_string: "two" } },
    { type: "session.thread_status_idle", stop_reason: { type: "end_turn" } },
    { type: "agent.tool_use", name: "write", input: { file_path: "/w/after.html", content: "never" } },
  ];
  await followThreadFiles({
    open: async () => (async function* () {
      yield* events;
    })(),
    agent: "Website Builder",
    emit: (e) => sent.push(e),
    signal: new AbortController().signal,
  });
  assert.deepEqual(
    sent.map((e) => (e.type === "site_file" ? [e.path, e.content ?? e.edit?.new, e.agent] : e.type)),
    [
      ["/w/index.html", "<p>one</p>", "Website Builder"],
      ["/w/index.html", "two", "Website Builder"],
    ],
  );
});

test("followThreadFiles: a stream that fails doesn't throw", async () => {
  await followThreadFiles({
    open: async () => {
      throw new Error("no stream");
    },
    agent: "X",
    emit: () => assert.fail("nothing to send"),
    signal: new AbortController().signal,
  });
});

test("applySiteFile: writes replace, edits change the copy, unknown edits are skipped", () => {
  let site = applySiteFile(EMPTY_SITE, { path: "/s/./index.html", content: "<h1>Cafe</h1><p>Old menu</p>" });
  assert.deepEqual(Object.keys(site.files), ["/s/index.html"]);
  assert.equal(site.version, 1);
  site = applySiteFile(site, { path: "/s/index.html", edit: { old: "Old menu", new: "<b>Fresh coffee daily</b>", all: false } });
  assert.equal(site.files["/s/index.html"], "<h1>Cafe</h1><p><b>Fresh coffee daily</b></p>");
  assert.deepEqual(site.last, { path: "/s/index.html", highlight: "Fresh coffee daily" });
  assert.equal(applySiteFile(site, { path: "/s/index.html", edit: { old: "not there", new: "x", all: false } }), site);
  assert.equal(applySiteFile(site, { path: "/s/other.html", edit: { old: "a", new: "b", all: false } }), site);
  const all = applySiteFile(applySiteFile(EMPTY_SITE, { path: "a.css", content: "red red" }), { path: "a.css", edit: { old: "red", new: "$&blue", all: true } });
  assert.equal(all.files["a.css"], "$&blue $&blue", "the new text is used as it is");
});

test("paths: normalise, resolve relative links, list pages index first", () => {
  assert.equal(normalise("/a/b/../c/./d.css"), "/a/c/d.css");
  assert.equal(resolveRef("/s/pages/menu.html", "../css/site.css?v=2"), "/s/css/site.css");
  assert.equal(resolveRef("/s/index.html", "https://example.com/x.css"), null);
  assert.equal(resolveRef("/s/index.html", "#top"), null);
  assert.equal(resolveRef("/s/index.html", "data:image/png;base64,AA"), null);
  assert.deepEqual(pagesOf({ "/s/menu.html": "", "/s/site.css": "", "/s/index.html": "" }), ["/s/index.html", "/s/menu.html"]);
});

test("highlightText: the visible words of a change", () => {
  assert.equal(highlightText('<div class="hero"><h2>Our menu</h2><p>Fresh coffee, cakes and sandwiches every day</p></div>'), "Fresh coffee, cakes and sandwiches every day");
  assert.equal(highlightText(".hero { color: red; }"), "");
  assert.equal(highlightText("Just text here"), "Just text here");
});

test("buildSrcdoc: puts the site's CSS, scripts and SVGs inline, locked down by its own rules", () => {
  const files = {
    "/s/index.html": '<!doctype html><html><head><link rel="stylesheet" href="css/site.css"><link rel="icon" href="x.ico"></head><body><img src="logo.svg" alt="Logo"><img src="photo.jpg"><img src="https://cdn.example/a.png"><script src="app.js"></script></body></html>',
    "/s/css/site.css": "body{color:green}</style><script>alert(1)</script>",
    "/s/logo.svg": '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
    "/s/app.js": 'console.log("</script>")',
  };
  const html = buildSrcdoc(files, "/s/index.html", { highlight: "Hello </script><b>", scrollY: 120 });
  // The rules come first in <head>
  assert.ok(html.indexOf(`content="${LIVE_CSP}"`) > html.indexOf("<head>"));
  assert.ok(html.indexOf(LIVE_CSP) < html.indexOf("<style"));
  assert.match(LIVE_CSP, /connect-src 'none'/);
  assert.match(LIVE_CSP, /form-action 'none'/);
  // CSS inline, and it can't close its own <style> early
  assert.match(html, /<style data-file="\/s\/css\/site.css">body\{color:green\}<\\\/style/);
  assert.match(html, /<link rel="icon" href="x.ico">/);
  // Script inline and safe
  assert.match(html, /<script data-file="\/s\/app.js">console.log\("<\\\/script>"\)<\/script>/);
  // SVG inline; a local photo is a placeholder; an https image stays
  assert.match(html, /src="data:image\/svg\+xml;charset=utf-8,%3Csvg/);
  assert.match(html, /Image%20coming%20soon/);
  assert.match(html, /src="https:\/\/cdn.example\/a.png"/);
  // The helper's settings can't break out of their <script>
  assert.ok(!html.includes("Hello </script><b>"));
  assert.match(html, /"scrollY":120/);
  assert.ok(html.lastIndexOf("data-baba-live") < html.lastIndexOf("</body>"));
});

test("buildSrcdoc: a bare fragment still gets a full page with the rules", () => {
  const html = buildSrcdoc({ "p.html": "<h1>Hi</h1>" }, "p.html");
  assert.match(html, /^<!doctype html><html><head><meta http-equiv="Content-Security-Policy"/);
  assert.match(html, /<h1>Hi<\/h1><script data-baba-live>/);
});
