import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

// Runs infrastructure/aws-setup.sh against a fake `aws` and `terraform` (no AWS account, nothing real).
// The fake Terraform "state" is what the setup on AWS uses now; the fake `terraform apply` only notes that it ran.

type Resource = { type: string; name: string; values: Record<string, unknown> };
const cert = (name: "app" | "sites", domain: string): Resource => ({
  type: "aws_acm_certificate",
  name,
  values: {
    arn: `arn:aws:acm:us-east-1:123456789012:certificate/${name}`,
    domain_name: domain,
    domain_validation_options: [
      { domain_name: domain, resource_record_name: `_v.${domain.replace("*.", "")}.`, resource_record_type: "CNAME", resource_record_value: "_x.acm-validations.aws." },
    ],
  },
});
const route53 = (name: string): Resource => ({ type: "aws_route53_record", name, values: { zone_id: "Z123" } });

function run(args: string[], resources: Resource[] | null) {
  const root = mkdtempSync(join(tmpdir(), "aws-setup-"));
  try {
    mkdirSync(join(root, "infrastructure/terraform"), { recursive: true });
    copyFileSync("infrastructure/aws-setup.sh", join(root, "infrastructure/aws-setup.sh"));
    const env = ["SUPABASE_SECRET_KEY", "ANTHROPIC_API_KEY", "BABA_AGENT_ID", "BABA_ENVIRONMENT_ID", "INTEGRATIONS_ENCRYPTION_KEY", "GMAIL_USER", "GMAIL_APP_PASSWORD", "VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY"];
    writeFileSync(join(root, ".env.local"), env.map((k) => `${k}=dummy-${k.toLowerCase()}`).join("\n") + "\n");
    const state = resources === null ? { format_version: "1.0" } : { format_version: "1.0", values: { root_module: { resources: resources.map((r) => ({ ...r, address: `${r.type}.${r.name}`, mode: "managed" })) } } };
    writeFileSync(join(root, "state.json"), JSON.stringify(state));
    const bin = join(root, "bin");
    mkdirSync(bin);
    const stub = (name: string, body: string) => {
      writeFileSync(join(bin, name), `#!/usr/bin/env bash\necho "${name} $*" >> "$CALLS"\n${body}\n`);
      chmodSync(join(bin, name), 0o755);
    };
    stub("aws", `case "$*" in
  --version) echo "aws-cli/2 fake" ;;
  "sts get-caller-identity"*) echo 123456789012 ;;
  "route53 list-hosted-zones-by-name"*) echo /hostedzone/Z123 ;;
  "acm describe-certificate"*) echo ISSUED ;;
esac
exit 0`);
    stub("terraform", `case "$1" in
  version) echo "Terraform v1.9.8" ;;
  show) cat "$STATE" ;;
  output) [ "$2" = -json ] && echo '{}' || echo fake-output ;;
esac
exit 0`);
    stub("gh", "exit 1");
    const calls = join(root, "calls.log");
    writeFileSync(calls, "");
    const r = spawnSync("bash", [join(root, "infrastructure/aws-setup.sh"), ...args], {
      encoding: "utf8",
      input: "",
      env: { PATH: `${bin}:/usr/local/bin:/usr/bin:/bin`, CALLS: calls, STATE: join(root, "state.json"), HOME: root, NODE_ENV: "test" },
      timeout: 60_000,
    });
    const tfvarsPath = join(root, "infrastructure/terraform/terraform.tfvars");
    return {
      code: r.status,
      out: (r.stdout + r.stderr).replace(/\x1b\[[0-9;]*m/g, ""),
      applied: readFileSync(calls, "utf8").split("\n").some((l) => l.startsWith("terraform apply")),
      tfvars: existsSync(tfvarsPath) ? readFileSync(tfvarsPath, "utf8") : "",
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const withDomain = [cert("app", "baba.smartbaba.com"), cert("sites", "*.sites.smartbaba.com")];
// What the user's state looked like after an earlier run without the domain: the app certificate gone, the sites one left
const halfRemoved = [cert("sites", "*.sites.smartbaba.com")];

test("running without the domain stops when the setup already has one, and names the command to use", () => {
  const r = run([], withDomain);
  assert.notEqual(r.code, 0, r.out);
  assert.equal(r.applied, false, "terraform apply must not run");
  assert.match(r.out, /bash infrastructure\/aws-setup\.sh smartbaba\.com --dns-elsewhere --app-name baba\b/);
  assert.match(r.out, /https:\/\/baba\.smartbaba\.com/);
  assert.doesNotMatch(r.tfvars, /app_domain\s*=\s*""/, "the settings file must not be rewritten without the domain");
});

test("forgetting --app-name stops too (it would move Baba to app.smartbaba.com)", () => {
  const r = run(["smartbaba.com", "--dns-elsewhere"], withDomain);
  assert.notEqual(r.code, 0, r.out);
  assert.equal(r.applied, false);
  assert.match(r.out, /app\.smartbaba\.com/);
  assert.match(r.out, /--app-name baba\b/);
});

test("the same command as before goes ahead", () => {
  const r = run(["smartbaba.com", "--dns-elsewhere", "--app-name", "baba"], withDomain);
  assert.equal(r.code, 0, r.out);
  assert.equal(r.applied, true);
  assert.match(r.tfvars, /app_domain\s*=\s*"baba\.smartbaba\.com"/);
  assert.match(r.tfvars, /sites_domain\s*=\s*"sites\.smartbaba\.com"/);
});

test("a half-removed domain setup: a bare run stops, the full command puts the domain back", () => {
  const bare = run([], halfRemoved);
  assert.notEqual(bare.code, 0, bare.out);
  assert.equal(bare.applied, false);
  assert.match(bare.out, /sites\.smartbaba\.com/);
  assert.match(bare.out, /bash infrastructure\/aws-setup\.sh smartbaba\.com --dns-elsewhere/);
  assert.match(bare.out, /--app-name/, "says how to keep a Baba address other than app.smartbaba.com");

  const full = run(["smartbaba.com", "--dns-elsewhere", "--app-name", "baba"], halfRemoved);
  assert.equal(full.code, 0, full.out);
  assert.equal(full.applied, true);
});

test("a first setup without a domain still works", () => {
  const r = run([], null);
  assert.equal(r.code, 0, r.out);
  assert.equal(r.applied, true);
  assert.match(r.tfvars, /app_domain\s*=\s*""/);
});

test("adding a domain to a setup that has none goes ahead", () => {
  // (Route 53 mode: the fake apply makes no certificates, so the --dns-elsewhere wait for them can't run here)
  const r = run(["smartbaba.com", "--app-name", "baba"], [{ type: "aws_cloudfront_distribution", name: "app", values: {} }]);
  assert.equal(r.code, 0, r.out);
  assert.equal(r.applied, true);
});

test("--change-domain lets an owner change or remove the domain on purpose", () => {
  const r = run(["--change-domain"], withDomain);
  assert.equal(r.code, 0, r.out);
  assert.equal(r.applied, true);
});

test("a Route 53 setup's suggested command has no --dns-elsewhere", () => {
  const r = run([], [...withDomain, route53("app"), route53("sites_wildcard")]);
  assert.notEqual(r.code, 0, r.out);
  assert.match(r.out, /bash infrastructure\/aws-setup\.sh smartbaba\.com --app-name baba\b/);
  assert.doesNotMatch(r.out, /aws-setup\.sh smartbaba\.com --dns-elsewhere/);
});
