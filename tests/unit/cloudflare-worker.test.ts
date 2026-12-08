import assert from "node:assert/strict";
import { test } from "node:test";
import { mountPatterns, siteMount, sitePath, WORKER_SCRIPT } from "../../src/lib/integrations/cloudflare-api";

/**
 * The Worker Baba puts in front of a website's files, run here in Node. HTMLRewriter (Cloudflare's HTML
 * transformer) doesn't exist in Node, so a small stand-in applies the attribute handlers to each tag.
 */

type Handler = { element?: (el: FakeElement) => void };
class FakeElement {
  constructor(
    readonly tag: string,
    readonly attrs: Map<string, string>,
  ) {}
  getAttribute(name: string) {
    return this.attrs.has(name) ? this.attrs.get(name)! : null;
  }
  setAttribute(name: string, value: string) {
    this.attrs.set(name, value);
  }
}
class FakeRewriter {
  handlers: [string, Handler][] = [];
  on(selector: string, handler: Handler) {
    this.handlers.push([selector, handler]);
    return this;
  }
  transform(response: Response) {
    const handlers = this.handlers;
    const rewritten = response.text().then((html) =>
        html.replace(/<([a-z]+)((?:\s+[a-z-]+="[^"]*")*)\s*(\/?)>/g, (_all, tag: string, attrText: string, close: string) => {
          const attrs = new Map<string, string>();
          for (const [, k, v] of attrText.matchAll(/([a-z-]+)="([^"]*)"/g)) attrs.set(k, v);
          const el = new FakeElement(tag, attrs);
          for (const [selector, h] of handlers) {
            const match = selector === "*" || (selector === "meta[content]" && tag === "meta" && attrs.has("content"));
            if (match) h.element?.(el);
          }
          return `<${tag}${[...attrs].map(([k, v]) => ` ${k}="${v}"`).join("")}${close ? " /" : ""}>`;
        }),
    );
    const body = new ReadableStream({
      async start(controller) {
        controller.enqueue(new TextEncoder().encode(await rewritten));
        controller.close();
      },
    });
    return new Response(body, response);
  }
}

type WorkerModule = {
  default: { fetch(request: Request, env: unknown): Promise<Response> };
  fixCss(base: string, text: string): string;
  fixSrcset(base: string, value: string): string;
};

async function loadWorker() {
  (globalThis as { HTMLRewriter?: unknown }).HTMLRewriter = FakeRewriter;
  return (await import(`data:text/javascript;base64,${Buffer.from(WORKER_SCRIPT).toString("base64")}`)) as WorkerModule;
}

/** The site's files as Cloudflare would serve them (with the trailing-slash redirect). */
const files: Record<string, { body: string; type: string }> = {
  "/": { body: '<a href="/menu/"><img src="/img/cup.png" srcset="/img/cup.png 1x, /img/cup@2.png 2x"><link href="https://other.com/x"><a href="//cdn.com/y"><meta property="og:image" content="/img/og.png">', type: "text/html; charset=utf-8" },
  "/menu/": { body: "<h1>Menu</h1>", type: "text/html" },
  "/style.css": { body: "body{background:url(/img/bg.png)} .a{background:url('//cdn.com/z.png')}", type: "text/css" },
  "/img/cup.png": { body: "PNG", type: "image/png" },
};
const seen: string[] = [];
const env = (mounts: unknown) => ({
  BABA_PATHS: JSON.stringify(mounts),
  ASSETS: {
    async fetch(request: Request) {
      const path = new URL(request.url).pathname;
      seen.push(path);
      if (path === "/menu") return new Response(null, { status: 307, headers: { Location: "/menu/" } });
      const file = files[path];
      return file ? new Response(file.body, { headers: { "Content-Type": file.type } }) : new Response("404 page", { status: 404, headers: { "Content-Type": "text/html" } });
    },
  },
});
const mounts = [{ host: "6wix.com", path: "/bb" }];

test("paths for a website on another domain: checked and normalised", () => {
  assert.equal(sitePath("bb/"), "/bb");
  assert.equal(sitePath("/shop/cafe"), "/shop/cafe");
  assert.throws(() => sitePath("/"));
  assert.throws(() => sitePath("/a b"));
  assert.throws(() => sitePath("/../x"));
  assert.throws(() => sitePath("/a/b/c/d"));
  assert.deepEqual(siteMount("https://6wix.com/bb/"), { host: "6wix.com", path: "/bb" });
  assert.deepEqual(siteMount("6wix.com", "bb"), { host: "6wix.com", path: "/bb" });
  assert.throws(() => siteMount("6wix.com/bb", "/cc"));
  assert.throws(() => siteMount("6wix.com"));
  assert.deepEqual(mountPatterns({ host: "6wix.com", path: "/bb" }), ["6wix.com/bb", "6wix.com/bb/*"]);
});

test("the Worker serves the website's own addresses as before", async () => {
  const worker = await loadWorker();
  const res = await worker.default.fetch(new Request("https://bb.6wix.com/menu/"), env(mounts));
  assert.equal(await res.text(), "<h1>Menu</h1>");
  // No paths at all (a site that only has its own domain)
  const plain = await worker.default.fetch(new Request("https://cafe.example/"), { ASSETS: env([]).ASSETS });
  assert.match(await plain.text(), /href="\/menu\/"/);
});

test("under 6wix.com/bb: the path is taken off for the files and added to the site's links", async () => {
  const worker = await loadWorker();
  seen.length = 0;
  const home = await worker.default.fetch(new Request("https://6wix.com/bb/"), env(mounts));
  const html = await home.text();
  assert.equal(seen[0], "/");
  assert.match(html, /href="\/bb\/menu\/"/);
  assert.match(html, /src="\/bb\/img\/cup.png"/);
  assert.match(html, /srcset="\/bb\/img\/cup.png 1x, \/bb\/img\/cup@2.png 2x"/);
  assert.match(html, /content="\/bb\/img\/og.png"/);
  // Other sites' addresses are left alone
  assert.match(html, /href="https:\/\/other.com\/x"/);
  assert.match(html, /href="\/\/cdn.com\/y"/);

  const img = await worker.default.fetch(new Request("https://6wix.com/bb/img/cup.png"), env(mounts));
  assert.equal(await img.text(), "PNG");
  const css = await worker.default.fetch(new Request("https://6wix.com/bb/style.css"), env(mounts));
  assert.equal(await css.text(), "body{background:url(/bb/img/bg.png)} .a{background:url('//cdn.com/z.png')}");
});

test("under 6wix.com/bb: redirects keep the path, and /bb goes to /bb/", async () => {
  const worker = await loadWorker();
  const bare = await worker.default.fetch(new Request("https://6wix.com/bb?x=1"), env(mounts));
  assert.equal(bare.status, 301);
  assert.equal(bare.headers.get("Location"), "https://6wix.com/bb/?x=1");
  const menu = await worker.default.fetch(new Request("https://6wix.com/bb/menu"), env(mounts));
  assert.equal(menu.status, 307);
  assert.equal(menu.headers.get("Location"), "/bb/menu/");
  // /bbx isn't under /bb
  seen.length = 0;
  await worker.default.fetch(new Request("https://6wix.com/bbx"), env(mounts));
  assert.equal(seen[0], "/bbx");
});
