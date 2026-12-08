import assert from "node:assert/strict";
import { test } from "node:test";
import { canDownload, fileUnavailableReason } from "../../src/lib/baba/files";

const now = Date.parse("2026-12-08T12:00:00Z");

test("only files Baba made can be downloaded; uploads and expired files say why", () => {
  assert.equal(fileUnavailableReason({ downloadable: true, expires_at: "2027-01-07T12:00:00Z" }, now), null);
  assert.equal(fileUnavailableReason({}, now), null, "older file lists don't say: let the download try");
  assert.match(fileUnavailableReason({ downloadable: false }, now) ?? "", /uploaded to Baba/);
  assert.match(fileUnavailableReason({ downloadable: true, expires_at: "2026-12-01T00:00:00Z" }, now) ?? "", /expired/);
  assert.match(fileUnavailableReason(undefined, now) ?? "", /no longer part/);
  assert.equal(canDownload({ downloadable: false }, now), false);
});

test("a screenshot you attached isn't offered back as a file Baba made, even when Baba names it", async () => {
  const { filesToOffer } = await import("../../src/lib/baba/stream-turn");
  const t = Date.now();
  const recent = new Date(t).toISOString();
  const files = [
    { filename: "Screenshot 2026-12-08 061335.png", created_at: recent, downloadable: false },
    { filename: "wmet-site.zip", created_at: recent, downloadable: true },
  ];
  const reply = "I looked at Screenshot 2026-12-08 061335.png and fixed it. The site is in wmet-site.zip.";
  assert.deepEqual(filesToOffer(files, t, reply).map((f) => f.filename), ["wmet-site.zip"]);
});
