import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { EXAMPLES } from "../../src/lib/examples/examples";
import { BUILT_IN_DEMO, EXAMPLE_VIDEOS, videoLength, type DemoVideoFile } from "../../src/lib/marketing/demo-videos";

const PUBLIC = join(process.cwd(), "public");
const all: [string, DemoVideoFile][] = [["home page", BUILT_IN_DEMO], ...Object.entries(EXAMPLE_VIDEOS)];

/** The length in seconds written in an MP4's header (its "mvhd" box). */
function mp4Seconds(bytes: Buffer) {
  const at = bytes.indexOf("mvhd");
  assert.ok(at > 0, "no mvhd box");
  const version = bytes[at + 4];
  const p = at + 8; // after the version and flags
  if (version === 1) return Number(bytes.readBigUInt64BE(p + 20)) / bytes.readUInt32BE(p + 16);
  return bytes.readUInt32BE(p + 12) / bytes.readUInt32BE(p + 8);
}

test("every example project has its own video", () => {
  assert.deepEqual(Object.keys(EXAMPLE_VIDEOS).sort(), EXAMPLES.map((e) => e.slug).sort());
});

for (const [name, video] of all) {
  test(`${name} video: the files are there and small enough for a web page`, () => {
    const file = join(PUBLIC, video.src);
    assert.ok(video.src.startsWith("/videos/") && video.src.endsWith(".mp4"), video.src);
    assert.ok(existsSync(file), `missing ${file}`);
    assert.ok(existsSync(join(PUBLIC, video.poster)), `missing ${video.poster}`);
    const size = statSync(file).size;
    assert.ok(size > 100_000 && size < 8_000_000, `${video.src} is ${size} bytes`);
    assert.ok(statSync(join(PUBLIC, video.poster)).size < 300_000, `${video.poster} is too big`);
    assert.ok(video.description.length > 40);
  });

  test(`${name} video: starts playing before it has all downloaded, and its length label is right`, () => {
    const bytes = readFileSync(join(PUBLIC, video.src));
    assert.equal(bytes.toString("latin1", 4, 8), "ftyp");
    // The index ("moov") must come before the picture data ("mdat"), or browsers wait for the whole file
    const moov = bytes.indexOf("moov");
    const mdat = bytes.indexOf("mdat");
    assert.ok(moov > 0 && moov < mdat, "moov after mdat: encode with -movflags +faststart");
    assert.ok(Math.abs(mp4Seconds(bytes) - video.seconds) <= 1, `${video.src} is ${mp4Seconds(bytes).toFixed(1)} s, the label says ${video.seconds} s`);
  });
}

test("videoLength reads well", () => {
  assert.equal(videoLength(79), "1 min 19 s");
  assert.equal(videoLength(60), "1 min");
  assert.equal(videoLength(35), "35 s");
});
