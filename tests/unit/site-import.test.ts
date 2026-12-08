import assert from "node:assert/strict";
import { test } from "node:test";
import { strFromU8, unzipSync, zipSync } from "fflate";
import { allowedByRobots, extractPage, isCrawlable, robotsDisallows, sitemapUrls } from "../../src/lib/site-import/extract";
import { collectWebsite, type Got } from "../../src/lib/site-import/import";
import { pageReport } from "../../src/lib/site-import/page-report";

const enc = (s: string) => new TextEncoder().encode(s);
const png = new Uint8Array(500).fill(7);

const SITE: Record<string, { type: string; body: Uint8Array; status?: number }> = {
  "https://example.org/": {
    type: "text/html",
    body: enc(`<html><head><title>Example Trust | Home</title><meta name="description" content="A community charity in Reading">
      <link rel="icon" href="/favicon.png"><meta property="og:image" content="https://cdn.example-images.com/hero.jpg"></head>
      <body><header><a href="/"><img class="site-logo" src="/img/logo.png" alt="Example Trust logo"></a>
      <nav><a href="/about/">About</a> <a href="/private/secret">Secret</a> <a href="https://facebook.com/exampletrust">Facebook</a></nav></header>
      <main><h1>Welcome to Example Trust</h1><p>Serving <strong>Reading</strong> since 1990.</p>
      <ul><li>Madrasa on weekdays</li><li>Jummah at 1:30pm</li></ul>
      <div style="background-image:url('/img/mosque.jpg')"></div>
      <p>Timetable: <a href="/files/timetable.pdf">download</a></p>
      <script>ignore()</script></main>
      <footer>Email <a href="mailto:info@example.org">info@example.org</a> or call 0118 123 4567</footer></body></html>`),
  },
  "https://example.org/about/": {
    type: "text/html; charset=utf-8",
    body: enc(`<html><head><title>About us</title></head><body><main><h2>Our history</h2><p>Founded by local families.</p>
      <table><tr><th>Day</th><th>Time</th></tr><tr><td>Friday</td><td>1:30pm</td></tr></table>
      <img src="/img/team.jpg" alt="Volunteers at the open day"></main></body></html>`),
  },
  "https://example.org/events/": {
    type: "text/html",
    body: enc(`<html><head><title>Events</title></head><body><main><h1>Events</h1><p>Eid fair on 12 April 2021.</p></main></body></html>`),
  },
  "https://example.org/robots.txt": { type: "text/plain", body: enc("User-agent: *\nDisallow: /private/\nSitemap: https://example.org/sitemap.xml\n") },
  "https://example.org/sitemap.xml": {
    type: "application/xml",
    body: enc(`<urlset><url><loc>https://example.org/</loc></url><url><loc>https://example.org/events/</loc></url></urlset>`),
  },
  "https://example.org/img/logo.png": { type: "image/png", body: png },
  "https://example.org/img/mosque.jpg": { type: "image/jpeg", body: png },
  "https://example.org/img/team.jpg": { type: "image/jpeg", body: png },
  "https://example.org/favicon.png": { type: "image/png", body: png },
  "https://cdn.example-images.com/hero.jpg": { type: "image/jpeg", body: png },
  "https://example.org/files/timetable.pdf": { type: "application/pdf", body: enc("%PDF-1.4 fake timetable") },
};

const requested: string[] = [];
async function fakeFetch(url: string): Promise<Got> {
  requested.push(url);
  const hit = SITE[url];
  if (!hit) return { url, status: 404, type: "text/html", body: enc("not found") };
  return { url, status: hit.status ?? 200, type: hit.type, body: hit.body };
}

test("reads a whole site: pages, logo, photos, documents and contact details", async () => {
  const result = await collectWebsite("example.org", undefined, fakeFetch);
  assert.ok(result.ok, "import worked");
  if (!result.ok) return;
  assert.deepEqual(result.counts, { pages: 3, images: 5, logos: 2, documents: 1 });
  // The zip it would hand to Baba
  const files = unzipSync(zipSync(result.files));
  const names = Object.keys(files).sort();
  assert.ok(names.includes("example.org/README.md"));
  assert.ok(names.includes("example.org/pages/home.md"));
  assert.ok(names.includes("example.org/pages/about.md"));
  assert.ok(names.includes("example.org/pages/events.md"), "page from the sitemap");
  assert.ok(names.some((n) => /^example\.org\/documents\/.*timetable\.pdf$/.test(n)));
  assert.equal(names.filter((n) => n.startsWith("example.org/images/")).length, 5);

  const home = strFromU8(files["example.org/pages/home.md"]);
  assert.match(home, /# Welcome to Example Trust/);
  assert.match(home, /Serving \*\*Reading\*\* since 1990\./);
  assert.match(home, /- Jummah at 1:30pm/);
  assert.doesNotMatch(home, /ignore\(\)/, "scripts left out");
  const about = strFromU8(files["example.org/pages/about.md"]);
  assert.match(about, /\| Friday \| 1:30pm \|/);

  const readme = strFromU8(files["example.org/README.md"]);
  assert.match(readme, /info@example\.org/);
  assert.match(readme, /01181234567/);
  assert.match(readme, /facebook\.com\/exampletrust/);
  assert.match(readme, /Logo candidates \(2\)/);
  assert.match(readme, /robots\.txt asks crawlers to skip: \/private\//);

  const images = JSON.parse(strFromU8(files["example.org/images.json"])) as { url: string; alt: string; logo: boolean }[];
  assert.equal(images[0].logo, true, "logos first");
  assert.ok(images.some((i) => i.alt === "Volunteers at the open day"));
  assert.ok(!requested.some((u) => u.includes("/private/")), "robots.txt respected");
});

test("reports a site that can't be opened instead of pretending", async () => {
  const down = await collectWebsite("https://down.example/", undefined, async (url) => ({ url, status: 503, type: "text/html", body: enc("") }));
  assert.equal(down.ok, false);
  assert.match(down.ok ? "" : down.text, /error 503/);
});

test("refuses private and odd addresses", async () => {
  for (const url of ["http://127.0.0.1/", "http://10.0.0.5/", "http://169.254.169.254/latest", "http://localhost:3000/", "https://example.org:8443/", "ftp://example.org/", "https://user:pw@example.org/"]) {
    const result = await collectWebsite(url, undefined, fakeFetch);
    assert.equal(result.ok, false, url);
  }
});

test("page reading helpers", () => {
  assert.deepEqual(robotsDisallows("User-agent: Googlebot\nDisallow: /g\nUser-agent: *\nDisallow: /admin\nDisallow:\n"), ["/admin"]);
  assert.equal(allowedByRobots("https://a.com/admin/x", ["/admin"]), false);
  assert.equal(allowedByRobots("https://a.com/about", ["/admin", "/*.php$"]), true);
  assert.equal(allowedByRobots("https://a.com/x.php", ["/*.php$"]), false);
  assert.deepEqual(sitemapUrls("<sitemapindex><sitemap><loc>https://a.com/s1.xml</loc></sitemap></sitemapindex>"), { pages: [], sitemaps: ["https://a.com/s1.xml"] });
  assert.equal(isCrawlable("https://www.a.com/about", "https://a.com/"), true);
  assert.equal(isCrawlable("https://other.com/about", "https://a.com/"), false);
  assert.equal(isCrawlable("https://a.com/wp-admin/", "https://a.com/"), false);
  assert.equal(isCrawlable("https://a.com/photo.jpg", "https://a.com/"), false);
  const page = extractPage('<img srcset="/s.jpg 300w, /big.jpg 1200w" alt="Big"><img data-src="/lazy.jpg">', "https://a.com/");
  assert.deepEqual(page.images.map((i) => i.url), ["https://a.com/big.jpg", "https://a.com/lazy.jpg"]);
});

test("opens JavaScript-built pages in the real browser and follows the links it finds", async () => {
  const scripts = "<script src='/a.js'></script>".repeat(8);
  const shell = (title: string) => enc(`<html><head><title>${title}</title>${scripts}</head><body><div id="root"></div></body></html>`);
  const built = (body: string) => enc(`<html><head><title>Spa</title></head><body><main>${body}</main></body></html>`);
  const spa: Record<string, Uint8Array> = {
    "https://spa.example.org/": shell("Spa"),
    "https://spa.example.org/services": shell("Services"),
  };
  const browserView: Record<string, Uint8Array> = {
    "https://spa.example.org/": built(`<h1>Bright Dental</h1><p>${"Friendly family dentist in Leeds. ".repeat(20)}</p><a href="/services">Services</a>`),
    "https://spa.example.org/services": built(`<h1>Services</h1><p>${"Check-ups, hygiene and whitening. ".repeat(20)}</p>`),
  };
  const fetcher = async (url: string): Promise<Got> =>
    spa[url] ? { url, status: 200, type: "text/html", body: spa[url] } : { url, status: 404, type: "text/html", body: enc("") };
  const rendered: string[] = [];
  const render = async (url: string): Promise<Got | null> => {
    rendered.push(url);
    return browserView[url] ? { url, status: 200, type: "text/html", body: browserView[url] } : null;
  };

  const result = await collectWebsite("spa.example.org", undefined, fetcher, render);
  assert.ok(result.ok);
  if (!result.ok) return;
  assert.deepEqual(rendered.sort(), ["https://spa.example.org/", "https://spa.example.org/services"]);
  assert.equal(result.counts.pages, 2, "the Services link only exists after JavaScript runs");
  const files = unzipSync(zipSync(result.files));
  assert.match(strFromU8(files["spa.example.org/pages/home.md"]), /Friendly family dentist in Leeds/);
  assert.match(strFromU8(files["spa.example.org/README.md"]), /2 page\(s\) were opened in a real browser/);

  // Without a browser it still works, and says what's missing
  const plain = await collectWebsite("spa.example.org", undefined, fetcher, null);
  assert.ok(plain.ok);
  if (plain.ok) assert.match(plain.summary, /No browser is installed on this server/);
});

test("uses the real browser when a site refuses plain reads", async () => {
  const fetcher = async (url: string): Promise<Got> => ({ url, status: 403, type: "text/html", body: enc("Access denied") });
  const render = async (url: string): Promise<Got | null> =>
    url === "https://guarded.example.org/" ? { url, status: 200, type: "text/html", body: enc(`<html><head><title>Guarded</title></head><body><h1>Guarded Ltd</h1><p>We make doors.</p></body></html>`) } : null;
  const result = await collectWebsite("guarded.example.org", undefined, fetcher, render);
  assert.ok(result.ok);
  if (result.ok) {
    assert.equal(result.counts.pages, 1);
    assert.match(result.summary, /refused a plain read, so it was opened in a real browser/);
  }
  const without = await collectWebsite("guarded.example.org", undefined, fetcher, null);
  assert.equal(without.ok, false);
});

test("read_web_page: a page's status, address after redirects, title, text and links", () => {
  const html = `<html><head><title>Bean &amp; Brew menu</title><meta name="description" content="Coffee and cake"></head>
    <body><nav><a href="/about">About</a></nav><h1>Menu</h1><p>Flat white £3.20</p><a href="https://shop.example/">Shop</a></body></html>`;
  const report = pageReport({ url: "https://6wix.com/ab/", status: 200, type: "text/html; charset=utf-8", body: new TextEncoder().encode(html) }, "https://6wix.com/ab");
  assert.match(report, /^Address: https:\/\/6wix\.com\/ab\/ \(after redirects from https:\/\/6wix\.com\/ab\)\nStatus: 200 \(OK\)/);
  assert.match(report, /Title: Bean & Brew menu/);
  assert.match(report, /Description: Coffee and cake/);
  assert.match(report, /Flat white £3\.20/);
  assert.match(report, /- https:\/\/6wix\.com\/about/);
  assert.match(report, /- https:\/\/shop\.example\//);

  const missing = pageReport({ url: "https://6wix.com/zz", status: 404, type: "text/html", body: new TextEncoder().encode("<h1>Not found</h1>") }, "https://6wix.com/zz");
  assert.match(missing, /Status: 404 \(not found\)/);
  assert.doesNotMatch(missing, /after redirects/);

  // Plain text comes back as it is; long text is cut and says so; files aren't read
  const robots = pageReport({ url: "https://6wix.com/robots.txt", status: 200, type: "text/plain", body: new TextEncoder().encode("User-agent: *\nAllow: /") }, "https://6wix.com/robots.txt");
  assert.match(robots, /Type: text\/plain\n\nUser-agent: \*\nAllow: \//);
  const long = pageReport({ url: "https://x.example/a.txt", status: 200, type: "text/plain", body: new TextEncoder().encode("a".repeat(50)) }, "https://x.example/a.txt", 10);
  assert.match(long, /a{10}\n\n\[Cut here: the page continues for 40 more characters\.\]/);
  const pdf = pageReport({ url: "https://x.example/t.pdf", status: 200, type: "application/pdf", body: new Uint8Array(4096) }, "https://x.example/t.pdf");
  assert.match(pdf, /Type: application\/pdf, 4 KB\. read_web_page reads web pages and text; for PDFs and pictures of a website use website_import\./);
  assert.match(pageReport({ url: "https://x.example/", status: 204, type: "", body: new Uint8Array() }, "https://x.example/"), /The page is empty\./);
});
