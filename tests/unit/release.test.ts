import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { forgetReleaseGap, liveRelease, releaseGap, releaseLinks } from "../../src/lib/platform/release";

const env = { BABA_VERSION: "520830cc4d37", BABA_BRANCH: "claude/phase-1-foundation", BABA_REPO: "acme/baba", BABA_BUILT_AT: "2026-12-08T04:00:00Z" };

/** A fake GitHub compare endpoint that records what it was asked. */
function fakeGitHub(status: number, body: unknown) {
  const calls: { url: string; headers: Headers }[] = [];
  const fetchImpl = (async (input: string | URL | Request, init: RequestInit = {}) => {
    calls.push({ url: String(input), headers: new Headers(init.headers) });
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return { fetch: fetchImpl, calls };
}

const commit = (sha: string, message: string, date: string) => ({ sha, html_url: `https://github.com/acme/baba/commit/${sha}`, commit: { message, author: { name: "Haider", date } } });

beforeEach(() => forgetReleaseGap());

test("release: reads the running version from the build, ignoring odd values", () => {
  assert.deepEqual(liveRelease(env), { version: "520830cc4d37", branch: "claude/phase-1-foundation", repo: "acme/baba", builtAt: "2026-12-08T04:00:00.000Z" });
  assert.deepEqual(liveRelease({ BABA_VERSION: "dev" }), { version: null, branch: null, repo: null, builtAt: null });
  assert.equal(liveRelease({ ...env, BABA_REPO: "not a repo" }).repo, null);
  assert.equal(liveRelease({ ...env, BABA_BRANCH: "../../etc" }).branch, null);
  assert.equal(releaseLinks(liveRelease(env))?.deploy, "https://github.com/acme/baba/actions/workflows/deploy.yml");
  assert.equal(releaseLinks(liveRelease(env))?.branch, "https://github.com/acme/baba/tree/claude/phase-1-foundation");
});

test("release: lists the branch's updates that aren't live, newest first", async () => {
  const gh = fakeGitHub(200, {
    ahead_by: 3,
    behind_by: 0,
    html_url: "https://github.com/acme/baba/compare/520830cc4d37...claude/phase-1-foundation",
    commits: [commit("aaa111aaa111aaa1", "Retry chat saves\n\nLonger text", "2026-12-08T05:00:00Z"), commit("bbb222bbb222bbb2", "Never ask twice", "2026-12-08T06:00:00Z"), commit("ccc333ccc333ccc3", "Keep the model", "2026-12-08T07:00:00Z")],
  });
  const gap = await releaseGap({ env: { ...env, BABA_GITHUB_TOKEN: "ghp_test" }, fetch: gh.fetch });
  assert.ok(gap.ok);
  assert.equal(gap.behind, 3);
  assert.equal(gap.extra, 0);
  assert.deepEqual(
    gap.commits.map((c) => c.message),
    ["Keep the model", "Never ask twice", "Retry chat saves"],
  );
  assert.equal(gap.commits[0].sha, "ccc333ccc333");
  assert.equal(gh.calls[0].url, "https://api.github.com/repos/acme/baba/compare/520830cc4d37...claude/phase-1-foundation?per_page=100");
  assert.equal(gh.calls[0].headers.get("authorization"), "Bearer ghp_test");
});

test("release: up to date, and the answer is remembered for a couple of minutes", async () => {
  const gh = fakeGitHub(200, { ahead_by: 0, behind_by: 0, commits: [] });
  let t = 1_000_000;
  const first = await releaseGap({ env, fetch: gh.fetch, now: () => t });
  assert.ok(first.ok && first.behind === 0);
  assert.equal(gh.calls[0].headers.get("authorization"), null, "no token: asked without one");
  t += 60_000;
  await releaseGap({ env, fetch: gh.fetch, now: () => t });
  assert.equal(gh.calls.length, 1);
  t += 2 * 60_000;
  await releaseGap({ env, fetch: gh.fetch, now: () => t });
  assert.equal(gh.calls.length, 2);
});

test("release: explains what's wrong instead of failing", async () => {
  const unknown = await releaseGap({ env: { BABA_VERSION: "unknown" } });
  assert.ok(!unknown.ok && /wasn't built by the deploy workflow/.test(unknown.reason));
  const old = await releaseGap({ env: { BABA_VERSION: "520830cc4d37" } });
  assert.ok(!old.ok && /next deploy adds them/.test(old.reason));
  const privateRepo = await releaseGap({ env, fetch: fakeGitHub(404, { message: "Not Found" }).fetch });
  assert.ok(!privateRepo.ok && /BABA_GITHUB_TOKEN/.test(privateRepo.reason));
  forgetReleaseGap();
  const offline = await releaseGap({
    env,
    fetch: (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch,
  });
  assert.ok(!offline.ok && /Couldn't reach GitHub/.test(offline.reason));
});
