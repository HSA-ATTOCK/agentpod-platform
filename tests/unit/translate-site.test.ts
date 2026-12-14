import assert from "node:assert/strict";
import { test } from "node:test";
import { addLanguage, LANGUAGES, languagesIn, parseTranslations, removeLanguage, segmentsOf, siteLanguage } from "../../src/lib/sites/translate-core";

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array) => new TextDecoder().decode(b);
const file = (path: string, text: string) => ({ path, bytes: enc(text), type: path.endsWith(".html") ? "text/html" : "text/css" });
const PAGE = `<!doctype html><html lang="en"><head><title>Fish &amp; chips</title><meta name="description" content="Best chips in town"><link rel="stylesheet" href="style.css"></head>
<body><nav><a href="index.html">Home</a> <a href="menu/index.html">Menu</a> <a href="https://example.com/x">Out</a> <a href="#top">Top</a> <a href="mailto:a@b.co">Mail</a></nav>
<h1>Welcome  </h1><p>Open <b>daily</b> &mdash; £4.50</p><img src="img/logo.png" srcset="img/logo.png 1x, img/logo@2x.png 2x" alt="Our logo"><input placeholder="Your email">
<script>var s = "do not translate";</script><style>p{}</style><code>npm i</code><p translate="no">BrandName</p><p class="notranslate">Other brand</p>
<form action="https://baba.example/api/forms/x"></form><img src="/abs.png"><img src="data:image/png;base64,AA"></body></html>`;

test("segmentsOf finds the words to translate and skips code, scripts and marked text", () => {
  const segs = segmentsOf(PAGE);
  assert.deepEqual(segs, ["Fish & chips", "Best chips in town", "Home", "Menu", "Out", "Top", "Mail", "Welcome", "Open", "daily", "Our logo", "Your email"]);
});

test("parseTranslations accepts a JSON list of the right length only", () => {
  assert.deepEqual(parseTranslations('Here you go:\n["Bonjour", "Menu"]', 2), ["Bonjour", "Menu"]);
  assert.equal(parseTranslations('["Bonjour"]', 2), null);
  assert.equal(parseTranslations("not json", 1), null);
  assert.equal(parseTranslations('["a", 3]', 2), null);
});

const fake = async (list: string[]) => list.map((s) => `FR(${s})`);

test("addLanguage copies every page into the language folder, translated, with fixed asset links", async () => {
  const files = [file("index.html", PAGE), file("menu/index.html", `<html><body><h1>Menu</h1><a href="../index.html">Back</a><img src="../img/a.png"></body></html>`), file("style.css", "p{}")];
  const result = await addLanguage(files, "fr", fake);
  assert.deepEqual(result.files.map((f) => f.path).sort(), ["fr/index.html", "fr/menu/index.html", "index.html", "menu/index.html", "style.css"]);
  assert.equal(result.segments, 14);
  const fr = dec(result.files.find((f) => f.path === "fr/index.html")!.bytes);
  assert.match(fr, /<html lang="fr"/);
  assert.match(fr, /<title>FR\(Fish &amp; chips\)<\/title>/);
  assert.match(fr, /content="FR\(Best chips in town\)"/);
  assert.match(fr, /<h1>FR\(Welcome\)  <\/h1>/, "spaces around the text are kept");
  assert.match(fr, /alt="FR\(Our logo\)"/);
  assert.match(fr, /placeholder="FR\(Your email\)"/);
  assert.match(fr, /href="\.\.\/style\.css"/, "stylesheet one folder up");
  assert.match(fr, /src="\.\.\/img\/logo\.png"/);
  assert.match(fr, /srcset="\.\.\/img\/logo\.png 1x, \.\.\/img\/logo@2x\.png 2x"/);
  assert.match(fr, /href="index\.html"/, "links between pages stay inside the language folder");
  assert.match(fr, /href="menu\/index\.html"/);
  assert.match(fr, /href="https:\/\/example\.com\/x"/);
  assert.match(fr, /src="\/abs\.png"/);
  assert.match(fr, /src="data:image\/png;base64,AA"/);
  assert.match(fr, /do not translate/);
  assert.match(fr, />BrandName</);
  assert.match(fr, />Other brand</);
  assert.match(fr, />npm i</);
  assert.match(fr, /£4\.50/);
  const frMenu = dec(result.files.find((f) => f.path === "fr/menu/index.html")!.bytes);
  assert.match(frMenu, /src="\.\.\/\.\.\/img\/a\.png"/);
  assert.match(frMenu, /href="\.\.\/index\.html"/);
});

test("every page gets a language switcher pointing at the same page in each language", async () => {
  const files = [file("index.html", PAGE), file("menu/index.html", "<html><body><h1>Menu</h1></body></html>")];
  const result = await addLanguage(files, "fr", fake);
  const switcher = (path: string) => {
    const html = dec(result.files.find((f) => f.path === path)!.bytes);
    const nav = /<nav[^>]*data-baba-languages[^>]*>([\s\S]*?)<\/nav>/.exec(html);
    assert.ok(nav, `${path} has a switcher`);
    return [...nav[1].matchAll(/href="([^"]+)"[^>]*>([^<]+)</g)].map((m) => `${m[2]}=${m[1]}`);
  };
  assert.deepEqual(switcher("index.html"), ["English=index.html", "Français=fr/index.html"]);
  assert.deepEqual(switcher("menu/index.html"), ["English=index.html", "Français=../fr/menu/index.html"]);
  assert.deepEqual(switcher("fr/index.html"), ["English=../index.html", "Français=index.html"]);
  assert.deepEqual(switcher("fr/menu/index.html"), ["English=../../menu/index.html", "Français=index.html"]);
});

test("a second language keeps the first, the switcher isn't doubled, and the source pages aren't re-translated", async () => {
  const once = await addLanguage([file("index.html", PAGE)], "fr", fake);
  const seen: string[][] = [];
  const twice = await addLanguage(once.files, "ar", async (list) => {
    seen.push(list);
    return list.map((s) => `AR(${s})`);
  });
  assert.deepEqual(twice.files.map((f) => f.path).sort(), ["ar/index.html", "fr/index.html", "index.html"]);
  assert.ok(seen.flat().every((s) => !s.startsWith("FR(")), "French pages aren't sent for Arabic");
  assert.ok(seen.flat().every((s) => !["English", "Français"].includes(s)), "the switcher isn't translated");
  const home = dec(twice.files.find((f) => f.path === "index.html")!.bytes);
  assert.equal(home.match(/data-baba-languages/g)!.length, 1);
  assert.match(home, /العربية/);
  const ar = dec(twice.files.find((f) => f.path === "ar/index.html")!.bytes);
  assert.match(ar, /<html lang="ar" dir="rtl"/);
  assert.deepEqual(languagesIn(twice.files.map((f) => f.path)), ["ar", "fr"]);
  // Doing French again replaces it
  const again = await addLanguage(twice.files, "fr", async (list) => list.map((s) => `NEW(${s})`));
  assert.match(dec(again.files.find((f) => f.path === "fr/index.html")!.bytes), /NEW\(Welcome\)/);
});

test("removeLanguage takes the folder away and updates the switchers", async () => {
  const two = await addLanguage((await addLanguage([file("index.html", PAGE)], "fr", fake)).files, "de", fake);
  const one = removeLanguage(two.files, "fr");
  assert.deepEqual(one.map((f) => f.path).sort(), ["de/index.html", "index.html"]);
  assert.doesNotMatch(dec(one.find((f) => f.path === "index.html")!.bytes), /Français/);
  const none = removeLanguage(one, "de");
  assert.doesNotMatch(dec(none.find((f) => f.path === "index.html")!.bytes), /data-baba-languages/, "no switcher with one language");
});

test("the site's own language comes from the home page, English otherwise", () => {
  assert.equal(siteLanguage([file("index.html", '<html lang="de-DE"><body>x</body></html>')]), "de");
  assert.equal(siteLanguage([file("index.html", "<html><body>x</body></html>")]), "en");
});

test("languages are known and unknown ones are refused", async () => {
  assert.ok(LANGUAGES.fr && LANGUAGES.ar.rtl && LANGUAGES.ur.rtl && !LANGUAGES.fr.rtl);
  await assert.rejects(addLanguage([file("index.html", PAGE)], "xx", fake), /language/i);
  await assert.rejects(addLanguage([file("index.html", PAGE)], "en", fake), /already in/i);
  await assert.rejects(addLanguage([file("style.css", "p{}")], "fr", fake), /no pages/i);
});
