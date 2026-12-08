import "server-only";

/**
 * Which version of Baba is running, and what's on its branch that isn't live yet.
 *
 * The deploy workflow (.github/workflows/deploy.yml) builds the image with:
 *   BABA_VERSION  the commit (12 characters)
 *   BABA_BRANCH   the branch it was built from
 *   BABA_REPO     owner/repo on GitHub
 *   BABA_BUILT_AT when it was built (ISO time)
 * Admin → System health asks GitHub how many commits the branch has that this version doesn't.
 * A private repository needs BABA_GITHUB_TOKEN on the server: a fine-grained token with read-only
 * "Contents" access to this one repository.
 */

export type LiveRelease = {
  /** The running commit, or null for a build not made by the deploy workflow (e.g. npm run dev). */
  version: string | null;
  branch: string | null;
  repo: string | null;
  builtAt: string | null;
};

export type ReleaseCommit = { sha: string; message: string; author: string; date: string | null; url: string };

export type ReleaseGap =
  | {
      ok: true;
      /** Commits on the branch that aren't live (newest first in `commits`, at most 15 listed). */
      behind: number;
      /** Commits live that aren't on the branch (live was built from somewhere else). */
      extra: number;
      commits: ReleaseCommit[];
      compareUrl: string;
      checkedAt: string;
    }
  | { ok: false; reason: string };

type Env = Record<string, string | undefined>;

const SHA = /^[0-9a-f]{7,40}$/i;
const REPO = /^[\w.-]+\/[\w.-]+$/;
const BRANCH = /^[\w./-]{1,200}$/;

export function liveRelease(env: Env = process.env): LiveRelease {
  const version = env.BABA_VERSION && SHA.test(env.BABA_VERSION) ? env.BABA_VERSION.toLowerCase() : null;
  const branch = env.BABA_BRANCH && BRANCH.test(env.BABA_BRANCH) && !env.BABA_BRANCH.includes("..") ? env.BABA_BRANCH : null;
  const repo = env.BABA_REPO && REPO.test(env.BABA_REPO) ? env.BABA_REPO : null;
  const builtAt = env.BABA_BUILT_AT && Number.isFinite(Date.parse(env.BABA_BUILT_AT)) ? new Date(env.BABA_BUILT_AT).toISOString() : null;
  return { version, branch, repo, builtAt };
}

/** Links to the running commit and to the workflow that deploys. */
export function releaseLinks(release: LiveRelease) {
  if (!release.repo) return null;
  const base = `https://github.com/${release.repo}`;
  return {
    commit: release.version ? `${base}/commit/${release.version}` : null,
    branch: release.branch ? `${base}/tree/${release.branch.split("/").map(encodeURIComponent).join("/")}` : null,
    deploy: `${base}/actions/workflows/deploy.yml`,
  };
}

type CompareResponse = {
  ahead_by?: number;
  behind_by?: number;
  html_url?: string;
  commits?: { sha: string; html_url?: string; commit?: { message?: string; author?: { name?: string; date?: string } } }[];
};

let cached: { key: string; at: number; gap: ReleaseGap } | null = null;
const CACHE_MS = 2 * 60_000;

/** Asks GitHub what's on the branch that isn't live. Never throws. */
export async function releaseGap(options: { env?: Env; fetch?: typeof fetch; now?: () => number } = {}): Promise<ReleaseGap> {
  const env = options.env ?? process.env;
  const now = options.now ?? Date.now;
  const release = liveRelease(env);
  if (!release.version) return { ok: false, reason: "This server wasn't built by the deploy workflow (local or hand-made build), so its version is unknown." };
  if (!release.repo || !release.branch) {
    return { ok: false, reason: "This version was built before the deploy workflow recorded its branch and repository. The next deploy adds them." };
  }
  const key = `${release.repo}:${release.version}:${release.branch}`;
  if (cached && cached.key === key && now() - cached.at < CACHE_MS) return cached.gap;

  const token = env.BABA_GITHUB_TOKEN?.trim();
  const url = `https://api.github.com/repos/${release.repo}/compare/${release.version}...${release.branch.split("/").map(encodeURIComponent).join("/")}?per_page=100`;
  let gap: ReleaseGap;
  try {
    const response = await (options.fetch ?? fetch)(url, {
      headers: {
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "baba-release-check",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      signal: AbortSignal.timeout(8_000),
      cache: "no-store",
    });
    if (response.status === 404) {
      gap = {
        ok: false,
        reason: token
          ? `GitHub couldn't find ${release.repo}, the branch ${release.branch} or this version on it. Check that the token can read the repository.`
          : `GitHub couldn't find ${release.repo}. If the repository is private, set BABA_GITHUB_TOKEN on the server (a read-only token for this repository).`,
      };
    } else if (response.status === 401 || response.status === 403) {
      gap = { ok: false, reason: `GitHub refused the check (${response.status}). ${token ? "The BABA_GITHUB_TOKEN may have expired or lack read access." : "Set BABA_GITHUB_TOKEN to avoid GitHub's limits for anonymous checks."}` };
    } else if (!response.ok) {
      gap = { ok: false, reason: `GitHub answered ${response.status}. Try again later.` };
    } else {
      const data = (await response.json()) as CompareResponse;
      const commits = (data.commits ?? [])
        .slice(-15)
        .reverse()
        .map((c) => ({
          sha: c.sha.slice(0, 12),
          message: (c.commit?.message ?? "").split("\n")[0].slice(0, 200),
          author: c.commit?.author?.name ?? "",
          date: c.commit?.author?.date ?? null,
          url: c.html_url ?? `https://github.com/${release.repo}/commit/${c.sha}`,
        }));
      gap = {
        ok: true,
        behind: Math.max(0, Number(data.ahead_by ?? 0)),
        extra: Math.max(0, Number(data.behind_by ?? 0)),
        commits,
        compareUrl: data.html_url ?? `https://github.com/${release.repo}/compare/${release.version}...${release.branch}`,
        checkedAt: new Date(now()).toISOString(),
      };
    }
  } catch (error) {
    return { ok: false, reason: `Couldn't reach GitHub (${error instanceof Error ? error.message : "network error"}).` };
  }
  // Answers about the version are kept briefly; network failures aren't
  cached = { key, at: now(), gap };
  return gap;
}

/** For tests: forget the cached answer. */
export function forgetReleaseGap() {
  cached = null;
}
