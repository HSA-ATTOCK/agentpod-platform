import assert from "node:assert/strict";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { strFromU8 } from "fflate";
import type { CopyProgress } from "../../src/types/chat";
import { captureReplica, type ReplicaDeps } from "../../src/lib/site-import/replica";

/** Chromium for the test: the server's (CHROMIUM_PATH) or Playwright's copy in this container. */
function chromium() {
  if (process.env.CHROMIUM_PATH && existsSync(process.env.CHROMIUM_PATH)) return process.env.CHROMIUM_PATH;
  const root = "/opt/pw-browsers";
  if (!existsSync(root)) return null;
  for (const dir of readdirSync(root).filter((d) => /^chromium-\d+$/.test(d))) {
    for (const sub of ["chrome-linux64/chrome", "chrome-linux/chrome"]) if (existsSync(`${root}/${dir}/${sub}`)) return `${root}/${dir}/${sub}`;
  }
  return null;
}

// A tiny PNG (2x2, red) and a real font file are enough to prove pictures and fonts are copied
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMAAAAc+AQX5ThlkAAAAAElFTkSuQmCC", "base64");

const SITE_CSS = `@import "theme.css";
@font-face{font-family:"Rose";src:url("../fonts/rose.woff2") format("woff2")}
body{margin:0;background:#fff url(/img/dot.png) repeat-x;font-family:"Rose",serif}
.logo{width:40px;height:40px}`;

function site(): Record<string, { type: string; body: string | Buffer }> {
  const page = (title: string, body: string) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/css/site.css" integrity="sha384-${createHash("sha384").update(SITE_CSS).digest("base64")}" crossorigin="anonymous">
<link rel="icon" href="/favicon.png">
<script src="/js/app.js"></script>
<style>.inline-bg{background:url('/img/dot.png');width:20px;height:20px}</style>
</head><body onload="track()">${body}</body></html>`;
  return {
    "/": {
      type: "text/html",
      body: page(
        "Rose Bakery",
        `<header><img class="logo" src="/img/logo.png" srcset="/img/logo.png 1x, /img/logo@2x.png 2x" alt="Rose Bakery"><nav><a href="/about">About</a> <a href="/private/x">Staff</a> <a href="/blog/">Blog</a> <a href="https://instagram.com/rose">Instagram</a> <a href="#menu">Menu</a></nav></header>
<main><h1>Fresh bread every morning</h1><div id="slot"></div><div class="inline-bg"></div><div style="background-image:url(/img/dot.png);width:8px;height:8px"></div>
<form id="contact" action="/send.php" method="post"><label>Name <input name="name"></label><label>Email <input type="email" id="email"></label><textarea name="message"></textarea><button>Send</button></form>
<form action="/login" method="post"><input type="email" name="user"><input type="password" name="pass"><button>Sign in</button></form>
<a id="menu-pdf" href="/files/menu.pdf">Menu (PDF)</a></main>`,
      ),
    },
    "/about": { type: "text/html", body: page("About", `<main><h1>About us</h1><img src="/img/logo.png" alt=""><a href="/">Home</a></main>`) },
    "/blog/": { type: "text/html", body: page("Blog", `<main><h1>Blog</h1></main>`) },
    "/private/x": { type: "text/html", body: page("Staff", `<main>staff only</main>`) },
    "/robots.txt": { type: "text/plain", body: "User-agent: *\nDisallow: /private/\n" },
    "/css/site.css": {
      type: "text/css",
      body: SITE_CSS,
    },
    "/css/theme.css": { type: "text/css", body: `h1{letter-spacing:2px}` },
    "/fonts/rose.woff2": { type: "font/woff2", body: Buffer.from("not-a-real-font") },
    "/img/logo.png": { type: "image/png", body: PNG },
    "/img/logo@2x.png": { type: "image/png", body: PNG },
    "/img/dot.png": { type: "image/png", body: PNG },
    "/favicon.png": { type: "image/png", body: PNG },
    "/files/menu.pdf": { type: "application/pdf", body: "%PDF-1.4 menu" },
    "/js/app.js": {
      type: "application/javascript",
      body: `function track(){}
document.addEventListener("DOMContentLoaded",()=>{
  const p=document.createElement("p");p.id="js";p.textContent="Built by JavaScript";document.getElementById("slot")?.appendChild(p);
  const s=document.createElement("style");document.head.appendChild(s);s.sheet.insertRule("h1{color:rgb(1, 2, 3)}");
});`,
    },
  };
}

function serve(files: Record<string, { type: string; body: string | Buffer }>): Promise<Server> {
  const server = createServer((req, res) => {
    const path = decodeURIComponent((req.url ?? "/").split("?")[0]);
    const file = files[path];
    if (!file) {
      res.writeHead(404, { "content-type": "text/plain" }).end("not found");
      return;
    }
    res.writeHead(200, { "content-type": file.type }).end(file.body);
  });
  return new Promise((done) => server.listen(0, "127.0.0.1", () => done(server)));
}

const executable = chromium();

test("copies a website exactly: styles, fonts, pictures, script-built content, forms made safe", { skip: !executable && "no Chromium here" }, async () => {
  const original = await serve(site());
  const origin = `http://127.0.0.1:${(original.address() as AddressInfo).port}`;
  const deps: ReplicaDeps = {
    executablePath: executable!,
    allowHost: async () => true,
    checkStart: (raw) => new URL(raw),
    fetchFile: async (url, maxBytes) => {
      const r = await fetch(url);
      const body = new Uint8Array(await r.arrayBuffer());
      if (body.byteLength > maxBytes) throw new Error("Too big.");
      return { url: r.url, status: r.status, type: r.headers.get("content-type") ?? "", body };
    },
    onProgress: (p) => progress.push(p),
  };
  const progress: CopyProgress[] = [];
  let copy: Server | null = null;
  try {
    const result = await captureReplica(`${origin}/`, { maxPages: 2 }, deps);
    assert.ok(result.ok, result.ok ? "" : result.text);
    const files = result.files;
    const at = (p: string) => {
      const f = files[`${result.host}/${p}`];
      assert.ok(f, `missing ${p}; have ${Object.keys(files).join(", ")}`);
      return strFromU8(f as Uint8Array);
    };
    const home = at("site/index.html");
    const about = at("site/about/index.html");

    // The chat's copy card heard how it went: pages, then files, then packing
    const phases = progress.map((p) => p.phase).filter((ph, i, all) => ph !== all[i - 1]);
    assert.deepEqual(phases, ["pages", "files", "packing"], `phases: ${progress.map((p) => p.phase).join(",")}`);
    assert.equal(progress[0].pages, 0);
    assert.equal(progress[0].maxPages, 2);
    assert.equal(progress.at(-1)!.pages, 2);
    assert.ok(progress.filter((p) => p.phase === "pages").some((p) => p.current === "/"), "names the page being copied");
    assert.ok(progress.at(-1)!.filesTotal > 0 && progress.at(-1)!.files === result.counts.files, `files ${progress.at(-1)!.files} of ${progress.at(-1)!.filesTotal}`);
    assert.ok(progress.every((p, i) => i === 0 || p.updatedAt >= progress[i - 1].updatedAt));
    assert.ok(progress.every((p) => p.startedAt === progress[0].startedAt));
    assert.equal(files[`${result.host}/site/private/x/index.html`], undefined, "robots.txt is respected");
    assert.equal(files[`${result.host}/site/blog/index.html`], undefined, "stops at the page limit");

    // What the page looked like after its scripts ran, without the scripts
    assert.match(home, /Built by JavaScript/);
    assert.doesNotMatch(home, /<script/i);
    assert.doesNotMatch(home, /onload=/i);
    assert.match(home, /color: rgb\(1, 2, 3\)/, "styles added by scripts are kept");
    assert.doesNotMatch(home, /integrity=/);

    // Every file is copied and linked relatively; nothing points at the original site any more
    assert.doesNotMatch(home, new RegExp(origin.replace(/[.:/]/g, "\\$&") + "/(css|img|fonts|favicon)"));
    assert.match(home, /href="assets\/site-[a-z0-9]+\.css"/);
    assert.match(home, /src="assets\/logo-[a-z0-9]+\.png" srcset="assets\/logo-[a-z0-9]+\.png 1x, assets\/logo-2x-[a-z0-9]+\.png 2x"/);
    assert.match(about, /href="\.\.\/assets\/site-[a-z0-9]+\.css"/);
    const cssName = /href="(assets\/site-[a-z0-9]+\.css)"/.exec(home)![1];
    const css = at(`site/${cssName}`);
    assert.match(css, /@import url\("theme-[a-z0-9]+\.css"\)/);
    assert.match(css, /url\("rose-[a-z0-9]+\.woff2"\) format\("woff2"\)/);
    assert.match(css, /url\("dot-[a-z0-9]+\.png"\)/);
    assert.match(home, /\.inline-bg\{background:url\("assets\/dot-[a-z0-9]+\.png"\)/);
    assert.match(home, /style="background-image: ?url\(&quot;assets\/dot-[a-z0-9]+\.png&quot;\)/);
    assert.match(home, /href="assets\/menu-[a-z0-9]+\.pdf"/, "linked documents are copied");

    // Links: copied pages are relative, the rest keep their real address
    assert.match(home, /href="about\/index\.html"/);
    assert.match(about, /href="\.\.\/index\.html"/);
    assert.ok(home.includes(`href="${origin}/blog/"`), "a page that wasn't copied keeps its address");
    assert.ok(home.includes(`href="${origin}/private/x"`));
    assert.match(home, /href="https:\/\/instagram\.com\/rose"/);
    assert.match(home, /href="#menu"/);

    // Forms: the contact form reaches Baba; the sign-in form can't collect anything
    const contact = /<form[^>]*id="contact"[^>]*>[\s\S]*?<\/form>/.exec(home)![0];
    assert.match(contact, /action="__BABA_FORM_ENDPOINT__"/);
    assert.match(contact, /name="_form" value="contact"/);
    assert.match(contact, /name="_gotcha"/);
    assert.match(contact, /type="email" id="email" name="email"/, "a field without a name gets one");
    const login = /<form[^>]*data-baba-blocked="sign-in"[^>]*>[\s\S]*?<\/form>/.exec(home)![0];
    assert.doesNotMatch(login, /action=/);
    assert.doesNotMatch(login, /name="(user|pass)"/, "its fields have no names, so nothing can be sent");
    assert.match(login, /<input type="password" autocomplete="off">/);
    assert.match(login, /<button type="button">Sign in<\/button>/);

    // Screenshots of the original for comparison, and a README for the team
    for (const shot of ["index-desktop.jpg", "index-phone.jpg", "about-desktop.jpg"]) assert.ok(files[`${result.host}/screenshots/${shot}`], shot);
    const readme = at("README.md");
    assert.match(readme, /sign-in form/i);
    assert.match(readme, /index\.html/);
    assert.equal(result.counts.pages, 2);
    assert.equal(result.counts.blockedForms, 1);

    // The copy looks the same as the original, pixel for pixel
    const copied: Record<string, { type: string; body: string | Buffer }> = {};
    for (const [name, bytes] of Object.entries(files)) {
      const prefix = `${result.host}/site/`;
      if (!name.startsWith(prefix)) continue;
      const path = `/${name.slice(prefix.length)}`;
      const type = path.endsWith(".html") ? "text/html" : path.endsWith(".css") ? "text/css" : path.endsWith(".png") ? "image/png" : path.endsWith(".woff2") ? "font/woff2" : "application/octet-stream";
      copied[path] = { type, body: Buffer.from(bytes as Uint8Array) };
      if (path.endsWith("/index.html")) copied[path.slice(0, -"index.html".length)] = copied[path];
    }
    copy = await serve(copied);
    const copyOrigin = `http://127.0.0.1:${(copy.address() as AddressInfo).port}`;
    const { default: puppeteer } = await import("puppeteer-core");
    const browser = await puppeteer.launch({ executablePath: executable!, headless: true, args: ["--no-sandbox"] });
    try {
      const shot = async (url: string) => {
        const page = await browser.newPage();
        await page.setViewport({ width: 900, height: 700 });
        await page.goto(url, { waitUntil: "networkidle0" });
        const png = await page.screenshot({ type: "png" });
        const h1 = await page.$eval("h1", (el) => getComputedStyle(el).color);
        await page.close();
        return { png: Buffer.from(png), h1 };
      };
      const a = await shot(`${origin}/`);
      const b = await shot(`${copyOrigin}/`);
      assert.equal(b.h1, "rgb(1, 2, 3)");
      if (!a.png.equals(b.png) && process.env.REPLICA_SHOTS) {
        writeFileSync(`${process.env.REPLICA_SHOTS}/original.png`, a.png);
        writeFileSync(`${process.env.REPLICA_SHOTS}/copy.png`, b.png);
      }
      assert.ok(a.png.equals(b.png), "the copy's screenshot is identical to the original's");
    } finally {
      await browser.close();
    }
  } finally {
    original.close();
    copy?.close();
  }
});

test("refuses an address it may not read", async () => {
  const result = await captureReplica("http://localhost/", { maxPages: 1 }, {
    executablePath: executable ?? "/none",
    allowHost: async () => false,
    checkStart: () => {
      throw new Error("That address points to a private network.");
    },
    fetchFile: async () => {
      throw new Error("unused");
    },
  });
  assert.equal(result.ok, false);
  assert.match(result.ok ? "" : result.text, /private network/);
});
