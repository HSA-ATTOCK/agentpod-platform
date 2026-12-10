import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { EXAMPLES } from "../../src/lib/examples/examples";
import {
  AGENT_VIDEOS,
  agentAnchor,
  BUILT_IN_DEMO,
  EXAMPLE_VIDEOS,
  FEATURE_VIDEOS,
  videoLength,
  type DemoVideoFile,
} from "../../src/lib/marketing/demo-videos";

const PUBLIC = join(process.cwd(), "public");
// Agent videos that are example clips are checked once, as examples
const examples = new Set(Object.values(EXAMPLE_VIDEOS));
const all: [string, DemoVideoFile][] = [
  ["home page", BUILT_IN_DEMO],
  ...Object.entries(EXAMPLE_VIDEOS),
  ...Object.entries(AGENT_VIDEOS).filter(([, v]) => !examples.has(v)),
  ...FEATURE_VIDEOS.map((v): [string, DemoVideoFile] => [v.slug, v]),
];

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

test("the first nine specialists each have a video, and every video belongs to an available specialist", () => {
  // Read from the file's text: src/config/team.ts imports icons, which don't load in these tests
  const team = readFileSync(join(process.cwd(), "src/config/team.ts"), "utf8");
  const active = [...team.matchAll(/id: "([a-z_]+)",[\s\S]*?status: "(active|coming_soon)"/g)].filter((m) => m[2] === "active").map((m) => m[1]);
  assert.ok(active.length >= 9, `found ${active.length} specialists`);
  // Newer specialists (Sales & Outreach and later) have no video yet; their cards simply show none
  for (const id of Object.keys(AGENT_VIDEOS)) assert.ok(active.includes(id), `${id} has a video but isn't an available specialist`);
  for (const id of ["research_analyst", "writer", "data_analyst", "qa_reviewer", "website_builder", "mobile_app_builder", "designer", "marketing", "finance"]) assert.ok(AGENT_VIDEOS[id], `${id} lost its video`);
  assert.equal(agentAnchor("mobile_app_builder"), "agent-mobile-app-builder");
});

test("the how-to videos each have their own file and anchor", () => {
  const slugs = FEATURE_VIDEOS.map((v) => v.slug);
  assert.equal(new Set(slugs).size, slugs.length);
  assert.equal(new Set(FEATURE_VIDEOS.map((v) => v.src)).size, slugs.length);
  for (const v of FEATURE_VIDEOS) {
    assert.match(v.slug, /^[a-z-]+$/);
    assert.ok(!v.slug.startsWith("agent-") && !["start", "team", "how-to"].includes(v.slug), `${v.slug} clashes with another anchor`);
    assert.ok(v.title && v.summary.length > 10);
  }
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
