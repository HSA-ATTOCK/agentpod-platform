import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { strFromU8, unzipSync } from "fflate";
import { exampleFacts, SALES_SUMMARY, SOCIAL_POSTS, SUPPLIER_REPLIES } from "../../src/lib/examples/example-content";
import { EXAMPLES, exampleBySlug, tryHref } from "../../src/lib/examples/examples";
import { videoEmbed } from "../../src/lib/marketing/video";

const PUBLIC = join(process.cwd(), "public");

test("videoEmbed accepts YouTube, Vimeo, Loom and direct video files", () => {
  const yt = "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?rel=0";
  assert.equal(videoEmbed("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10")?.src, yt);
  assert.equal(videoEmbed("https://youtu.be/dQw4w9WgXcQ")?.src, yt);
  assert.equal(videoEmbed("https://m.youtube.com/shorts/dQw4w9WgXcQ")?.src, yt);
  assert.equal(videoEmbed("https://www.youtube.com/embed/dQw4w9WgXcQ")?.src, yt);
  assert.equal(videoEmbed("https://vimeo.com/123456789")?.src, "https://player.vimeo.com/video/123456789?dnt=1");
  assert.equal(videoEmbed("https://player.vimeo.com/video/123456789")?.src, "https://player.vimeo.com/video/123456789?dnt=1");
  assert.equal(videoEmbed("https://www.loom.com/share/abcdef1234567890")?.src, "https://www.loom.com/embed/abcdef1234567890");
  assert.deepEqual(videoEmbed(" https://cdn.example.com/demo.mp4 "), { kind: "file", src: "https://cdn.example.com/demo.mp4" });
});

test("videoEmbed refuses anything else", () => {
  for (const bad of [
    null,
    "",
    "not a url",
    "http://www.youtube.com/watch?v=dQw4w9WgXcQ", // not https
    "https://www.youtube.com/watch?v=x", // id too short
    "https://www.youtube.com/watch?v=<script>",
    "https://evil.example/watch?v=dQw4w9WgXcQ",
    "https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ",
    "https://cdn.example.com/demo.mov",
    "javascript:alert(1)",
    "https://vimeo.com/channels/staff",
  ]) {
    assert.equal(videoEmbed(bad), null, String(bad));
  }
});

test("every example has its files in public/ and a try-it prompt", () => {
  assert.equal(new Set(EXAMPLES.map((e) => e.slug)).size, EXAMPLES.length);
  for (const example of EXAMPLES) {
    assert.ok(example.steps.length >= 3 && example.specialists.length > 0, example.slug);
    for (const file of [...example.files.map((f) => f.href), ...(example.preview ? [example.preview.src] : [])]) {
      assert.ok(file.startsWith("/example-files/"), file);
      assert.ok(existsSync(join(PUBLIC, file)), `missing ${file}`);
    }
    const href = tryHref(example);
    assert.ok(href.startsWith("/ask?prompt="));
    assert.equal(new URL(href, "https://x.example").searchParams.get("prompt"), example.tryPrompt);
  }
  assert.equal(exampleBySlug("cafe-website")?.title, "Café website");
  assert.equal(exampleBySlug("nope"), null);
});

test("the café website zip holds the same pages as the preview", () => {
  const zip = unzipSync(new Uint8Array(readFileSync(join(PUBLIC, "example-files/cafe-website.zip"))));
  for (const name of ["index.html", "menu.html", "visit.html", "styles.css"]) {
    const inZip = Object.keys(zip).find((k) => k === name || k.endsWith(`/${name}`));
    assert.ok(inZip, `${name} in the zip`);
    assert.equal(strFromU8(zip[inZip]), readFileSync(join(PUBLIC, "example-files/cafe-website", name), "utf8"), `${name} matches`);
  }
});

test("example pages use no scripts or outside resources (they're served with a script-free policy)", () => {
  for (const page of ["cafe-website/index.html", "cafe-website/menu.html", "cafe-website/visit.html", "weekly-sales-report/report.html"]) {
    const html = readFileSync(join(PUBLIC, "example-files", page), "utf8");
    assert.doesNotMatch(html, /<script/i, page);
    assert.doesNotMatch(html, /\son[a-z]+\s*=/i, `${page} has an inline event handler`);
    assert.doesNotMatch(html, /(src|href)\s*=\s*["']https?:/i, `${page} loads something from another site`);
    assert.match(html, /made-up café/i, `${page} says the café is made up`);
  }
});

test("the sales report's numbers add up from the sample data", () => {
  const csv = readFileSync(join(PUBLIC, "example-files/weekly-sales-report/sales-weeks-48-49.csv"), "utf8").trim().split(/\r?\n/);
  assert.equal(csv[0], "date,shop,category,product,quantity,unit_price,total");
  let week49 = 0;
  let week48 = 0;
  let items49 = 0;
  for (const line of csv.slice(1)) {
    // A product name may be quoted with a comma in it, so read the numbers from the end
    const cells = line.split(",");
    const date = cells[0];
    const total = Number(cells[cells.length - 1]);
    const quantity = Number(cells[cells.length - 3]);
    assert.ok(Number.isFinite(total) && Number.isInteger(quantity), line);
    if (date >= "2026-11-30") {
      week49 += total;
      items49 += quantity;
    } else week48 += total;
  }
  assert.ok(Math.abs(week49 - SALES_SUMMARY.totalWeek49) < 0.01, `week 49 ${week49} vs ${SALES_SUMMARY.totalWeek49}`);
  assert.ok(Math.abs(week48 - SALES_SUMMARY.totalWeek48) < 0.01, `week 48 ${week48} vs ${SALES_SUMMARY.totalWeek48}`);
  assert.equal(items49, SALES_SUMMARY.itemsWeek49);
  assert.equal(Math.round(((week49 - week48) / week48) * 1000) / 10, SALES_SUMMARY.changePct);
  const facts = exampleFacts("weekly-sales-report");
  assert.equal(facts[0].value, `£${Math.round(SALES_SUMMARY.totalWeek49).toLocaleString("en-GB")}`);
  assert.equal(exampleFacts("cafe-website").length, 0);
});

test("the posts and replies are complete", () => {
  assert.equal(SOCIAL_POSTS.length, 7);
  for (const p of SOCIAL_POSTS) assert.ok(p.day && p.platform && p.post && p.imageIdea);
  assert.equal(SUPPLIER_REPLIES.length, 3);
  for (const r of SUPPLIER_REPLIES) assert.ok(r.from && r.subject && r.received && r.reply.includes("Priya"));
});
