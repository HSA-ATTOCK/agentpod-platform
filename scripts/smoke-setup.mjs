// Creates (or refreshes) the test account the smoke test signs in with: npm run smoke:setup
//
// Needs NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SECRET_KEY in .env.local (the server's key, so only
// someone with access to the deployment can run it). It:
//   - creates e2e-smoke@baba.test (or SMOKE_EMAIL, which must be an e2e-…@baba.test address: never a
//     real person's account), already confirmed, with a new random password each time;
//   - approves the account and names its own workspace "Baba smoke test";
//   - writes SMOKE_EMAIL and SMOKE_PASSWORD into .env.local (the password is never printed).
// To run the smoke test from GitHub after each deploy, add the same two values as repository
// secrets (copy them from .env.local). Run this again any time to get a fresh password.
import { createClient } from "@supabase/supabase-js";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const email = (process.env.SMOKE_EMAIL || "e2e-smoke@baba.test").trim().toLowerCase();
if (!/^e2e-[a-z0-9-]{1,40}@baba\.test$/.test(email)) {
  console.error(`✗ ${email} isn't a test address. The smoke account must be e2e-<name>@baba.test (never a real person's account).`);
  process.exit(1);
}
const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const secret = process.env.SUPABASE_SECRET_KEY;
if (!url || !secret) {
  console.error("✗ NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SECRET_KEY must be set in .env.local.");
  process.exit(1);
}

const db = createClient(url, secret, { auth: { persistSession: false, autoRefreshToken: false } });
const password = `${randomBytes(18).toString("base64url")}-Aa1`;
const fail = (what, error) => {
  console.error(`✗ ${what}: ${error?.message ?? error}`);
  process.exit(1);
};

// The account: create it, or give the existing one a new password
const { data: profile, error: lookupError } = await db.from("profiles").select("id").ilike("email", email).maybeSingle();
if (lookupError) fail("Couldn't look up the account", lookupError);
let userId = profile?.id;
if (userId) {
  const { error } = await db.auth.admin.updateUserById(userId, { password, email_confirm: true });
  if (error) fail("Couldn't set a new password", error);
} else {
  const { data, error } = await db.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: "Baba Smoke Test" } });
  if (error) fail("Couldn't create the account", error);
  userId = data.user.id;
}

// Approved, so it skips the waiting screen
const { error: approveError } = await db
  .from("platform_accounts")
  .upsert({ user_id: userId, status: "approved", reviewed_at: new Date().toISOString() }, { onConflict: "user_id" });
if (approveError) fail("Couldn't approve the account", approveError);

// Two-step verification would stop an automatic sign-in: the test account never has it
const { data: factors } = await db.auth.admin.mfa.listFactors({ userId });
for (const factor of factors?.factors ?? []) await db.auth.admin.mfa.deleteFactor({ id: factor.id, userId });

// Its own workspace (made at sign-up), with a clear name
const { data: membership } = await db.from("workspace_members").select("workspace_id").eq("user_id", userId).eq("role", "owner").limit(1).maybeSingle();
if (!membership) fail("The account has no workspace of its own", "sign-up didn't create one");
await db.from("workspaces").update({ name: "Baba smoke test" }).eq("id", membership.workspace_id);

await db.from("audit_logs").insert({
  actor_email: "smoke-setup-script",
  action: "smoke.account_ready",
  target_type: "user",
  target_id: userId,
  details: { email },
});

// Saved in .env.local (replacing earlier values), never printed
const file = ".env.local";
let env = existsSync(file) ? readFileSync(file, "utf8") : "";
for (const [key, value] of [
  ["SMOKE_EMAIL", email],
  ["SMOKE_PASSWORD", password],
]) {
  const line = `${key}=${value}`;
  env = new RegExp(`^${key}=.*$`, "m").test(env) ? env.replace(new RegExp(`^${key}=.*$`, "m"), line) : `${env.replace(/\n*$/, "\n")}${line}\n`;
}
writeFileSync(file, env, { mode: 0o600 });

console.log(`✓ The smoke test account ${email} is ready (approved, workspace "Baba smoke test").`);
console.log("  SMOKE_EMAIL and SMOKE_PASSWORD are saved in .env.local.");
console.log("  Run it:  npm run smoke  (against http://localhost:3000, or SMOKE_URL=https://your-app npm run smoke)");
console.log("  For GitHub (runs after each deploy): add SMOKE_EMAIL and SMOKE_PASSWORD as repository secrets, copied from .env.local.");
