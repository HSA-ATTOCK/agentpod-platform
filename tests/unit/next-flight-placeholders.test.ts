import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fillFlightData, fillPlaceholders, previewHtml } from "../../src/lib/sites/placeholders";

/**
 * Next.js page data ("flight" rows). A long text is written as "5:T<hex byte length>,<text>". If the
 * placeholders are swapped without fixing that length, React reads the wrong number of bytes, the
 * page shows for a moment and then turns into "This page couldn't load" (React error #412).
 * The fixtures are a real Next.js 16 static export built with Baba's placeholders.
 */

const fixtures = join(__dirname, "..", "fixtures", "next-export");
const preview = { basePath: "/p/f2caa09f62caa1a006e5a1aa", formEndpoint: "https://app.example.com/api/forms/f2caa09f62caa1a006e5a1aa", siteUrl: "https://d2s8pwglo2iccd.cloudfront.net/p/f2caa09f62caa1a006e5a1aa" };
const live = { basePath: "", formEndpoint: "https://app.example.com/api/forms/abc", siteUrl: "https://cafe.com" };
const LENGTH_TAGS = "TAOoUSsLlGgMmVb";

/** Reads flight rows the way React does (by bytes), failing on anything React couldn't read. */
function readRows(data: string): Map<string, string> {
  const buf = Buffer.from(data, "utf8");
  const rows = new Map<string, string>();
  let i = 0;
  while (i < buf.length) {
    const colon = buf.indexOf(0x3a, i);
    const id = buf.toString("latin1", i, colon);
    assert.match(id, /^[0-9a-f]{1,10}$/, `row id at byte ${i}: ${JSON.stringify(buf.toString("utf8", i, i + 30))}`);
    const tag = String.fromCharCode(buf[colon + 1]);
    if (LENGTH_TAGS.includes(tag)) {
      const comma = buf.indexOf(0x2c, colon + 2);
      const length = parseInt(buf.toString("latin1", colon + 2, comma), 16);
      assert.ok(comma + 1 + length <= buf.length, `row ${id} is longer than the data`);
      rows.set(id, buf.toString("utf8", comma + 1, comma + 1 + length));
      i = comma + 1 + length;
    } else {
      const newline = buf.indexOf(0x0a, colon);
      assert.ok(newline > 0, `row ${id} has no end`);
      rows.set(id, buf.toString("utf8", colon + 1, newline));
      i = newline + 1;
    }
  }
  return rows;
}

/** The page data inside a Next.js page's HTML, joined. */
const pageData = (html: string) =>
  [...html.matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)].map((m) => JSON.parse(m[1]) as string).join("");

const textRow = (id: string, text: string) => `${id}:T${Buffer.byteLength(text).toString(16)},${text}`;

test("text rows get their new byte length (accents, symbols and emoji count as several bytes)", () => {
  const text = 'Visit https://__baba_site__/menu or /__baba_base__/gallery — café ✓ 🎂\n9:"not a row"';
  const data = `1:"$Sreact.fragment"\n${textRow("5", text)}6:["$","p",null,{"children":"$5"}]\n`;
  for (const opts of [preview, live]) {
    const rows = readRows(fillFlightData(data, opts));
    assert.equal(rows.get("5"), `Visit ${opts.siteUrl}/menu or ${opts.basePath}/gallery — café ✓ 🎂\n9:"not a row"`);
    assert.equal(rows.get("6"), '["$","p",null,{"children":"$5"}]');
    assert.equal(rows.get("1"), '"$Sreact.fragment"');
    assert.equal(rows.size, 3);
  }
});

test("a real Next.js .txt page file still reads correctly after filling", () => {
  const original = readFileSync(join(fixtures, "index.txt"), "utf8");
  const before = readRows(original);
  const filled = fillPlaceholders(original, preview);
  assert.ok(!filled.includes("__baba_"), "no placeholder left");
  const after = readRows(filled);
  assert.deepEqual([...after.keys()], [...before.keys()], "the same rows, in order");
  // The old plain replacement broke exactly this (the bug behind the black "This page couldn't load")
  const naive = original.split("https://__baba_site__").join(preview.siteUrl).split("/__baba_base__").join(preview.basePath);
  assert.throws(() => assert.deepEqual([...readRows(naive).keys()], [...before.keys()]));
  // A live site (empty base path) shrinks the rows instead
  assert.deepEqual([...readRows(fillPlaceholders(original, live)).keys()], [...before.keys()]);
});

test("a real Next.js page's HTML: the page data inside it reads correctly after filling", () => {
  const original = readFileSync(join(fixtures, "index.html"), "utf8");
  const before = readRows(pageData(original));
  for (const filled of [fillPlaceholders(original, preview), previewHtml(original, preview), fillPlaceholders(original, live)]) {
    assert.ok(!filled.includes("__baba_"), "no placeholder left");
    assert.deepEqual([...readRows(pageData(filled)).keys()], [...before.keys()]);
    assert.ok(filled.includes("<h1>Home</h1>"));
    assert.ok(filled.includes("self.__next_f=self.__next_f||[]).push([0])"), "Next's start-up script is kept");
  }
  assert.ok(fillPlaceholders(original, preview).includes(`src="${preview.basePath}/_next/static/`), "script addresses filled");
});

test("page data split over several scripts (a text row can even start in one and end in the next)", () => {
  const text = "Our menu at https://__baba_site__/menu — fresh bread daily ✓";
  const data = `1:"$Sreact.fragment"\n${textRow("5", text)}6:["$","a",null,{"href":"/__baba_base__/about"}]\n`;
  const cut = data.indexOf("fresh");
  const script = (part: string) => `<script>self.__next_f.push([1,${JSON.stringify(part)}])</script>`;
  const html = `<html><body><a href="/__baba_base__/about">About</a><script>(self.__next_f=self.__next_f||[]).push([0])</script>${script(data.slice(0, cut))}<p>between</p>${script(data.slice(cut))}</body></html>`;
  const filled = fillPlaceholders(html, preview);
  assert.equal((filled.match(/self\.__next_f\.push\(\[1,/g) ?? []).length, 1, "joined into one script");
  assert.ok(filled.indexOf("push([0])") < filled.indexOf("push([1,"), "start-up script still first");
  assert.ok(filled.includes("<p>between</p>"));
  assert.ok(filled.includes(`<a href="${preview.basePath}/about">About</a>`));
  const rows = readRows(pageData(filled));
  assert.equal(rows.get("5"), `Our menu at ${preview.siteUrl}/menu — fresh bread daily ✓`);
  assert.equal(rows.get("6"), `["$","a",null,{"href":"${preview.basePath}/about"}]`);
});

test("the joined script stays safe inside HTML", () => {
  const text = "</script><script>alert(1)</script> & https://__baba_site__";
  const html = `<script>self.__next_f.push([1,${JSON.stringify(textRow("5", text)).replace(/</g, "\\u003c")}])</script>`;
  const filled = fillPlaceholders(html, preview);
  assert.equal((filled.match(/<\/script>/g) ?? []).length, 1, "no early </script>");
  assert.equal(readRows(pageData(filled)).get("5"), `</script><script>alert(1)</script> & ${preview.siteUrl}`);
});

test("binary rows are left exactly as they are; anything unexpected gets the plain replacement", () => {
  const data = `3:o5,ab\ncd${textRow("4", "/__baba_base__/x")}`;
  const rows = readRows(fillFlightData(data, preview));
  assert.equal(rows.get("3"), "ab\ncd");
  assert.equal(rows.get("4"), `${preview.basePath}/x`);
  // A wrong length (not real page data): no crash, just the plain replacement
  assert.equal(fillFlightData("5:Tfff,/__baba_base__/x", preview), `5:Tfff,${preview.basePath}/x`);
  // Pages with binary script pieces keep the plain replacement
  const binary = '<script>self.__next_f.push([3,"AAAA"])</script><script>self.__next_f.push([1,"1:\\"/__baba_base__\\"\\n"])</script>';
  assert.equal(fillPlaceholders(binary, preview), binary.split("/__baba_base__").join(preview.basePath));
});

test("files that aren't page data are filled as before", () => {
  const robots = "User-agent: *\nAllow: /\nSitemap: https://__baba_site__/sitemap.xml\n";
  assert.equal(fillPlaceholders(robots, live), "User-agent: *\nAllow: /\nSitemap: https://cafe.com/sitemap.xml\n");
  // Starts like a row id ("face:"), but it's just text
  assert.equal(fillPlaceholders("face: /__baba_base__/a\nnote https://__baba_site__", preview), `face: ${preview.basePath}/a\nnote ${preview.siteUrl}`);
  assert.equal(fillPlaceholders(".a{background:url(/__baba_base__/bg.png)}", preview), `.a{background:url(${preview.basePath}/bg.png)}`);
});

test("share-image addresses (site address + base path) aren't doubled on a preview", () => {
  // Next.js writes og:image as metadataBase + basePath + file; a preview's siteUrl already ends in the base path
  const meta = '<meta property="og:image" content="https://__baba_site__/__baba_base__/opengraph-image.png"/>';
  assert.equal(fillPlaceholders(meta, preview), `<meta property="og:image" content="${preview.siteUrl}/opengraph-image.png"/>`);
  assert.equal(fillPlaceholders(meta, live), '<meta property="og:image" content="https://cafe.com/opengraph-image.png"/>');
  // The address on its own and the base path on its own are filled as before
  assert.equal(fillPlaceholders("https://__baba_site__/menu /__baba_base__/menu", preview), `${preview.siteUrl}/menu ${preview.basePath}/menu`);
  // Inside Next.js page data the text row's byte length still matches after the replacement
  const text = "og https://__baba_site__/__baba_base__/opengraph-image.png and https://__baba_site__/__baba_base__";
  const data = `1:"$Sreact.fragment"\n${textRow("5", text)}6:["$","meta",null,{"content":"https://__baba_site__/__baba_base__/opengraph-image.png"}]\n`;
  for (const opts of [preview, live]) {
    const rows = readRows(fillFlightData(data, opts));
    assert.equal(rows.get("5"), `og ${opts.siteUrl}/opengraph-image.png and ${opts.siteUrl}`);
    assert.equal(rows.get("6"), `["$","meta",null,{"content":"${opts.siteUrl}/opengraph-image.png"}]`);
    assert.equal(rows.size, 3);
  }
});
