/**
 * GitHub tools: names, which need approval, labels and the approval card's wording (pure, so the
 * unit tests can load it; the tools themselves run in github.ts).
 */

type Input = Record<string, unknown>;
const str = (input: Input, key: string) => (typeof input[key] === "string" ? (input[key] as string).trim() : "");
const num = (input: Input, key: string) => (typeof input[key] === "number" ? (input[key] as number) : typeof input[key] === "string" && /^\d+$/.test((input[key] as string).trim()) ? Number(input[key]) : NaN);

/** Classic tokens list their scopes: without "repo" (or "public_repo") Baba couldn't change code. */
export function missingScopes(scopes: string[] | null) {
  if (scopes === null) return null;
  return scopes.includes("repo") || scopes.includes("public_repo") ? null : "The token needs the \"repo\" scope (classic token) so Baba can make repositories and change code. Make a new one with it, or use a fine-grained token.";
}

/** "(previous commit <sha> on branch <b>)": the undo list reads this to put the files back. */
export const previousCommitNote = (sha: string, branchName: string) => `(previous commit ${sha} on branch ${branchName})`;

/** Tools answered here (github_connect is a card, shown by custom-tools.ts). */
export const GITHUB_TOOL_NAMES = new Set([
  "github_status",
  "github_repos",
  "github_files",
  "github_activity",
  "github_create_repo",
  "github_push",
  "github_restore_commit",
  "github_branch",
  "github_issue",
  "github_pull_request",
  "github_release",
  "vercel_from_github",
]);
export const GITHUB_NEEDS_APPROVAL = new Set(["github_create_repo", "github_push", "github_restore_commit", "github_branch", "github_issue", "github_pull_request", "github_release", "vercel_from_github"]);
export const GITHUB_CARD_TOOLS = new Set(["github_connect"]);
/** These take minutes: answered after the approval click, in the background. */
export const GITHUB_LONG_RUNNING = new Set(["github_push", "vercel_from_github"]);
/** Their results are outside content (repositories' files, issues and comments written by others). */
export const GITHUB_READ_TOOLS = new Set(["github_status", "github_repos", "github_files", "github_activity"]);

export const GITHUB_LABELS: Record<string, string> = {
  github_connect: "Asking you to connect GitHub",
  github_status: "Checking your GitHub connection",
  github_repos: "Listing your GitHub repositories",
  github_files: "Reading files on GitHub",
  github_activity: "Reading GitHub activity",
  github_create_repo: "Making a GitHub repository",
  github_push: "Putting code on GitHub",
  github_restore_commit: "Putting GitHub files back as they were",
  github_branch: "Making a GitHub branch",
  github_issue: "Working on a GitHub issue",
  github_pull_request: "Working on a GitHub pull request",
  github_release: "Making a GitHub release",
  vercel_from_github: "Putting a GitHub repository live on Vercel",
};

function pushSource(input: Input) {
  if (str(input, "site_id")) return `the Baba website ${str(input, "site_id")}${Number.isInteger(num(input, "site_version")) ? ` (version ${num(input, "site_version")})` : ""}`;
  if (str(input, "zip_file_name")) return `the files in ${str(input, "zip_file_name")}`;
  const files = Array.isArray(input.files) ? input.files : [];
  const names = files.map((f) => (f && typeof f === "object" && typeof (f as Input).path === "string" ? ((f as Input).path as string) : "")).filter(Boolean);
  return `${names.length} file${names.length === 1 ? "" : "s"}${names.length ? ` (${names.slice(0, 5).join(", ")}${names.length > 5 ? "…" : ""})` : ""}`;
}

export function githubApprovalSummary(name: string, input: Input) {
  const repo = str(input, "repo");
  switch (name) {
    case "github_create_repo":
      return `Make a ${input.private === false ? "PUBLIC" : "private"} GitHub repository "${str(input, "name")}"${str(input, "org") ? ` in ${str(input, "org")}` : ""}`;
    case "github_push": {
      const mode = str(input, "mode") || (Array.isArray(input.files) && !str(input, "site_id") && !str(input, "zip_file_name") ? "merge" : "replace");
      const removes = Array.isArray(input.remove) && input.remove.length ? `, delete ${input.remove.length} file${input.remove.length === 1 ? "" : "s"}` : "";
      return `Put ${pushSource(input)} on GitHub ${repo}, branch ${str(input, "branch") || "(default)"}, as one commit: "${str(input, "message").slice(0, 120)}"${mode === "replace" ? ". Files not in it are removed from the branch" : ""}${removes}. Can be undone.`;
    }
    case "github_restore_commit":
      return `Put the files on ${repo} branch ${str(input, "branch")} back as they were at commit ${str(input, "commit_sha").slice(0, 7)} (a new commit; history is kept)`;
    case "github_branch":
      return `Make the branch "${str(input, "name")}" on ${repo}${str(input, "from") ? ` from ${str(input, "from")}` : ""}`;
    case "github_issue": {
      const action = str(input, "action") || "create";
      if (action === "create") return `Open an issue on ${repo}: "${str(input, "title").slice(0, 120)}"`;
      if (action === "comment") return `Comment on ${repo} issue #${str(input, "number") || String(input.number ?? "")}: "${str(input, "body").slice(0, 160)}"`;
      return `${action === "close" ? "Close" : "Reopen"} ${repo} issue #${String(input.number ?? "")}`;
    }
    case "github_pull_request": {
      const action = str(input, "action") || "create";
      if (action === "create") return `Open a pull request on ${repo}: ${str(input, "head")} → ${str(input, "base") || "(default branch)"}, "${str(input, "title").slice(0, 120)}"`;
      if (action === "merge") return `MERGE pull request #${String(input.number ?? "")} on ${repo} (${str(input, "merge_method") || "merge"})`;
      if (action === "comment") return `Comment on ${repo} pull request #${String(input.number ?? "")}: "${str(input, "body").slice(0, 160)}"`;
      return `${action === "close" ? "Close" : "Reopen"} ${repo} pull request #${String(input.number ?? "")}`;
    }
    case "github_release":
      return `Make ${input.draft === false ? "and PUBLISH " : "a draft of "}release ${str(input, "tag")} on ${repo}`;
    case "vercel_from_github":
      return `Put ${repo}${str(input, "branch") ? ` (branch ${str(input, "branch")})` : ""} on Vercel as the project "${str(input, "project_name") || repo.split("/").pop()}" (${input.production === false ? "test address" : "live"}), connected so later pushes deploy by themselves`;
    default:
      return name;
  }
}
