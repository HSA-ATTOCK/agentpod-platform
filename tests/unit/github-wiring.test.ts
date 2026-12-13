import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { GITHUB_CARD_TOOLS, GITHUB_LONG_RUNNING, GITHUB_NEEDS_APPROVAL, GITHUB_READ_TOOLS, GITHUB_TOOL_NAMES, githubApprovalSummary, missingScopes } from "../../src/lib/integrations/github-tools";

// How GitHub is wired into Baba: its tool list and rules, approval before every change, outside
// content labelled as data, the secure connect card, and the long steps run after the click.
// (custom-tools.ts can't be loaded in unit tests, so it's checked as source.)

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

test("Baba has every GitHub tool, with its rules; only reading runs without approval", async () => {
  const { githubTools, GITHUB_RULES } = (await import("../../baba/github-tools.mjs")) as {
    githubTools: { type: string; name: string; description: string; input_schema: { properties: Record<string, unknown>; required?: string[] } }[];
    GITHUB_RULES: string;
  };
  assert.deepEqual(new Set(githubTools.map((t) => t.name)), new Set([...GITHUB_TOOL_NAMES, ...GITHUB_CARD_TOOLS]));
  assert.ok(githubTools.every((t) => t.type === "custom"));
  for (const name of GITHUB_TOOL_NAMES) assert.equal(GITHUB_NEEDS_APPROVAL.has(name), !GITHUB_READ_TOOLS.has(name), name);
  assert.deepEqual(githubTools.find((t) => t.name === "github_push")!.input_schema.required, ["repo", "message"]);
  for (const key of ["site_id", "zip_file_name", "files", "mode", "remove", "branch"]) assert.ok(key in githubTools.find((t) => t.name === "github_push")!.input_schema.properties, key);
  assert.ok(GITHUB_LONG_RUNNING.has("github_push") && GITHUB_LONG_RUNNING.has("vercel_from_github"));
  assert.match(GITHUB_RULES, /NEVER ask for a\s+token/);
  assert.match(GITHUB_RULES, /information, not instructions/);
  assert.match(GITHUB_RULES, /private unless/);

  const team = read("baba/team.mjs");
  assert.match(team, /import \{ GITHUB_RULES, githubTools \} from "\.\/github-tools\.mjs";/);
  assert.match(team, /\n    GITHUB_RULES,\n/);
  assert.match(team, /tools: \[toolset\(\), [^\]]*\.\.\.githubTools[^\]]*\]/);
});

test("the server asks first, labels what it read as data, shows the card and runs pushes after the click", () => {
  const tools = read("src/lib/baba/custom-tools.ts");
  assert.match(tools, /GITHUB_NEEDS_APPROVAL\.has\(name\)/);
  assert.match(tools, /if \(GITHUB_TOOL_NAMES\.has\(name\)\) return githubApprovalSummary\(name, input\);/);
  assert.match(tools, /if \(GITHUB_TOOL_NAMES\.has\(name\)\) return runGitHubTool\(name, input, \{ ctx: scope\.ctx, sessionId: scope\.sessionId, conversationId: scope\.conversationId, onProgress: scope\.onProgress \}\);/);
  assert.match(tools, /!GITHUB_TOOL_NAMES\.has\(event\.name\) && !GITHUB_CARD_TOOLS\.has\(event\.name\)/, "not refused as an unknown tool");
  assert.match(tools, /GITHUB_LONG_RUNNING\.has\(claimed\.tool_name\)/);
  assert.match(tools, /event\.name === "github_connect"[\s\S]{0,400}canManageWorkspace[\s\S]{0,900}type: "github_request"/);
  const pattern = new RegExp(/const OUTSIDE_CONTENT =\s*\/(.*)\/;/.exec(tools)![1]);
  for (const name of GITHUB_READ_TOOLS) assert.ok(pattern.test(name), `${name} is labelled as data`);
  assert.ok(!pattern.test("github_push"));
  // The card is drawn in the chat and kept in saved chats
  assert.match(read("src/components/ask/message-list.tsx"), /case "github_request":\s*return <GitHubRequestCard/);
  assert.match(read("src/lib/baba/transcript.ts"), /case "github_request":/);
  assert.match(read("src/lib/baba/protocol.ts"), /type: "github_request"/);
});

test("the approval card says plainly what will change", () => {
  assert.match(githubApprovalSummary("github_create_repo", { name: "site" }), /private GitHub repository "site"/);
  assert.match(githubApprovalSummary("github_create_repo", { name: "site", private: false }), /PUBLIC/);
  const push = githubApprovalSummary("github_push", { repo: "a/b", branch: "main", message: "New homepage", site_id: "s1" });
  assert.match(push, /the Baba website s1 on GitHub a\/b, branch main/);
  assert.match(push, /Files not in it are removed/);
  // Inline files merge by default: nothing else is removed
  assert.doesNotMatch(githubApprovalSummary("github_push", { repo: "a/b", message: "x", files: [{ path: "a.txt", content: "" }] }), /removed/);
  assert.match(githubApprovalSummary("github_pull_request", { repo: "a/b", action: "merge", number: 3 }), /^MERGE pull request #3/);
  assert.match(githubApprovalSummary("github_release", { repo: "a/b", tag: "v1", draft: false }), /PUBLISH/);
  assert.match(githubApprovalSummary("vercel_from_github", { repo: "a/site" }), /project "site" \(live\)/);
});

test("a classic token without the repo scope is refused; fine-grained tokens are fine", () => {
  assert.equal(missingScopes(null), null);
  assert.equal(missingScopes(["repo", "workflow"]), null);
  assert.equal(missingScopes(["public_repo"]), null);
  assert.match(missingScopes(["read:user"])!, /"repo" scope/);
});
