import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { readBodyForm, readBodyText } from "../../src/lib/rate-limit";
import { readFormEntries } from "../../src/lib/sites/forms";

// Reading a request's body with a hard byte cap (src/lib/rate-limit.ts). A sender can leave out
// Content-Length (Transfer-Encoding: chunked) and stream as much as it likes: the cap must hold
// while reading, not only when the client says how big the body is.

const encode = (text: string) => new TextEncoder().encode(text);
function* pieces(bytes: Uint8Array, size: number) {
  for (let i = 0; i < bytes.length; i += size) yield bytes.subarray(i, i + size);
}
function* repeated(size: number, times: number) {
  const chunk = new Uint8Array(size).fill(0x61);
  for (let i = 0; i < times; i++) yield chunk;
}

/** A request whose body arrives in pieces with no Content-Length, counting how much was taken from the sender. */
function chunked(chunks: Iterable<Uint8Array>, headers: Record<string, string> = {}, url = "https://app.test/api/x") {
  const it = chunks[Symbol.iterator]();
  const seen = { bytes: 0, cancelled: false };
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        const next = it.next();
        if (next.done) return controller.close();
        seen.bytes += next.value.byteLength;
        controller.enqueue(next.value);
      },
      cancel() {
        seen.cancelled = true;
      },
    },
    // Nothing is taken from the sender until someone reads
    { highWaterMark: 0 },
  );
  const request = new Request(url, { method: "POST", headers, body, duplex: "half" } as RequestInit);
  assert.equal(request.headers.get("content-length"), null);
  return { request, seen };
}

test("a chunked body over the cap is refused without reading the rest", async () => {
  const { request, seen } = chunked(repeated(1024, 1024)); // 1 MB on offer
  assert.equal(await readBodyText(request, 10_000), null);
  assert.ok(seen.bytes <= 10_000 + 1024, `took ${seen.bytes} bytes from the sender`);
  assert.ok(seen.cancelled, "the rest of the upload is refused");
});

test("a chunked form over the cap is refused the same way", async () => {
  const { request, seen } = chunked(repeated(1024, 1024), { "content-type": "application/x-www-form-urlencoded" });
  assert.equal(await readBodyForm(request, 10_000), null);
  assert.ok(seen.bytes <= 10_000 + 1024, `took ${seen.bytes} bytes from the sender`);
  assert.ok(seen.cancelled);
});

test("a Content-Length over the cap is refused before anything is read", async () => {
  const { request, seen } = chunked(repeated(1024, 4));
  request.headers.set("content-length", "50000");
  assert.equal(await readBodyText(request, 10_000), null);
  assert.equal(seen.bytes, 0);
});

test("exactly the cap is fine; one byte more isn't", async () => {
  assert.equal(await readBodyText(chunked(pieces(encode("x".repeat(100)), 7)).request, 100), "x".repeat(100));
  assert.equal(await readBodyText(chunked(pieces(encode("x".repeat(101)), 7)).request, 100), null);
});

test("the cap counts bytes, not characters", async () => {
  // 40 characters, 80 bytes in UTF-8
  assert.equal(await readBodyText(chunked([encode("é".repeat(40))]).request, 79), null);
  assert.equal(await readBodyText(chunked([encode("é".repeat(40))]).request, 80), "é".repeat(40));
});

test("JSON under the cap, sent in pieces that split characters in two", async () => {
  const value = { name: "Zoë Kowalska", city: "Kraków", note: "Thanks 👍", n: 3 };
  const { request } = chunked(pieces(encode(JSON.stringify(value)), 3), { "content-type": "application/json" });
  const text = await readBodyText(request, 1_000);
  assert.ok(text !== null);
  assert.deepEqual(JSON.parse(text), value);
});

test("a urlencoded form under the cap, sent in pieces", async () => {
  const fields = { name: "Dee Fox", email: "dee@example.com", note: "a & b = c; Zoë" };
  const { request } = chunked(pieces(encode(new URLSearchParams(fields).toString()), 5), { "content-type": "application/x-www-form-urlencoded;charset=UTF-8" });
  const form = await readBodyForm(request, 1_000);
  assert.ok(form);
  assert.deepEqual(Object.fromEntries(form.entries()), fields);
});

test("a multipart form under the cap, sent in pieces: fields and files, boundary kept", async () => {
  const original = new FormData();
  original.set("name", "Dee");
  original.set("message", "Hello\r\nthere, Zoë");
  original.set("file", new File(["file text"], "notes.txt", { type: "text/plain" }));
  const source = new Request("https://app.test/", { method: "POST", body: original });
  const type = source.headers.get("content-type")!;
  assert.match(type, /^multipart\/form-data; boundary=/);
  const bytes = new Uint8Array(await source.arrayBuffer());

  const { request } = chunked(pieces(bytes, 16), { "content-type": type });
  const form = await readBodyForm(request, 10_000);
  assert.ok(form);
  assert.equal(form.get("name"), "Dee");
  assert.equal(form.get("message"), "Hello\r\nthere, Zoë");
  const file = form.get("file");
  assert.ok(file instanceof File);
  assert.equal(file.name, "notes.txt");
  assert.equal(await file.text(), "file text");

  // The same form with a cap just under its size
  assert.equal(await readBodyForm(chunked(pieces(bytes, 16), { "content-type": type }).request, bytes.length - 1), null);
});

test("a body that isn't a form is an error, as request.formData() makes it", async () => {
  await assert.rejects(readBodyForm(chunked([encode("hello")], { "content-type": "text/plain" }).request, 1_000));
  await assert.rejects(readBodyForm(chunked([encode("hello")]).request, 1_000));
});

test("text is decoded exactly as request.text() does (WhatsApp checks its signature on it)", async () => {
  // A byte-order mark, accents, an emoji, a stray byte and a cut-off character
  const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...encode('{"a":"é","b":"👍"}'), 0xff, 0x20, 0xc3]);
  const expected = await new Request("https://app.test/", { method: "POST", body: bytes }).text();
  assert.equal(await readBodyText(chunked(pieces(bytes, 1)).request, 1_000), expected);
});

test("no body reads as empty", async () => {
  assert.equal(await readBodyText(new Request("https://app.test/", { method: "POST" }), 100), "");
  const form = await readBodyForm(new Request("https://app.test/", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" } }), 100);
  assert.ok(form);
  assert.deepEqual([...form.keys()], []);
});

test("a body that breaks off part-way is an error, as with request.text()", async () => {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encode("partial"));
      controller.error(new Error("connection reset"));
    },
  });
  await assert.rejects(readBodyText(new Request("https://app.test/", { method: "POST", body, duplex: "half" } as RequestInit), 1_000), /connection reset/);
});

// ---- Website forms (/api/forms/<slug> reads its body with readFormEntries) ----

const multipart = async (fields: Record<string, string>, file?: File) => {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  if (file) form.set("upload", file);
  const source = new Request("https://app.test/", { method: "POST", body: form });
  return { type: source.headers.get("content-type")!, bytes: new Uint8Array(await source.arrayBuffer()) };
};
const strings = (entries: [string, unknown][]) => Object.fromEntries(entries.filter(([, v]) => typeof v === "string"));

test("website forms: JSON, urlencoded and multipart under the cap give their fields", async () => {
  const fields = { name: "Zoë Fox", email: "zoe@example.com", message: "Hello & thanks", _form: "contact" };

  const json = await readFormEntries(chunked(pieces(encode(JSON.stringify(fields)), 3), { "content-type": "application/json" }).request, 64_000);
  assert.ok(Array.isArray(json));
  assert.deepEqual(strings(json), fields);

  const urlencoded = await readFormEntries(chunked(pieces(encode(new URLSearchParams(fields).toString()), 3), { "content-type": "application/x-www-form-urlencoded" }).request, 64_000);
  assert.ok(Array.isArray(urlencoded));
  assert.deepEqual(strings(urlencoded), fields);

  const { type, bytes } = await multipart(fields, new File(["%PDF"], "cv.pdf", { type: "application/pdf" }));
  const parts = await readFormEntries(chunked(pieces(bytes, 16), { "content-type": type }).request, 64_000);
  assert.ok(Array.isArray(parts));
  assert.deepEqual(strings(parts), fields);
  assert.ok(parts.some(([key, value]) => key === "upload" && value instanceof File), "files come through (cleanFormFields drops them later)");
});

test("website forms: over the cap is 'too large' for JSON and forms alike, without reading the rest", async () => {
  for (const type of ["application/json", "application/x-www-form-urlencoded", "multipart/form-data; boundary=x"]) {
    const { request, seen } = chunked(repeated(1024, 1024), { "content-type": type });
    assert.equal(await readFormEntries(request, 64_000), "too large", type);
    assert.ok(seen.bytes <= 64_000 + 1024, `${type}: took ${seen.bytes} bytes`);
    assert.ok(seen.cancelled, type);
  }
  const big = chunked([encode("{}")], { "content-type": "application/json" }).request;
  big.headers.set("content-length", "64001");
  assert.equal(await readFormEntries(big, 64_000), "too large");
});

test("website forms: a body that can't be read is null", async () => {
  assert.equal(await readFormEntries(chunked([encode("{not json")], { "content-type": "application/json" }).request, 64_000), null);
  assert.equal(await readFormEntries(chunked([encode("null")], { "content-type": "application/json" }).request, 64_000), null);
  assert.equal(await readFormEntries(chunked([encode("hello")], { "content-type": "text/plain" }).request, 64_000), null);
});

// ---- The public endpoints that read a body ----
// (/api/hooks, /api/insights and /api/forms load next/navigation, which only runs inside Next.js: the
// source check at the end covers them. The booking pages run against the stand-in database in
// bookings-server.test.ts.)

test("POST /api/whatsapp/webhook/<hook>: a chunked body over 500 KB gets 413 without reading the rest", async () => {
  const { POST } = await import("../../src/app/api/whatsapp/webhook/[hook]/route");
  const { request, seen } = chunked(repeated(1024, 2048));
  const response = await POST(request, { params: Promise.resolve({ hook: "h".repeat(32) }) });
  assert.equal(response.status, 413);
  assert.equal(await response.text(), "Body too large.");
  assert.ok(seen.bytes <= 512_000 + 1024, `took ${seen.bytes} bytes`);
  assert.ok(seen.cancelled);
});

test("POST /api/errors: a chunked body over 32 KB is dropped (204) without reading the rest", async () => {
  const { POST } = await import("../../src/app/api/errors/route");
  const { request, seen } = chunked(repeated(1024, 1024), { "content-type": "application/json", "x-forwarded-for": "192.0.2.10" });
  const response = await POST(request);
  assert.equal(response.status, 204);
  assert.ok(seen.bytes <= 32_000 + 1024, `took ${seen.bytes} bytes`);
  assert.ok(seen.cancelled);
});

test("every public endpoint that takes a body reads it through the capped reader", () => {
  const callers: [string, RegExp][] = [
    ["src/app/api/forms/[slug]/route.ts", /readFormEntries\(request, MAX_BODY\)/],
    ["src/lib/sites/forms.ts", /readBodyText\(request, max\)[\s\S]*readBodyForm\(request, max\)/],
    ["src/app/api/hooks/[token]/route.ts", /readBodyText\(request, MAX_BODY\)/],
    ["src/app/api/errors/route.ts", /readBodyText\(request, MAX_BODY\)/],
    ["src/app/api/insights/route.ts", /readBodyText\(request, MAX_BODY\)/],
    ["src/app/api/whatsapp/webhook/[hook]/route.ts", /readBodyText\(request, MAX_BODY\)/],
    ["src/lib/bookings/public-pages.ts", /readBodyForm\(request, max\)/],
  ];
  for (const [file, reads] of callers) {
    const source = readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
    assert.match(source, reads, file);
    assert.doesNotMatch(source, /request\.(text|json|formData|arrayBuffer|blob)\(\)|request\.body\b/, `${file} reads the body directly`);
  }
});
