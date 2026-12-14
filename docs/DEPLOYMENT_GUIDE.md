# Deployment guide

Three ways to run Baba, from simplest to fullest. All use your existing Supabase project as the database.

| Option | Good for | Live customer websites |
|---|---|---|
| A. GitHub Codespace / any server with Node 22 | Development, early testing | Preview links only |
| B. Docker on any host | A single server (VPS) | Preview links (or AWS sites, part C3) |
| C. AWS with Terraform | Production | Yes: `https://<site>.<sites-domain>` |

Before any of them:

1. Apply the database migrations (`supabase/migrations/`, in order) to your Supabase project. They are already applied to the current project.
2. Fill in the server settings (copy `.env.example`). Required: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `ANTHROPIC_API_KEY`, `NEXT_PUBLIC_SITE_URL`, a long random `INTEGRATIONS_ENCRYPTION_KEY`, Gmail settings for email.
3. Run `npm run baba:setup` once (creates or updates the agents on Claude; prints `BABA_AGENT_ID` and `BABA_ENVIRONMENT_ID`).
4. Make yourself master admin: `npm run admin:bootstrap -- you@example.com` (after signing up).

## A. Node directly

```bash
npm ci
npm run build
npm start
```

Set `BABA_ALLOW_PUBLIC=true` in production so approved users can use Baba.

## B. Docker

```bash
docker compose up --build -d
```

`docker-compose.yml` reads `.env.production`. The image runs as a non-root user, has a health check on `/api/health`, and is about 200 MB. The `NEXT_PUBLIC_*` values are built into the browser code, so rebuild the image when they change.

## C. AWS (Terraform)

What gets created (`infrastructure/terraform`, validated with Terraform 1.9 + AWS provider 5.80):

- **App:** ECR image repository, ECS Fargate service behind an HTTPS Application Load Balancer (HTTP → HTTPS redirect, health checks, automatic rollback of unhealthy deployments), CloudWatch logs (30 days), alarms for unhealthy containers and error spikes.
- **AWS bill alert** (AWS Budgets, free): an email when this month's AWS bill passes 80% or 100% of an amount, or AWS forecasts it will go over. It covers everything in the AWS account, not only Baba. AWS updates the figures a few times a day, so an email can come some hours after the spending. The emails come from AWS Budgets (no confirming needed).
- **Secrets:** one Secrets Manager secret (JSON) holding all server keys; the containers read it at start. Terraform never stores the values.
- **Live websites:** private, encrypted, versioned S3 bucket; CloudFront with a wildcard certificate for `*.<sites-domain>` and a small function that maps each subdomain to its site's folder; the app's IAM role may only write that bucket and refresh CloudFront (no AWS keys in the app).

Cost at the default size (1 container, 1 vCPU, 2 GB), roughly: US$60–80 a month (load balancer, container, public IP addresses, logs, secrets), plus about US$15 a year for a .com domain. Live customer websites add a little for storage and CloudFront traffic.

**Shortcut:** after buying the domain and running `aws configure` (C0), `bash infrastructure/aws-setup.sh yourdomain.com` does C0–C2 in one go: installs the tools, finds the hosted zone, creates the state bucket, writes `terraform.tfvars`, runs `terraform apply`, copies the keys from `.env.local` into the Secrets Manager secret (straight from the Codespace to AWS), and saves the GitHub secret and variables when the `gh` command is allowed to (otherwise it prints them to add by hand). It is safe to run again. Then continue at C3.

**Run it again the same way as the first time**, with the same domain and options (for example `bash infrastructure/aws-setup.sh yourdomain.com --dns-elsewhere --app-name baba`). The script doesn't remember them: a run without the domain would move Baba back to a `…cloudfront.net` address, and a run without `--app-name baba` would move it to `app.yourdomain.com`. So once there is a domain, such a run stops before changing anything and prints the command that keeps your setup. To change or remove the domain on purpose, add `--change-domain`. Before typing `yes`, read Terraform's list of changes: it should never say an `aws_acm_certificate` "will be destroyed" unless you meant to change the domain.

**Domain's DNS on Cloudflare (or another provider)?** Keep it there: `bash infrastructure/aws-setup.sh yourdomain.com --dns-elsewhere`. No Route 53 hosted zone is needed (delete one if you made it, or the normal mode will find it and wait forever for records nobody added). The script makes the HTTPS certificates first and prints their records; add each in Cloudflare → your domain → DNS → Records as Type `CNAME`, the Name and Target it shows, Proxy status **DNS only** (grey cloud), TTL Auto. It waits until AWS issues the certificates (usually 5–30 minutes), creates everything else, then prints two more CNAMEs: `app` → the load balancer and `*.sites` → CloudFront. Keep them all **DNS only**: the orange-cloud proxy would hide visitors' real addresses from Baba's rate limits. Keep the certificate records afterwards too; AWS uses them to renew every year. Don't type AWS's four `ns-…awsdns…` nameservers into Cloudflare: that doesn't move the domain, and a domain registered at Cloudflare can't use other nameservers.

**Want Baba at a different subdomain than `app.`?** Add `--app-name`: `bash infrastructure/aws-setup.sh yourdomain.com --dns-elsewhere --app-name baba` puts Baba at `https://baba.yourdomain.com` (the records it prints then say `baba` instead of `app`). `--sites-name web` does the same for customer websites (`<name>.web.yourdomain.com` instead of `<name>.sites.yourdomain.com`). Changing the address later? Run the script again with the new name, add the new records it prints, deploy again, then update the places that remember the old address: Supabase → Authentication → URL Configuration (Site URL and Redirect URLs), the Google sign-in redirect URL in Google Cloud, the Stripe webhook URL, and `NEXT_PUBLIC_SITE_URL` in `.env.local` if you set it there.

**AWS bill alert.** The script turns it on at US$100 a month and sends it to `ERROR_ALERT_EMAIL` from `.env.local` (or `CONTACT_EMAIL`, or the Gmail address Baba sends from), and says which. Set your own with `--budget 150 --budget-email you@example.com`; `--budget 0` turns it off. Later runs keep the amount and email you chose, so you only need these options when you want to change them. About 1.5 times your normal monthly bill is a good amount: you'll hear about a surprise without getting an email every month.

**No domain yet?** Run the script without one: `bash infrastructure/aws-setup.sh`. Baba then runs at a free `https://<id>.cloudfront.net` address (CloudFront in front of the load balancer, no caching). Website previews are published on AWS at `https://<id>.cloudfront.net/p/<site>` (the `previews_url` output), so every website Baba builds gets an AWS link straight away and changes in the same chat update that same link. Publishing live customer websites on their own subdomain stays off until there is a domain. Later, buy the domain and run the script again with it, update the GitHub variable `APP_URL` if the script couldn't, and deploy again.

### C0. One-time preparation

1. **Domain.** In the AWS console: Route 53 → Registered domains → Register domain. Buying it in Route 53 creates its hosted zone, so DNS and HTTPS certificates are set up automatically. Note the hosted zone ID (Route 53 → Hosted zones → your domain).
2. **Tools in the Codespace** (terminal):
   ```bash
   curl -fsSL https://awscli.amazonaws.com/awscli-exe-linux-x86_64.zip -o /tmp/awscli.zip && unzip -q /tmp/awscli.zip -d /tmp && sudo /tmp/aws/install
   curl -fsSL https://releases.hashicorp.com/terraform/1.9.8/terraform_1.9.8_linux_amd64.zip -o /tmp/tf.zip && sudo unzip -oq /tmp/tf.zip -d /usr/local/bin
   ```
3. **Sign in the AWS CLI.** In the console, IAM → Users → Create user `baba-setup` with the AdministratorAccess policy → Security credentials → Create access key (Command Line Interface). Then run `aws configure` in the Codespace and paste the key there (never into a chat), region `us-east-1`. Delete this access key when the setup is done.
4. **A bucket for Terraform's state** (so it isn't lost with the Codespace):
   ```bash
   STATE_BUCKET="baba-tfstate-$(aws sts get-caller-identity --query Account --output text)"
   aws s3api create-bucket --bucket "$STATE_BUCKET" --region us-east-1
   aws s3api put-bucket-versioning --bucket "$STATE_BUCKET" --versioning-configuration Status=Enabled
   aws s3api put-public-access-block --bucket "$STATE_BUCKET" --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
   ```

### C1. Create the infrastructure

```bash
cd infrastructure/terraform
cp terraform.tfvars.example terraform.tfvars   # fill in the domains and the hosted zone ID
terraform init -backend-config="bucket=$STATE_BUCKET" -backend-config="key=baba/production.tfstate" -backend-config="region=us-east-1"
terraform apply
```

It takes 10–20 minutes (certificates and CloudFront are the slow parts). The app service starts without an image; that's expected until the first deploy (C3).

If your domain isn't in Route 53, leave `route53_zone_id` empty and add the DNS records printed in the outputs (`certificate_dns_records`, then CNAMEs for `app_domain` → `load_balancer_dns` and `*.sites_domain` → `sites_cloudfront_domain`). Run `terraform apply` again after the certificates are issued.

If the account already has GitHub's OIDC provider (`token.actions.githubusercontent.com` under IAM → Identity providers), set `create_github_oidc_provider = false`.

Use separate state (and a different `environment` value) for staging and production.

### C2. Put your settings in Secrets Manager

AWS console → Secrets Manager → `baba/production/app` (the `app_secret_name` output) → Retrieve secret value → Set secret value → Plaintext, and paste a JSON object with your values from `.env.local`:

```json
{
  "SUPABASE_SECRET_KEY": "…",
  "ANTHROPIC_API_KEY": "…",
  "BABA_AGENT_ID": "…",
  "BABA_ENVIRONMENT_ID": "…",
  "INTEGRATIONS_ENCRYPTION_KEY": "…",
  "GMAIL_USER": "…",
  "GMAIL_APP_PASSWORD": "…"
}
```

All seven are required: **the container won't start if one is missing**. Use the same `INTEGRATIONS_ENCRYPTION_KEY` as in `.env.local`, or connected tools stop working. Optional ones: add them to the JSON, list their names in `optional_secret_keys` in `terraform.tfvars`, and run `terraform apply` again.

- Copy these too if they're set in your `.env.local`: `BABA_PROFILE` (the AI model level; it must match the one `npm run baba:setup` was last run with), `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` (a platform-wide Google app; Google accounts connected through it stop refreshing without them), `EMAIL_FROM_NAME`, `CONTACT_EMAIL`.
- Others as you start using them: `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `GEMINI_API_KEY`, `OPENAI_API_KEY`, `VOYAGE_API_KEY`, `ALERT_WEBHOOK_URL`, `ERROR_ALERT_EMAIL`, `CRON_SECRET`.
- `BABA_GITHUB_TOKEN` (needed for a private repository): lets Admin → System health list the updates on the deployed branch that aren't live yet. Make it at GitHub → Settings → Developer settings → **Fine-grained tokens** → Generate: only this repository, permission **Contents: Read-only**, nothing else. Put it in `.env.local` as `BABA_GITHUB_TOKEN=` and run `bash infrastructure/aws-setup.sh` (it copies it into the app secret), then deploy. Without it, System health still shows the running version but can't compare it.

### C3. Deploy

One-time GitHub setup (GitHub → the repository → Settings → Secrets and variables → Actions):

- Secret `AWS_DEPLOY_ROLE_ARN` = the `github_deploy_role_arn` output. Terraform created this role: GitHub signs in through OIDC, and the role can only push the app image and restart the app service. No AWS keys are stored in GitHub.
- Variables: the four in the `github_variables` output (`AWS_REGION`, `ECR_REPOSITORY_URL`, `ECS_CLUSTER`, `APP_URL`), plus `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` from `.env.local`.

Then: GitHub → Actions → **Deploy to AWS** → Run workflow (branch with the code you want live, environment `production`). It runs the checks (type check, lint, unit tests), builds the image, pushes it, rolls out, waits until healthy, and then checks that `/api/health` answers with the **new** version (if the new version fails to start, AWS quietly keeps the old one; the run then fails and says so). The first run takes about 10 minutes.

**Which version is live:** Admin → System health → *Live version* shows the commit, branch and build time, and lists the branch's updates that aren't live yet ("3 updates aren't live yet", with a **Deploy now** link). The admin overview shows a short notice whenever something isn't live. For a private repository this needs `BABA_GITHUB_TOKEN` (C2).

**Deploy automatically (optional):** add the repository *variable* `AUTO_DEPLOY_BRANCH` = the branch to deploy (e.g. `claude/phase-1-foundation`). Every push to that branch then deploys to production on its own, after the checks pass. Pushes to other branches do nothing (GitHub lists them as skipped). Delete the variable to go back to deploying by hand. Manual runs keep working either way.

**Real-chat check after each deploy (optional, a few cents of Claude usage per deploy):** on your computer, with `SUPABASE_SECRET_KEY` in `.env.local`, run `npm run smoke:setup`. It creates the test account `e2e-smoke@baba.test` (approved, its own workspace, a fresh random password) and saves `SMOKE_EMAIL` and `SMOKE_PASSWORD` in `.env.local` without printing the password. Copy both into GitHub as repository *secrets* with the same names. After each deploy the workflow then opens the live site as that account and, in one new chat on the cheapest model: asks a question, has Baba make a file and downloads it, asks for a change and approves it (checking the approval shows once), switches the model part-way (checking Baba still remembers the chat), reloads, and checks nothing was lost. The chat is deleted afterwards. A failure keeps a screenshot (the run's *Artifacts*). To run it yourself before deploying: `npm run smoke` (against `http://localhost:3000`, with `npm run dev` running), or against any address:

```bash
SMOKE_URL=https://your-app-address npm run smoke
```

Add `SMOKE_HEADED=1` to watch it in a browser window. Run `npm run smoke:setup` again any time for a new password (then update the GitHub secret).

**Nightly pause test (optional, a few cents a night):** `.github/workflows/nightly.yml` runs `npm run smoke:pause` at 02:43 UTC every night (and from Actions → Nightly pause test → Run workflow). Add the repository *variable* `SMOKE_URL` (the live app's address) besides the two secrets above. As the smoke test account, it notes the workspace's **Spending cap per conversation**, lowers it to $0.01 (`SMOKE_PAUSE_CAP`, up to $0.10), starts a chat on Haiku 5.5 · Low and checks it pauses with one "Paused at the spending cap" card, reloads (still paused, one card), puts the cap back, presses **Continue**, reloads while Baba works, and checks the task finishes with its code word exactly once and nothing is left paused. The cap is put back however the test ends; if it ever can't be, the log says so in capitals and the run fails: set it again in Settings → AI & spending. The chat is deleted afterwards. A failed night is a red run in Actions (GitHub emails the repository's watchers) with the screenshot under *Artifacts*. Run it yourself with `npm run smoke:pause` (with `SMOKE_URL` set, or against `http://localhost:3000`).

**Live tests with real Claude on test copies (optional, a few cents per run):** these try Baba's agents and the app with real Claude without touching your real agents. Put a Claude API key in `BABA_TEST_CLAUDE_KEY`, in `.env.local` or in the terminal (never in a chat). Each test makes TEST copies of the agents (the skill, the environment, every specialist and Baba), all on Claude Haiku 5.5 at low effort. It never uses the agents in `baba.lock.json`. Every Claude session is capped at $0.50 and 15 minutes, and no new one starts once the run has cost $5. At the end everything it made is archived or deleted, and it checks that nothing is left (a run that stops halfway is cleaned up by the next one). Reports go to `/tmp/baba-work/checks/` (or `BABA_CHECKS_DIR`).

- `npm run test:toolkit-live`: the six specialists that check their work use the toolkit.
- `npm run test:team-live`: every specialist does one small task handed over by Baba.
- `npm run test:website-live`: builds the app against the stand-in database (made-up data, nothing real), runs the smoke test's steps in Chromium, then asks for 18 of Baba's own tools, each in its own chat. Needs Playwright's Chromium. Behind a proxy, run it with `NODE_USE_ENV_PROXY=1`.

Delete `BABA_TEST_CLAUDE_KEY` when you've finished testing.

### C4. After the first deploy

- Supabase → Authentication → URL configuration: set the site URL and add `https://<app-domain>/auth/callback` to the redirect URLs.
- Google / Slack / HubSpot / Microsoft apps: their redirect addresses now use your app domain (the setup cards show the exact address). For Google: Google Cloud console → Credentials → your OAuth client → add `https://<app-domain>/api/integrations/google/callback`.
- Delete the `baba-setup` access key (IAM → Users → baba-setup → Security credentials) once everything works; create a new one only when you need to change the infrastructure.
- Stripe: add the webhook `https://<app-domain>/api/billing/webhook` (see `.env.example`).
- Scheduled workflows run inside the app. With more than one container they're still claimed once per slot.

### C5. Sign-up and password emails (Supabase)

Supabase sends the sign-up, password-reset, email-change and security emails, so they don't use Baba's design until you give it Baba's templates. Do this once, and again whenever `scripts/auth-emails.ts` changes.

1. Supabase → Authentication → **SMTP Settings**: turn on custom SMTP (for Gmail: host `smtp.gmail.com`, port `465`, your Gmail address as the user, and a Gmail **app password**, typed only into that form). Supabase's built-in sender is only for testing: it sends very few emails an hour and they often fail.
2. Make a personal access token: https://supabase.com/dashboard/account/tokens → **Generate new token** (name it `baba-emails`). Copy it.
3. In your own terminal (the token is typed in hidden and never saved to a file):
   ```bash
   read -rs SUPABASE_ACCESS_TOKEN && export SUPABASE_ACCESS_TOKEN
   ```
   Paste the token and press Enter (nothing shows; that's normal). Then:
   ```bash
   npm run auth-emails -- --upload
   ```
4. Delete the token on the same Supabase page once it says **Done**.

This also turns on the security emails (password changed, sign-in email changed, two-step verification on or off). Without a token you can still run `npm run auth-emails` and paste each file in `supabase/templates/` into Supabase → Authentication → **Emails** by hand.

The emails show Baba's logo from `<Site URL>/icons/email-logo.png`, so the **Site URL** in Supabase → Authentication → URL configuration must be the app's public `https://` address (not `localhost`), or the logo shows as a broken image. Baba's own emails (task updates, invites, error alerts) use the logo only when `NEXT_PUBLIC_SITE_URL` is an `https://` address, and a plain "B" otherwise.

### C6. Baba as a phone app, with notifications

Baba can be installed on phones and computers like an app (its own icon, full screen, no browser bars) and can send notifications when a task finishes, fails, or needs an OK.

1. Run the SQL in `supabase/migrations/20261208090000_push_subscriptions.sql` in the Supabase SQL editor (it stores which devices want notifications).
2. Run `bash infrastructure/aws-setup.sh`. The first time, it makes the notification keys (`VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY`) and saves them in `.env.local`. **Keep them**: new keys turn notifications off on every device until people turn them on again.
3. Deploy.

**Install on Android** (Chrome, Edge or Samsung Internet): open Baba, tap **Install** on the green bar at the top (or the browser's ⋮ menu → **Install app**).

**Install on iPhone / iPad** (iOS 16.4 or later; notifications only work in the installed app): open Baba in **Safari** → **Share** (square with an arrow) → **Add to Home Screen** → **Add**. Open Baba from the new icon.

**Turn on notifications** (on each device): Settings → Notifications → **Turn on notifications** → Allow. **Send a test** checks it works. The Email and Phone switches next to each event choose where each kind of notice goes.

### C7. Passkeys, insights and automatic checks

1. Run these in the Supabase SQL editor, in order: `supabase/migrations/20261208110000_rate_limits.sql` (shared rate limits), `20261208120000_notification_extras.sql` (quiet hours, weekly digest), `20261208140000_insights.sql` (Admin → Insights and Errors).
2. **Passkeys**: Supabase → Authentication → **Passkeys** → turn on. Display name `Baba`. Relying Party ID: your app's domain without `https://` (today `d2boik4dr2ej1o.cloudfront.net`; use your own domain once you have one, because **changing it later stops every existing passkey working**). Origins: `https://` + that domain.
3. `bash infrastructure/aws-setup.sh` (locks the server to CloudFront and adds the new settings), then deploy. The CloudFront change takes a few minutes.
4. Optional: `SENTRY_DSN=` in `.env.local` (from sentry.io → project → Client Keys) to also send errors to Sentry; re-run aws-setup.sh.
5. Optional: GitHub → repository → Settings → Secrets and variables → Actions → add `E2E_EMAIL` and `E2E_PASSWORD` for a test account (`e2e-…@baba.test`, approved, two-step verification off) to also run the signed-in browser tests.

### C8. Website import (reading existing websites)

Nothing to set up: deploy and run `npm run baba:setup` once. How it works, for when something looks wrong:

- Baba's server reads the site (the agents' sandbox stays offline). Normal pages are downloaded directly. Pages that build their content with JavaScript, or sites that refuse automated visitors (403/429/503), are opened in a hidden Chromium browser that the Docker image installs (`apk add chromium`). Up to 12 pages per import use the browser, one at a time for the whole server; pictures, video and fonts aren't loaded in it, and every request it makes is checked so it can't reach private addresses.
- Limits per import: 60 pages (120 if asked), 160 pictures, 20 documents, 180 MB, 2½ minutes; 10 imports an hour per workspace. The import's `README.md` lists anything skipped and why.
- Running Baba outside Docker: install Chromium and set `CHROMIUM_PATH` (for example `/usr/bin/chromium`) to enable the browser; without it, JavaScript-built pages are read from their raw HTML and the README says so.
- Some sites block every automated visitor even in a browser (strong bot protection or a login). Baba then says so and asks for the content to be uploaded instead.

### Searching the web and reading pages (search_web, read_web_page)

Baba's sandbox network (`baba/team.mjs`, `environment`) allows only package registries, so code the agents run can't send data out. Claude's built-in `web_search` and `web_fetch` follow that setting too: with no web sites allowed, web search finds nothing and every fetch fails. So both are switched off, and two tools that run on this server take their place:

- **`search_web`** (`src/lib/web-search/`): Baba, the specialists that research (Research Analyst, Marketing & SEO, Sales & Outreach, Legal & Policy Drafter, Social Media Manager, HR & Recruiting, Mobile App Builder) and custom agents with web access search with it. Each call is a separate Claude request on Claude Haiku 5.5 with Claude's web search (up to 3 searches). It returns a short answer, the pages it quotes (with the exact words) and the other results. One call costs about 1–2 cents ($10 per 1,000 searches, plus the tokens). That cost is added to the chat's running task, so it counts towards the workspace's daily and monthly limits, but not towards the per-chat cap. A workspace can make at most 100 searches an hour.
- **`read_web_page`** (`src/lib/site-import/read-page.ts`): Baba (and custom agents with web access) read a page with it, using the same safe fetcher as "import a website". It accepts public addresses only, checked at connection time and after every redirect, on ports 80/443. The limits are 5 MB and 25 s per page and 200 pages an hour per workspace.

Your server needs normal outbound internet access for `read_web_page`. `search_web` needs only the Claude API key the app already uses.

### C9. Vercel (putting websites and apps on the customer's own Vercel account)

Nothing to set up on the server: deploy, run `npm run baba:setup` once and start a new chat. Each workspace connects its own Vercel account:

1. In Baba, say "put my website on Vercel" (or Integrations → **Hosting → Vercel**). A secure box appears.
2. At **vercel.com/account/tokens** → **Create Token**: any name (e.g. "Baba"), the scope (personal account or a team) and an expiry. Copy it (Vercel shows it once) and paste it into the box, never into the chat. Baba checks it with Vercel and stores it encrypted (`integration_credentials`); the AI never sees it. Owners and admins only.
3. If the token can reach teams, choose where new projects go (the card or the Integrations page).

What Baba can then do (each **deploy** and **domain** needs a person's approval):

- **A website** Baba built: it's published as a preview first, then the same files go to Vercel (`vercel_deploy` with the `site_id`). Forms keep arriving in Baba (Websites page and email). Clean addresses (`/about`) are on.
- **An app package** (`<name>-app-source.zip` with `package.json`): Vercel installs and builds it. `node_modules`, `.next`, `.git` and every `.env` file are left out. The app's settings (Supabase, Stripe…) are entered in a secure **settings box** in the chat and saved on the Vercel project as encrypted environment variables (production, preview and development); Baba never sees the values. A failed build comes back with Vercel's message and the end of the build log.
- **Path of another domain** (2026-12-21): `vercel_add_path` shows a Baba website at `6wix.com/bb` when `6wix.com` is a project in the same Vercel account. Baba saves the path in the connection's config (`paths`). Every deploy of the website's project then includes a copy of the site built with base path `/bb` (in `bb/`). Then two project routing rules go on the domain's project (`POST /v1/projects/{id}/routes`, `path-to-regexp`, limited to the host, named `baba-path 6wix.com/bb`): `/bb` and `/bb/:path*` → `https://<project>.vercel.app/bb…`. They are made live with `POST /v1/projects/{id}/routes/versions` (`promote`). If that project already has rules for the path, Baba only replaces them with the person's OK (`replace_existing`). If it has unpublished rule changes, nothing is done. A failure discards the staged version. **`vercel_remove_path`** deletes Baba's rules and promotes. Both need approval and are never trusted. Routing rules may depend on the Vercel plan; Instant Rollback to a deployment from before the path was added breaks the path until the next deploy.
- **Own domain**: `vercel_add_domain` returns the exact DNS records (A for `example.com`, CNAME for `www`, TXT if Vercel needs proof) to add at the domain provider; `vercel_check_domain` checks later.
- The approval click returns straight away; the deploy carries on in the background (1 to 10 minutes) and Baba posts the address or the error in the chat. Limit: 30 deploys an hour per workspace.
- Disconnect: Integrations → Vercel → **Disconnect** (sites already on Vercel stay online). Also delete the token at vercel.com/account/tokens if it's no longer needed.
- `VERCEL_API_URL` (optional, normally unset) points Baba at a different Vercel API address, for tests.
- Troubleshooting: "didn't accept the token" = expired, deleted or mistyped (connect again); "refused … team" = the token was made for another scope; a test (non-production) address asks visitors to log in to Vercel unless the project's Deployment Protection is turned off in Vercel.

### C10. Hostinger (setting a domain's DNS for a Vercel site)

Nothing to set up on the server: deploy, run `npm run baba:setup` once and start a new chat. Each workspace connects its own Hostinger account:

1. In Baba, say "connect my domain to the Vercel site" (or Integrations → **Hosting → Hostinger**). A secure box appears.
2. In **hPanel → Account → API**, create a token (a name like "Baba", an expiry you're happy with), copy it and paste it into the box, never into the chat. Baba checks it with Hostinger and stores it encrypted; the AI never sees it. Owners and admins only.

What Baba can then do (every change needs a person's approval):

- **`hostinger_point_to_vercel`**: adds the domain to the Vercel project (plus `www`, which redirects to it), then in Hostinger's DNS changes **only** the website records: `A @` → Vercel's address, `CNAME www` → Vercel, a `TXT _vercel` record if Vercel asks for proof, and a `CAA` line for Let's Encrypt only if an existing CAA record would block the https certificate. An `AAAA` (IPv6) record at the same name is removed, since it would still send some visitors to the old host. **Email (MX), SPF and every other record are left alone.**
- Before changing anything it checks the change with Hostinger (`validate`) and notes the newest DNS **snapshot**. If a step fails half-way, it restores that snapshot automatically. To undo later: "undo the DNS change" (Baba uses `hostinger_restore_dns` with the snapshot number it reported).
- It only edits DNS that Hostinger actually runs: the domain must use Hostinger's nameservers (`…dns-parking.com`). Otherwise it changes nothing and lists the records to add where the DNS is (it never switches nameservers).
- `hostinger_dns_update` makes other changes (e.g. records an email provider asks for); `hostinger_check_dns` shows whether a change has reached the world.
- `HOSTINGER_API_URL` (optional, normally unset) points Baba at a different Hostinger API address, for tests.
- Troubleshooting: "didn't accept the API token" = expired, deleted or mistyped; DNS changes usually show within minutes to an hour (up to 48 hours where old values were cached), then Vercel issues the https certificate by itself.

### C11. Tasks that carry on with the app closed (2026-12-09)

1. Run, in order, in the Supabase SQL editor: `supabase/migrations/20261209090000_baba_followers.sql`, `20261209100000_full_chat_titles.sql`, `20261209110000_workspace_task_cap_override.sql` (per-workspace cap per conversation in Admin) and `20261209120000_workspace_requests.sql` (new workspaces need an admin's approval).
2. Run `npm run baba:setup` (shorter in-between updates in chats), then deploy.

How it works: the server that started a task keeps following it (running connected tools, recording the cost, sending alerts) after the browser goes away. Every minute the in-app scheduler (and `/api/cron/workflows`, if you call it from outside) looks for running tasks that no server is following and picks them up. The `baba_followers` table holds a 90-second lease per chat, renewed every 30 seconds, so with several servers exactly one follows each task. Without the first SQL file everything still works on a single server (a warning is logged), but with two or more servers a task could be followed twice.

Errors: temporary ones (Claude overloaded or rate-limited, time-outs, dropped connections) are retried automatically from where the task stopped, at most twice per message and only within 30 minutes of the error, so opening an old chat never restarts paid work. Billing errors (no credit) are not retried; the chat explains and offers **Continue**.

### C12. Cost controls and trusted actions (2026-12-10)

1. Run in the Supabase SQL editor: `supabase/migrations/20261210090000_chat_model_picks.sql` (the model picked in Ask Baba follows people across devices) and `20261210100000_trusted_actions.sql` (trusted actions). Both are safe to run more than once. Until they're run, picks stay in each browser and Baba asks before every change, as before.
2. Run `npm run baba:setup` (Baba's Vercel and Hostinger tools mention trusted actions), then deploy.

Notes:
- **Where did it go?** (Task details) reads each agent thread's cost from Claude (`sessions.threads.list`) for every session the chat used, and caches it for 30 seconds. Nothing is stored.
- **Continue in a fresh chat** calls Claude Haiku 5.5 once through the Messages API (low effort, at most 6,000 output tokens). The summary's cost is saved as a task, so it counts towards the daily and monthly limits. The new chat's first message mounts the old chat's files after looking them up again through the person's access to the old chat.
- **Trusted actions** are written only by the server (Row Level Security lets members read them). Only `vercel_deploy` and `cloudflare_deploy` (per project or site) and two Hostinger DNS tools, `hostinger_point_to_vercel` and `hostinger_restore_dns` (per domain, at most a day), can be trusted. Free-form DNS edits (`hostinger_dns_update`) always ask. A trusted step still runs as the person who started the chat, and only if they're an owner or admin. Audit log actions: `trust.created`, `trust.used`, `trust.removed`.

### C13. Websites in one place, waitlist and example projects (2026-12-11)

1. Run `supabase/migrations/20261211090000_websites_and_waitlist.sql` in the Supabase SQL editor. Safe to run more than once. It adds:
   - `vercel_deploys`: every Vercel deploy, redeploy and rollback made through Baba (members can read their workspace's; only the server writes);
   - `waitlist_entries`: the home page waitlist (no client access at all; only the server reads and writes it);
   - `platform_settings.demo_video_url`;
   - a new version of `private.approve_invited`, so an email invited from the waitlist is approved as soon as it's confirmed.
2. Deploy. Then, in **Admin → Settings**, set the **Home page demo video** if you have your own (without one, the home page plays the built-in demo from `public/videos`), and check **Admin → Plans**: the public, active plans are what the home and pricing pages show.

Notes:
- The public pages (home, pricing, examples) are built ahead of time. The plans and settings they show are cached for a minute and refreshed as soon as an admin saves.
- **Redeploy** answers as soon as Vercel accepts the deploy and follows the build in the background (up to 4 minutes). The page keeps asking Vercel every 5 seconds while something builds, and marks unfinished history entries when it sees how they ended. Redeploy and roll back share the per-workspace limit of 30 Vercel deploys an hour.
- Roll back uses Vercel's Instant Rollback (`POST /v1/projects/{id}/rollback/{deployment}`) for an older deploy and promote (`POST /v10/projects/{id}/promote/{deployment}`) for a newer one. After a rollback, Vercel builds new production deploys without making them live; a Redeploy from the page then makes its deploy live.
- The waitlist (`POST /api/waitlist`) allows 5 sign-ups per visitor every 10 minutes and 3 a day per email address (the last quietly, since each sends an email). The hidden `website` field catches bots.
- The example files are in `public/example-files/` and are served with their own Content-Security-Policy (no scripts; framed only by this site; see `next.config.ts`). `robots.txt` keeps search engines on the example pages rather than the raw files.

### C14. Cloudflare (hosting websites and connecting domains) (2026-12-17)

Nothing to set up on the server: deploy, run the migration `20261219090000_cloudflare_trusted_deploys.sql` (for trusted deploys), run `npm run baba:setup` once (so Baba gets the new Cloudflare tools) and start a new chat. Each workspace connects its own Cloudflare account:

1. In Baba, say "put my website on Cloudflare" (or Integrations → **Hosting → Cloudflare**). A secure box appears.
2. At **dash.cloudflare.com/profile/api-tokens** → **Create Token**: name it "Baba" and, under Policies, pick **Edit Cloudflare Workers**. Then **Add new policy** → **Zone policy**, keep **All zones**, open **DNS & Zones** and tick **Edit** for **DNS** and for **Zone**. Leave IP filtering empty (the server's address can change), press **Continue to summary** and check the account and "All zones", then **Create token**. Copy it and paste it into the box, never into the chat. Baba checks it with Cloudflare and stores it encrypted (`integration_credentials`); the AI never sees it. Owners and admins only.
3. If the token can reach several accounts, choose which one Baba uses on the Integrations page. If Baba can't list the account (some token types can't), paste the **Account ID** (on the account's home page in Cloudflare) in the optional box.

What Baba can then do (each **deploy** and **domain change** needs a person's approval):

- **`cloudflare_deploy`**: puts a Baba website (its current published version) on Cloudflare as a Worker with static files, using Cloudflare's direct upload. Only new or changed files are uploaded. The site gets `https://<name>.<account's subdomain>.workers.dev`, clean addresses (`/about`), and the site's own 404 page. Forms keep arriving in Baba. It never replaces a Worker Baba didn't make (or another Baba site) unless the person says so. Limit: 30 deploys an hour per workspace.
- **`cloudflare_add_domain`**: connects a domain (and `www`, unless asked not to) to the site as a Cloudflare **Custom Domain**, which makes the DNS record and the https certificate by itself.
  - The domain must be in the Cloudflare account. If it isn't, Baba explains and, if the person agrees, adds it (`add_to_cloudflare`), lists the records Cloudflare copied over (warning if there's no email/MX record) and gives the two nameservers to set at the registrar. It never changes nameservers itself.
  - If old website records (A, AAAA or CNAME) already sit at the name, it changes nothing and lists them. Only with the person's OK (`replace_existing`) does it delete them, then attach the domain; if attaching fails, it puts them back. **Email (MX), TXT and every other record are left alone.**
- **Roll back** (2026-12-19): `cloudflare_deploy` takes an optional `version` to put an earlier saved version of the website live; leaving it out puts the newest one live. The website's page (**Websites** → the site → **On Cloudflare**) does the same with **Redeploy** and **Roll back to this** / **Make this live** (owners and admins, `POST /api/websites/cloudflare`), and shows the deploy history (the last 20, kept in the connection's settings, failed attempts too) and whether each connected domain answers.
- **Trusted deploys** (2026-12-19): a person can trust deploys of one Cloudflare site (an hour, a day or always), like Vercel. This needs the migration `20261219090000_cloudflare_trusted_deploys.sql` (it widens the `trusted_actions.kind` check to allow `cloudflare_deploy`). Domain changes are never trusted.
- **`cloudflare_add_path`** (2026-12-20): shows a site under a path of a domain in the account (`6wix.com/bb`), leaving the rest of the domain alone. Baba deploys the site's Worker again with the path (a `BABA_PATHS` text binding, and `run_worker_first` for `/bb` and `/bb/*` so page visits reach the Worker), then adds two Worker routes (`6wix.com/bb`, `6wix.com/bb/*`). The Worker takes the path off before finding the file and adds it to the site's links in HTML and CSS. Routes need the host's DNS to go through Cloudflare: with no website records Baba adds the placeholder `AAAA 100::` (proxied); grey-cloud records are only switched to proxied with the person's OK (`proxy_existing`); a route another Worker holds is only replaced with OK (`replace_existing`). Any failure undoes the DNS and route changes. **`cloudflare_remove_path`** deletes the routes (DNS is left as it is). Both need approval and are never trusted. The token needs **Zone → Workers Routes → Edit** (in the "Edit Cloudflare Workers" template).
- `cloudflare_check_domain`, `cloudflare_dns_records` and `cloudflare_status` only read.
- Disconnect: Integrations → Cloudflare → **Disconnect** (sites and domains on Cloudflare stay as they are). Also delete the token in Cloudflare if it's no longer needed.
- `CLOUDFLARE_API_URL` (optional, normally unset) points Baba at a different Cloudflare API address, for tests.
- Audit log actions: `integration.cloudflare_connected`, `integration.cloudflare_deployed`, `integration.cloudflare_domain_added`, `integration.cloudflare_path_added`, `integration.cloudflare_path_removed`, `integration.cloudflare_zone_added`, `integration.cloudflare_disconnected`.
- Troubleshooting: "didn't accept the token" = expired, deleted or mistyped; "doesn't allow" = a permission from step 2 is missing; a new domain stays "pending" until its nameservers point to Cloudflare (usually within an hour, up to a day); the https certificate for a Custom Domain usually works within a few minutes.

### C15. HeyReach (LinkedIn outreach) (2026-12-23; organisation key 2026-12-24; all 106 endpoints, LinkedIn login and voice 2026-12-25)

Nothing to set up on the server: deploy, run `npm run baba:setup` once (so Baba gets the HeyReach tools) and start a new chat. No database change. Each workspace connects its own HeyReach account:

1. In Baba, say "connect HeyReach" (or Integrations → **LinkedIn outreach → HeyReach**). A secure box appears.
2. In HeyReach (app.heyreach.io): **Settings → Integrations → Public API**, create or copy the API key and paste it into the box, never into the chat. Baba checks it with HeyReach (`GET /auth/CheckApiKey`) and stores it encrypted (`integration_credentials`); the AI never sees it. Owners and admins only.

What Baba can then do (code: `src/lib/integrations/heyreach.ts` and `heyreach-api.ts`; tool definitions: `baba/heyreach-tools.mjs`):

- Coverage: every operation in HeyReach's official API description (`https://docs.heyreach.io/openapi.json`, 106). The list is in `tests/fixtures/heyreach-endpoints.txt`, and a unit test checks each one is in `heyreach-api.ts`. If HeyReach adds endpoints, refresh that file from the description and the test shows what's missing.
- **`heyreach_status`** and **`heyreach_read`** only read (no approval): sender accounts and each sender's connection status and proxy (a custom proxy's password is removed before the AI sees it), a LinkedIn voice message (saved into the chat session as an audio file at `/mnt/session/uploads/heyreach/`), proxy countries, campaigns (with their sequence, or every message version in full), campaign leads, a lead's details/tags/campaigns/lists, the inbox (also by time window, with cursor paging) and a conversation, lists and their leads or companies, stats (overall or per campaign), a sender's network and connection checks, webhooks, the people and company blacklists, an email lookup's result, voices, voice usage, a sender's voice, voice clips and the ElevenLabs connection (the ElevenLabs key is never returned).
- **Need a person's approval every time, never trusted:** `heyreach_send_message` (reply in an existing conversation), `heyreach_campaign_build` (create a draft, also as a copy of another campaign, or change settings, steps, schedule and senders of a draft, scheduled or paused campaign, add or remove senders, skip the blacklists), `heyreach_campaign_control` (start, pause, resume), `heyreach_leads` (add to a campaign or list in batches of 100, stop in a campaign, remove from a list, change a lead's custom fields, look up a lead's email), `heyreach_manage` (create lists and tags, tag a lead, mark read or unread, create, change and delete webhooks with plain custom headers, blacklist and unblacklist people and companies), `heyreach_senders` (reconnect a LinkedIn sender or its Sales Navigator / Recruiter login, resync, move it to a proxy country, change inbox sync to `AllTime` or `HeyReachOnly`, remove it; `force` goes as a query parameter), `heyreach_voice` (clone a voice from an audio file in the session's outputs, only with `consent_confirmed: true`; upload a recording as a voice clip; delete a cloned voice; set or remove a sender's voice, one or many; re-sync ElevenLabs). Campaigns with voice notes, or that stop when the lead replies, or that set the blacklist switches, use HeyReach's V2 endpoints (`CreateV2`, `UpdateSequenceV2`).
- **Logging a LinkedIn account in (`heyreach_linkedin_login`, 2026-12-25).** This is a card, not a tool that takes secrets. Baba shows a secure form (owners and admins, HeyReach connected). The form posts to `/api/integrations/heyreach/linkedin`, which calls HeyReach's `Connect` / `ConnectWithCookies`, `SubmitPin`, `GetAccountStatus` and `UpdateProxy`. The LinkedIn password, cookies, PIN and custom proxy password go from the browser to the server and on to HeyReach only. They aren't stored, logged or put in the audit log (it records `integration.heyreach_linkedin_login` with only "password" or "cookies", and `integration.heyreach_own_proxy`). HeyReach must have the "Account Login API" feature turned on for the account; otherwise HeyReach refuses and the form shows its message.
- Audio attachments: the chat now accepts mp3, wav, m4a, ogg, webm, aac and flac (same size limit as other uploads). Baba copies an attachment to its outputs before `heyreach_voice` reads it (HeyReach's limit: 25 MB).
- Before the approval card is shown, `heyreachPrecheck` sends impossible requests back to Baba (missing IDs, sequences HeyReach would refuse, leads without a LinkedIn address, webhooks to anything but a public https address, webhook headers that look like secrets, a proxy code that isn't two letters).
- HeyReach allows 300 requests a minute per key. Reads are retried once on a 429 or 5xx; changes never are. Adding leads uses HeyReach's newer endpoint and falls back to the older one only if HeyReach answers 404.
- `HEYREACH_API_URL` (optional, normally unset) points Baba at a different HeyReach API address, for tests.
- Audit log actions: `integration.heyreach_connected`, `integration.heyreach_disconnected`, `integration.heyreach_org_connected`, `integration.heyreach_org_disconnected`, and one per change (`integration.heyreach_send_message`, `…_campaign_build`, `…_campaign_control`, `…_leads`, `…_manage`, `…_senders`, `…_voice`, `…_org_manage`), `integration.heyreach_linkedin_login`, `integration.heyreach_own_proxy`.

**Organisation (agency) key, optional (2026-12-24).** HeyReach organisations (agencies with several workspaces) have a second, separate key that manages the organisation itself. Say "connect the HeyReach organisation key" (or Integrations → the **HeyReach organisation** card); owners and admins only. The key is made by an organisation admin in HeyReach's organisation (agency) settings; it goes into the secure box, never the chat. Baba checks it by listing workspaces and stores it encrypted as a separate connection (`heyreach_org`). Then, for workspace owners and admins only:

- **`heyreach_org_read`** (no approval): workspaces, users, a user, a workspace's users, LinkedIn senders across workspaces, and a workspace's API keys. API keys are always hidden (only the last 4 characters), in reads and in every answer; a new key is never shown, only what happened to the previous one (`previousKeyStatus`).
- **`heyreach_org_manage`** (approval every time, never trusted): create a workspace, rename it or change its seat limit (HeyReach's API needs both the name and a seat limit of 1 or more, so Baba fills in the one you didn't change; it can't remove a limit), create an API key (the key is never shown in the chat; the person copies it from HeyReach), invite admins, managers or members (members get all 14 permission flags HeyReach expects, true only for the ones asked for; HeyReach returns invitation links and doesn't email them; Baba shows the links), delete a LinkedIn sender, move a sender to another workspace.

What HeyReach's public API still can't do (so Baba can't either): edit a lead's name or company, remove a workspace's seat limit, delete a campaign or a list (pausing stops a campaign), start a conversation with someone new outside a campaign, billing. Baba says where to do these in HeyReach. Baba does not copy HeyReach's private dashboard calls: HeyReach's terms forbid it.
- Troubleshooting: "didn't accept the API key" = deleted or mistyped (Baba asks to reconnect); "LinkedIn login needs fixing" in `heyreach_status` = reconnect it (`heyreach_senders reconnect`) or log it in again with the secure form; the login form saying HeyReach refused = check the plan has the Account Login API feature; "This account is not waiting for a PIN" = LinkedIn didn't ask for a code (check the status instead); "can't be changed while it's active" = pause the campaign first.

### C16. Likes, dislikes and Admin → Feedback (2026-12-27)

1. Run `supabase/migrations/20261226090000_message_feedback.sql` in the Supabase SQL editor. It adds the `message_feedback` table: one row per person per rated message, with the rating, their note, the question and Baba's message (copied from the saved chat by the server), and the admin's status and note.
2. Deploy. No `baba:setup` and no new settings.

Notes:
- People can read only their own rows. Nobody can write from the browser. Writes go through `POST /api/feedback` (limited to 60 a minute per person) and `POST /api/admin/feedback` (platform admins only), using the server's secret key.
- Code: `src/lib/feedback/` (`context.ts` works out the question and message, and `feedback.ts` saves, lists and resolves), `src/components/ask/message-actions.tsx` (the buttons and note box), and `src/app/admin/feedback/page.tsx`.
- Until the SQL is run, the thumbs say feedback can't be saved yet and Admin → Feedback names the file to run. Nothing else is affected.

### C17. Teach Baba, live preview and talk mode (2026-12-28)

1. Run `supabase/migrations/20261227090000_feedback_lessons.sql` in the Supabase SQL editor. It:
   - allows Memory entries with source `feedback`;
   - adds the `baba_lessons` table (Baba-wide lessons; RLS on, and no access from the browser: only the server's secret key reads and writes it);
   - adds `lesson`, `lesson_scope` and `lesson_ref` to `message_feedback`.
2. Deploy. No `baba:setup` and no new settings.

Notes:
- Teach Baba calls Claude Haiku (`claude-haiku-5-5`) with the Anthropic key the server already has: one short request per suggestion. Everything else is in the browser or in the stream that already exists.
- Lessons reach Baba in the first message of each new chat (`withBusinessContext` in `src/lib/baba/conversations.ts`): workspace lessons with the Memory, and enabled Baba-wide lessons (up to about 3,000 characters) under "Lessons from people's feedback on Baba".
- Live preview: the server sends a `site_file` event when Baba, or a specialist, writes or edits an `.html`, `.css`, `.js` or `.svg` file (up to 512 KB). For specialists it follows their thread's event stream while the turn runs (`src/lib/baba/live-site.ts`). The browser builds the page into a sandboxed `srcdoc` frame with its own Content-Security-Policy (`src/lib/live-preview.ts`): no network calls, no forms, no access to the app.
- Talk mode uses the browser's Web Speech API (`src/components/ask/talk-mode.tsx`). No audio reaches the server. A message said in talk mode carries `voice: true`, and the chat route adds a note asking Baba for a short spoken answer.
- Until the SQL is run, Teach Baba says which file to run. Likes, dislikes, the live preview and talk mode work without it.

### C18. Versions to pick, estimates, notices, replay links, team view, look-alike pages (2026-12-29)

1. Run `supabase/migrations/20261229090000_conversation_shares.sql` in the Supabase SQL editor. It adds the `conversation_shares` table (one row per replay link: a random 32-character token, the chat, who made it, when it was stopped, and a view count). RLS is on with no policies, and the browser roles have no access: only the server's secret key reads and writes it.
2. Run `npm run baba:setup`. It adds the `show_choices` custom tool and its rules (`baba/choice-tools.mjs`) and the "look-alike pages" rule to the team.
3. Deploy. No new settings: replay links and HeyReach notices use `SUPABASE_SECRET_KEY`, which is already set.

Notes:
- `show_choices`: Baba saves 2 to 4 versions in `/mnt/session/outputs` and calls the tool; the server checks the files exist (Claude lists a saved file a few seconds after it's saved, so it looks again for up to 20 seconds) and sends a `choices` event. The browser shows images with `?inline=1`, and fetches SVG and HTML as plain text with `?text=1` (SVG/HTML only, up to 2 MB, served as `text/plain` with `nosniff` and `default-src 'none'`). SVGs are drawn as `<img>` (scripts never run) and HTML in a sandboxed frame with its own Content-Security-Policy.
- Estimates: `GET /api/baba/estimate` uses the workspace's finished tasks from the last 180 days (`src/lib/estimate.ts`). No AI call.
- Notices: `GET /api/baba/notices` (`src/lib/notices.ts`). Read-only; viewers get none.
- Replay: `/api/baba/share` (GET, POST, DELETE) and the public page `/replay/[token]`. What's left out is decided in `src/lib/replay.ts` (unit-tested). The page is `noindex` and sends no referrer. An unknown or stopped link shows the not-found page, but with HTTP status 200, because the page streams.
- Team view: the server sends `team_activity` events while specialists work (from the same thread streams the live preview follows).
- Until the SQL is run, **Share replay link** names the file to run. Everything else works without it.

### C19. Access hardening (2026-12-30)

1. Run `supabase/migrations/20261230090000_access_hardening.sql` in the Supabase SQL editor. You can run it again safely. It:
   - tightens the rules for tasks, chat messages, chats, workflows, memory and knowledge files;
   - limits which `workspaces` columns the browser can change;
   - adds the two-step-verification policy to seven newer tables.
2. Run `npm run baba:setup`. It adds the "boundaries" rule to Baba: never copy, re-host or point anything at Baba's own website or app, and never reach another workspace's data.
3. Check `NEXT_PUBLIC_SITE_URL` is the real public address (e.g. `https://app.example.com`). In production the app now refuses requests for any other address, with `421 This address isn't connected to Baba.`
   - `/api/health` still answers on any address, for the load balancer.
   - The `www` twin and Vercel's own addresses are allowed automatically.
   - If the app answers on more addresses, list them, comma-separated, in `APP_HOSTNAMES`.
   - `APP_HOST_CHECK=off` turns the check off. Only use it if a proxy in front can't send the right Host header.
4. Deploy, then open the app on its normal address to check it still loads.

Notes:
- The list of Baba's addresses (`src/lib/app-host.ts`) is also used by the tools. Hosts under `SITES_PUBLIC_DOMAIN` and the `SITES_PREVIEW_URL` host count as customers' sites, not Baba's.
- Server-side requests to addresses that came from a user or Baba go through `publicOnlyAgent` (`src/lib/net/public-only.ts`). It refuses private addresses after DNS, on every connection.


### C20. "Baba is back" emails after maintenance (2026-12-31)

1. Run `supabase/migrations/20261231090000_maintenance_visitors.sql` in the Supabase SQL editor (safe to run again). It adds the list of people who tried to use Baba during maintenance; only the server can read it.
2. Deploy. Nothing else to set: the emails go through the same Gmail sender as the other emails (without it they're skipped and tried again the next time maintenance is turned off).

How it works: a signed-in person who opens Baba (or sends Baba a message) while maintenance mode is on is remembered, and the maintenance screen tells them "We'll email you at … as soon as Baba is back". When an admin turns maintenance off in Admin → Settings, only those people get one "Baba is back" email. Visitors who aren't signed in can't be emailed (Baba doesn't know their address).

### C21. Database updates (2027-01)

Run these in the Supabase SQL editor, in order. Each is safe to run again.
1. `supabase/migrations/20270106090000_file_links_same_workspace.sql`: files can only be linked to chats and tasks in the same workspace.
2. `supabase/migrations/20270107090000_invited_workspaces.sql`: people who sign up through a workspace invite only join that team (no extra unapproved workspace).
3. `supabase/migrations/20270108090000_monthly_reports.sql`: the monthly "What Baba did" email (Settings → Notifications). Until it's run, the switch shows as off, saving it says it couldn't be saved, and the monthly reports are paused (one warning each time the server starts); everything else works.

Admin → System health → **Database updates** lists every update that adds tables and hasn't been run yet, in the order to run them.

Then deploy. No new settings: the monthly report goes through the same Gmail sender and the same 5-minute timer as the daily briefing (or `/api/cron/briefings` when `BABA_SCHEDULER=off`).

### C22. SEO with real numbers (Search Console and Analytics) (2027-01)

1. Run `npm run baba:setup` (adds the six read-only `search_console_*` and `analytics_*` tools and their rules to Baba, and tells Marketing & SEO to build on real numbers).
2. In each Google app's Cloud project (yours, if you set `GOOGLE_CLIENT_ID`, and each workspace's own): APIs & Services → Library → enable **Google Search Console API**, **Google Analytics Admin API** and **Google Analytics Data API**. On the OAuth consent screen, the two new permissions (`webmasters.readonly`, `analytics.readonly`) are "sensitive". An app in Testing mode can use them straight away for its test users. A published app needs Google's verification for them first.
3. Deploy. Nothing to run in the database.

How it works:
- Connecting Google still asks only for Gmail, Drive and Calendar.
- Search Console and Analytics are asked for separately, only when wanted. Baba shows an **Allow Search Console and Analytics** button, or the user picks **Allow SEO data** on Integrations. This signs in again with `include_granted_scopes`, so the account keeps what it already allowed.
- Granted permissions are stored on the connection (`integrations.scopes`). The tools check them before calling Google.
- Code: `src/lib/integrations/google/access.ts` (permissions) and `src/lib/integrations/google/seo-api.ts` (the calls).

### C23. Google Business Profile (2027-01)

1. Run `npm run baba:setup` (adds the eight `business_profile_*` tools and their rules to Baba).
2. Ask Google for access. Google starts every Cloud project at 0 requests a minute for the Business Profile APIs. Whoever owns the Google Cloud project (yours, if you set `GOOGLE_CLIENT_ID`, and each workspace's own) applies once with Google's access request form, linked from https://developers.google.com/my-business/content/prereqs (Google asks for a verified Business Profile that has been active for some time; the page gives the current rules). Approval usually takes a few days. Until then every call gets "quota exceeded"; Baba explains this instead of failing silently.
3. In the same Cloud project: APIs & Services → Library → enable **My Business Account Management API**, **My Business Business Information API**, **Google My Business API** and **Business Profile Performance API**. On the OAuth consent screen, the new permission (`business.manage`) is "sensitive": fine for test users in Testing mode, but a published app needs Google's verification for it.
4. Deploy. Nothing to run in the database.

How it works:
- Asked for separately, like Search Console: Baba shows an **Allow Business Profile** button, or the user picks it on Integrations. Granted permissions are stored on the connection (`integrations.scopes`) and checked before each call.
- Reading reviews, posts, hours and numbers happens straight away. Replying to a review, removing a reply, changing hours and publishing a post each wait for approval, showing exactly what will be public. They are never "trusted actions".
- The daily briefing adds a "Google reviews" section (new reviews in the last 24 hours, first 3 profiles) for the first Google account that has allowed Business Profile.
- Code: `src/lib/integrations/google/business-api.ts`.

### C24. Social media posting: Facebook, Instagram, LinkedIn (2027-01)

1. Run the migration `supabase/migrations/20270109090000_social_posts.sql` (SQL editor, or `supabase db push`). It adds the `social_posts` table: scheduled posts waiting to go out and a record of what went out. Members can read their workspace's rows; only the server writes.
2. Run `npm run baba:setup` (adds the four `social_*` tools and their rules to Baba, and "meta" and "linkedin" to `request_connection`).
3. Deploy. Scheduled posts are sent by the built-in timer, checked every minute. If the timer is off (`BABA_SCHEDULER=off`), call `GET /api/cron/briefings` every 5 minutes or more often: a scheduled post goes out at the first call after its time.
4. Optional: `LINKEDIN_API_VERSION` (YYYYMM, default `202606`). LinkedIn retires each monthly API version after about a year; if posting fails with "no longer accepts API version", set a recent month from LinkedIn's API versioning page and restart.

Each workspace sets up its own apps (no server-wide keys), through the setup card in the chat or on Integrations:
- **Meta** (Facebook and Instagram): an app at developers.facebook.com with the "Manage everything on your Page" use case, plus "Manage messaging & content on Instagram" (Facebook Login setup) for Instagram. Permissions: `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`, `business_management`, `instagram_basic`, `instagram_content_publish`. Redirect URI: `<your address>/api/integrations/oauth/meta/callback`. In Development mode, people with a role on the app can connect Pages they manage without Meta's App Review; anyone else needs App Review (Advanced Access).
- **LinkedIn**: an app at linkedin.com/developers with the products "Sign In with LinkedIn using OpenID Connect" and "Share on LinkedIn" (`openid`, `profile`, `w_member_social`). Posting as a company page also needs the "Community Management API" (`w_organization_social`, `rw_organization_admin`), which LinkedIn reviews. Redirect URI: `<your address>/api/integrations/oauth/linkedin/callback`.

How it works:
- Facebook: the sign-in is swapped for a long-lived one and used once to list the Pages. Each Page is saved as its own connection with its own Page key (these don't expire), with its linked Instagram account. The person's own Facebook sign-in isn't kept. Reconnecting updates the Pages (matched by Page id) without duplicates.
- LinkedIn: the connection stores who signed in (member id) and whether company pages were allowed. LinkedIn sign-ins last 60 days (longer only for apps LinkedIn has given refresh tokens); after that the connection shows "reconnect".
- Every post waits for approval, and the approval card shows exactly what goes out (text, link, photo, account, time). Posts are never "trusted actions". A post approved for a time that passed while the card waited goes out straight away if it's less than 15 minutes late; otherwise it's refused and Baba asks for a new time.
- Scheduled posts are claimed before they are sent, so two servers never send one twice. A post interrupted mid-send (a restart) is marked failed, never re-sent. A failed post notifies the person who scheduled it (bell and push). Nothing is posted while maintenance mode is on; due posts go out once it's off.
- Photos must be public https links. LinkedIn photos are downloaded by the server through the same public-address-only fetch as website import (8 MB at most), then uploaded to LinkedIn. Instagram fetches the photo itself (JPG only).
- Code: `src/lib/integrations/social-api.ts` (the calls), `src/lib/integrations/social.ts` (tools and queue), `src/lib/integrations/oauth-apps.ts` (sign-in).
- Not tried against real Facebook, Instagram or LinkedIn accounts (only fakes). Meta recommends "Facebook Login for Business" for business tools; Baba uses the standard Facebook Login with the permissions above. If Meta's sign-in rejects the permissions for your app type, the error shows on Integrations.

### C25. WhatsApp Business (2027-01)

1. Run the migration `supabase/migrations/20270110090000_whatsapp_messages.sql` (SQL editor, or `supabase db push`). It adds the `whatsapp_messages` table (messages customers sent and messages Baba sent, with delivery status). Only the server reads and writes it.
2. Run `npm run baba:setup` (adds the six `whatsapp_*` tools and their rules to Baba).
3. Deploy. No server-wide keys are needed: each workspace connects its own number.

Each workspace connects through the card in the chat or on Integrations (owners and admins only):
- A Meta app at developers.facebook.com with the WhatsApp product added, and a WhatsApp Business number on the Cloud API.
- The **phone number ID** and **WhatsApp Business account ID** (WhatsApp > API Setup in the app).
- A **permanent access token** from a system user in Meta Business settings (business.facebook.com > Settings > System users), with `whatsapp_business_messaging` and `whatsapp_business_management` and the WhatsApp account assigned. The temporary 24-hour token from API Setup works for a quick try but stops the next day.
- The **app secret** (App settings > Basic). It is used to check that webhook calls really come from Meta.

Baba checks the number with Meta before saving, subscribes the app to the WhatsApp account, and then shows a **Callback URL** (`<your address>/api/whatsapp/webhook/<random id>`) and a **Verify token**. In the Meta app: WhatsApp > Configuration > Webhook > Edit, paste both, then subscribe to the `messages` field. The app must be switched to **Live** for real customers' messages to arrive. The Integrations card shows "Webhook needed" until Meta has checked the address once.

How it works:
- The token and app secret are encrypted the same way as other connections (`INTEGRATIONS_ENCRYPTION_KEY`, or the Supabase secret key if that isn't set) and never shown to Claude or in the chat.
- Webhook calls are refused unless their `X-Hub-Signature-256` matches the app secret. Messages for other phone numbers on the same Meta app are ignored. Each message is saved once, even when Meta sends it twice. If saving fails the webhook answers 500 so Meta tries again. During maintenance it answers 503 and Meta retries later.
- A new message notifies owners and admins (bell and push), at most once every 30 minutes per customer.
- Sending: free text only within 24 hours of the customer's last message; otherwise an approved template. Every send waits for approval showing the exact text (templates are filled in on the card). Sends are never "trusted actions". Viewers can't send.
- Delivery receipts update each message (sent, delivered, read; never backwards). A failed message notifies the person who sent it with WhatsApp's reason in plain words.
- Templates with a photo, video or document header, named values, or buttons that need values aren't supported yet; Baba says so and suggests a text-only template.
- Reconnecting with a new token keeps the same Callback URL and Verify token. Disconnecting stops the webhook (404).
- Code: `src/lib/integrations/whatsapp-api.ts` (the calls and message text), `src/lib/integrations/whatsapp.ts` (connection, webhook, tools), `src/app/api/whatsapp/webhook/[hook]/route.ts`.
- Not tried against a real WhatsApp Business number (only fakes of Meta's API and the stand-in database).

### C26. Online booking (2027-01)

1. Run the migration `supabase/migrations/20270111090000_bookings.sql`. It adds `booking_pages` (one per website: services, hours and rules) and `bookings`, and the `book_slot` function that saves a booking while holding a lock on the page, so two customers can't take the same time. Only the server reads and writes these tables.
2. Run `npm run baba:setup` (adds the four `bookings_*` tools, their rules, and the Website Builder rule for "Book" buttons).
3. Deploy. No new keys are needed:
   - Emails (confirmation, cancellation) use the same email settings as Baba's other emails (`GMAIL_USER`, `GMAIL_APP_PASSWORD`).
   - The calendar uses the workspace's existing Google connection (permission `calendar.events`, already asked for) or Microsoft connection (`Calendars.ReadWrite`, already asked for). A workspace without a calendar can still take bookings from its hours alone.

How it works:
- The booking page is `<your address>/book/<website's address name>`; the cancel link is `/book/<name>/cancel?token=…`. Websites link to it through `__BABA_BOOKING_URL__`, which is filled in when the site is published, like the form address.
- The pages are plain HTML with a strict Content-Security-Policy, aren't indexed by search engines, and send no referrer. They keep working during maintenance, because they are part of customers' own websites (like website forms).
- Limits: page views 60 per address and 600 per page every 10 minutes; booking forms 8 per address every 10 minutes and 100 per page an hour; 3 bookings per email address per page a day; cancel pages 20 per address every 10 minutes. Pressing "Book" twice within 10 minutes gives the same booking, not two.
- Opening the cancel link only asks; the booking is cancelled when the customer presses the button (so email link checkers can't cancel it).
- If the calendar can't be read, the page stops taking bookings and owners and admins are notified at most every 6 hours. Resuming bookings on the website's page clears the warning.
- Cancelling from Baba (tool `bookings_cancel`) always waits for approval and is never a "trusted action". Viewers can see bookings but not change them.
- Code: `src/lib/bookings/` (`slots.ts` free times, `rules.ts` settings, `calendar-api.ts`, `bookings.ts` booking and the Baba tools, `public-pages.ts` and `page-html.ts` the pages), `src/app/book/[slug]/route.ts`, `src/app/book/[slug]/cancel/route.ts`, `src/components/sites/bookings-panel.tsx`.
- Not tried against a real Google or Microsoft calendar (only fakes of both APIs, the stand-in database and a real Postgres for the database function).

### C27. Checking the real preview link (2027-01)

1. Run `npm run baba:setup` (new instructions for Baba, the Website Builder and the QA Reviewer, and the updated QA tools).
2. Deploy. Nothing to set and nothing to run in the database.

How it works:
- After every `site_publish_preview` and `site_restore_version`, Baba's server waits for the CloudFront refresh to finish (up to 90 seconds), then opens the real preview link in the same hidden Chromium the site import uses (`apk add chromium` in the Docker image; `CHROMIUM_PATH` outside Docker). One browser at a time for the whole server, at most 100 seconds per check.
- It opens up to 8 pages at 1366×900, the home page at 390×844 as a phone, and clicks the home page's first link to another checked page. It reports pages that don't answer 200, turn into Next.js's error screen, go blank, have script errors, miss the site's own scripts or styles, or a link that does nothing.
- Only the site's own address and public addresses are loaded (private addresses are refused). Video, sockets and event streams aren't loaded.
- A broken result is returned to Baba as a tool error ("NOT WORKING ... Don't give this link to the user yet") and logged as a warning on Admin → Errors. When Chromium isn't installed, the check says it couldn't run and doesn't block the link.
- The **Restore** button on the website's page doesn't run the check (only Baba's tool does).
- Old hashed build files (`_next/static`, `_expo/static`) are kept when a site is published again; the bucket's lifecycle rule removes them 30 days after upload.
- The QA Reviewer's local server (`baba/qa-tools/serve_out.py`) sends the same Content-Security-Policy as the preview (`infra/aws/sites.tf`), and a unit test keeps the two the same.
- Code: `src/lib/sites/live-check-core.ts` (what counts as broken, the text), `src/lib/sites/live-check.ts` (the browser), `src/lib/sites/sites.ts`, `src/lib/sites/aws-preview.ts` (`waitForPreviewRefresh`).
- Tried against a stand-in for S3 and CloudFront (real Next.js 16 exports, the real security rules and page router). Not yet tried against real CloudFront or with the Docker image's Chromium.

### C28. Deploy reminder, daily website checks, form tests and the self-test (2027-01)

1. Run the migration `supabase/migrations/20270113090000_site_link_checks.sql` in the Supabase SQL editor. It adds `site_link_checks` (the last check of each website address; only the server reads and writes it). Until it's run, the daily checks are paused (one warning each time the server starts) and everything else works.
2. Run `npm run baba:setup` (Baba's website instructions now mention the test message sent through each form).
3. Deploy. No new settings.

**Deploy reminder.** Once an hour the server checks for database updates that haven't been run and whether the agents on Claude have this version's instructions. If something is left, platform admins get a bell, phone and email note "After the deploy: N step(s) left" with the exact steps (database updates first, in order, then `npm run baba:setup`). It repeats once a day while nothing changes, at once when something changes, and sends one "Deploy all set" note when everything is done. If Claude can't be asked, nothing is sent. Each note is kept in the audit log (`platform.deploy_notice`). Code: `src/lib/platform/deploy-check-core.ts`, `deploy-check.ts`.

**Daily website checks.** Once an hour the server opens up to 4 website addresses that weren't checked in the last 23 hours (never-checked first, then the oldest), in the same hidden Chromium as the check after publishing. Each website's addresses are: the preview (while it hasn't expired), the live link, its own domain (once it's live) and its Vercel and Cloudflare addresses. A checked address is "claimed" first, so two servers never open the same one; a claim older than 15 minutes is taken over. When an address goes from working to not working, the workspace's owners and admins get a bell, phone and email note with the first problems and what to ask Baba; when it works again they get one "works again" note. Smaller problems don't send anything. The website's page shows the last check of each address. Publishing and restoring save their own check, so the daily check doesn't repeat it that day. When Chromium isn't installed, nothing is checked. Code: `src/lib/sites/link-watch-core.ts`, `link-watch.ts`, `src/components/sites/link-checks-card.tsx`.

**Form tests.** When the server opens a website (after publishing, restoring and every day), it fills in and sends up to 3 of the site's forms that post to Baba's form address, one per form name. The request carries a header `x-baba-site-check` with a token signed with a key made from `SUPABASE_SECRET_KEY`, for that website only and valid for 10 minutes. The form address then skips its limits, saves the message marked `_site_check`, deletes it straight away and notifies nobody. It reports a form that posts nowhere, isn't connected to Baba, goes to a missing or crashing page, or is refused. Code: `src/lib/sites/site-check-token.ts`, `src/app/api/forms/[slug]/route.ts`.

**Self-test.** Admin → System health → **Run self-test** (`POST /api/admin/self-test`, platform admins only, one at a time, up to 3 minutes per check). It checks: the database and its updates; Claude and the agents' instructions; email (sends you a test email); phone notifications (sends to your own devices); Stripe (reads the balance, changes nothing); the server's browser; publishing (publishes a 3-page test website in your current workspace through the same code as Baba, opens it like a visitor with one test message through its form, then deletes it); and connections in any workspace that need reconnecting (only read). Each run is kept in the audit log (`platform.self_test`). Code: `src/lib/platform/self-test-core.ts`, `self-test.ts`, `src/components/admin/self-test.tsx`.

Tried against the stand-in database with the real app and real Chromium (publish, open, form message, delete; daily checks over several days). Not yet tried with real CloudFront, real Vercel or Cloudflare addresses, the Docker image's Chromium, real Gmail, push or Stripe. Websites on a path of someone else's domain (for example `6wix.com/bb`) aren't checked daily yet.

### C29. Website visitor counts and admin support access (2027-01)

1. Run the migrations in the Supabase SQL editor, in this order:
   - `supabase/migrations/20270114090000_site_visits.sql`: `site_visit_days` (counts per website, day, page and source) and `site_visitors` (who was already counted today: a daily-changing hash, kept two days), and the function `record_site_visit` (server only).
   - `supabase/migrations/20270115090000_support_access.sql`: `support_access` (which platform admin joined which workspace as Baba support, until when; server only) and the column `conversation_items.by_support` with the trigger that sets it.
   Until they're run, visitor counts and support access are switched off (one warning each time the server starts) and everything else works.
2. Deploy. No new settings and no `npm run baba:setup`.

**Visitor counts.** Every published page (preview, live, Vercel and Cloudflare copies) gets a tiny inline script plus a `<noscript>` image that loads `/api/visits/<site>?p=<page>&r=<referring site>`. The answer is always a 1×1 GIF that is never cached. No cookies are set, and the internet address is only used, together with the browser name, the website and the date, in a keyed hash that changes every day (so a visitor is counted once a day and can't be followed from one day to the next). Robots, headless browsers and Baba's own daily checks aren't counted. At most 120 page views a minute per address per website and 3000 a minute per website. Visitor ids older than yesterday and counts older than 400 days are deleted hourly. Websites already published start counting the next time they're published. Code: `src/lib/sites/visits-core.ts`, `visits.ts`, `src/app/api/visits/[slug]/route.ts`, `src/components/sites/visitors-card.tsx`.

**Admin support access.** Admin → Workspaces → a workspace (or one of its chats) → **Join to use its chats** (`POST /api/admin/workspaces/<id>/support`, platform admins only). It adds the admin as an ordinary **member** of that workspace for 24 hours, tells its owners (bell and email), and writes `admin.support_joined` to the workspace's own audit log. The admin then uses the normal chat screen. A banner shows while they're in, with **Leave** (`admin.support_left`). Each chat message written by someone with running support access is marked `by_support` by a database trigger. The app can't set, clear or fake the mark, and the chat shows **Baba support** on those messages. Expired access is removed hourly. An admin who was already a real member is never removed. Code: `src/lib/platform/support-access-core.ts`, `support-access.ts`, `src/components/admin/support-access.tsx`, `src/components/layout/support-banner.tsx`.

Both were tried in a browser with the real app on the stand-in database (laptop and phone). The migrations' database rules were tested on a real PostgreSQL. Not yet tried on a real published website or with a real Baba reply to a support message.

### C30. Models per chat and per agent (2027-01)

1. Run `supabase/migrations/20270116090000_chat_agent_models.sql` in the Supabase SQL editor: columns `conversations.agent_models`, `chat_model`, `team_key`, and the table `agent_team_copies` (server only). Until it's run, a chat's model applies to Baba only, as before (one warning in the server log).
2. Deploy. No new settings.

How it works: Managed Agents can only override the top-level agent's model per session, not its team's. So for a chat whose models differ from the admin's, the server copies each specialist onto the chosen model (`agent:<key>:<model>:<effort>`) and copies Baba with a team pointing at those copies (`team:<choice>:<hash>`), stores them in `agent_team_copies`, and starts the chat's session on that copy. A copy is updated in place when its source agent's version or the choice changes. When a person changes a model, the chat's next message moves to a new session (files and a summary carry over, as with a model switch). Code: `src/lib/baba/agent-models-core.ts`, `agent-models.ts`, `model-teams-core.ts`, `model-teams.ts`, `src/app/api/baba/agent-models/route.ts`, `src/components/ask/agent-models.tsx`.

Tried in a browser with the real app on the stand-in database (laptop and phone); the migration was tested on a real PostgreSQL. Not yet tried with real agent copies on Claude.

### C31. Sharing connections between workspaces (2027-01)

1. Run `supabase/migrations/20270117090000_integration_shares.sql` in the Supabase SQL editor: table `integration_shares` (server only), columns `integrations.shared_from`, `share_id`, `share_access`, triggers that keep shared links without a login, copy name and status changes from the original, and end the share when a link is removed, and the function `accept_integration_share` (service role only). Until it's run, Integrations shows a notice in **Shared connections** and nothing else changes.
2. Deploy. No new settings. Emails use the existing email setup.

How it works: every place that reads a login goes through `credentialSource()` (`src/lib/integrations/sharing.ts`), which for a shared link returns the original's id and workspace. Read-only is decided per tool call: Baba's tools run inside `withConnectionUse("read"|"write")` (a tool that needs approval counts as a change); anything without a setting counts as a change, so it's refused on a read-only link. Code: `src/lib/integrations/sharing-core.ts`, `sharing.ts`, `src/app/api/integrations/shares/route.ts`, `src/components/integrations/shared-connections.tsx`.

Tried in a browser with the real app on the stand-in database (laptop and phone); the migration was tested on a real PostgreSQL. Not yet tried with a real Google or other sign-in refreshing through a shared link.

### C32. Exact website copies (2027-01)

1. Deploy. No database update and no new settings. The server needs Chromium (the Docker image installs it; `CHROMIUM_PATH` overrides where it is). Without it, the tool says so and Baba falls back to website import.
2. Run `npm run baba:setup` in the Codespace: Baba gets the `website_replicate` tool, and Baba, the Website Builder and the QA Reviewer get the instructions for exact copies.

How it works: `src/lib/site-import/replica.ts` drives the browser (puppeteer-core), `replica-page.ts` is the script that runs inside each page to turn it into a still copy, and `replica-core.ts` holds the parts without a browser (file names, relative links, style sheet rewriting, spotting sign-in and payment forms). The zip has `site/` (plain HTML, published as it is), `screenshots/` of the original and `README.md`.

Tested with a local test website in a real Chromium (the copy's screenshot is identical to the original's, pixel for pixel). Not yet tried with real Claude agents or on real public websites.

### C33. Continue amounts, automatic top-up and chat retention (2027-01)

1. Run `supabase/migrations/20270118090000_workspace_controls.sql` in the Supabase SQL editor. Safe to run more than once. It adds `workspace_controls` (one row per workspace: the automatic top-up allowance, and how long chats are kept) `chat_cap_raises` (every raise of a chat's cap: Continue or automatic) `task_templates` (requests saved as team templates, `/api/templates`) and `message_comments` (comments on Baba's messages, `/api/baba/comments`; sent to Baba with the next message). Only Baba's server reads and writes them (Row Level Security on, no policies). Until it's run, the top-up field in Settings is greyed out with a note, Continue works as before and Admin → System health lists the update.
2. Deploy. No new settings.

How it works: `src/lib/baba/auto-topup.ts` works out each top-up (the chat's own cap, never past the allowance left this month or the monthly limit), `src/lib/baba/workspace-controls.ts` reads and saves the settings and raises the cap, and `runTurn` (`stream-turn.ts`) calls it through `onBudgetReached` when a chat reaches its cap just now (never for an old pause found while catching up). Tested against a fake Claude; not yet tried on a real chat.

Chat retention: `src/lib/baba/retention-job.ts` (`pruneOldChats`) runs hourly on the built-in timer and deletes up to 200 chats per workspace per run whose last activity is older than the workspace's setting (`retention_days`, 30–3650, null keeps all), skipping chats with a running task or one waiting for an OK. Deleting a chat removes its messages, steps and shares (as when a person deletes it); tasks, files and websites keep their rows. With an external scheduler (`BABA_SCHEDULER=off`), `GET /api/cron/briefings` runs it too.

### C34. n8n automations (2027-01)

Run `supabase/migrations/20270119090000_automation_extras.sql` in the Supabase SQL editor (it adds `n8n_workflow_versions`, the copies kept before each change, restore or delete, `site_n8n_forms`, websites whose form messages also go to an n8n workflow, and `site_review_links` / `site_review_comments`, the client review links and what clients wrote, and `site_scheduled_updates`, website changes set for a later date, and `action_undos`, how to put back each approved step for 7 days; safe to run more than once). Scheduled website changes run from the same minute check as scheduled workflows (the in-app scheduler, or `/api/cron/workflows` if you use an outside scheduler), so nothing new to set up. Client review pages (`/review/<token>`) show the preview in a frame: previews on AWS already allow Baba's address to frame them (infrastructure/terraform/sites.tf), so nothing changes there. No new settings. Deploy, run `npm run baba:setup` once (so Baba gets the n8n tools) and start a new chat. Each workspace connects its own n8n (n8n Cloud or self-hosted, version 1.x or later, reachable on a public https address):

1. In Baba, say "connect n8n" (or Integrations → **Automations → n8n**). Owners and admins only.
2. In n8n: **Settings → n8n API → Create an API key**. Copy the key into the secure box with the n8n address. Baba checks both by listing workflows (`GET /api/v1/workflows`) and stores the key encrypted (`integration_credentials`); the address is kept in `integrations.config`. The AI never sees the key.

How it works:
- `src/lib/integrations/n8n-api.ts` talks to n8n's public API (`X-N8N-API-KEY`): workflows, `/publish` and `/unpublish` (falling back to `/activate` and `/deactivate` on older n8n), `/run`, executions, credentials (schema, create, test, delete). The node list comes from the instance's `/types/nodes.json` and is cached for 30 minutes.
- `src/lib/integrations/n8n-workflow.ts` checks a workflow before saving (unknown node types and versions, missing logins, links to steps that don't exist, duplicate names, no trigger) and turns runs into a step-by-step summary.
- `src/lib/integrations/n8n-test.ts` runs a test: one run per branch end with the sample data as the trigger's output. On an n8n without the run API, it saves a temporary copy whose trigger is a test webhook, switches it on, calls it, reads the run, then switches it off and deletes it.
- Baba's tools: `n8n_status`, `n8n_nodes`, `n8n_read`, `n8n_check` (no approval); `n8n_save`, `n8n_test`, `n8n_publish`, `n8n_delete` (approval every time, viewers refused, audit-logged as `integration.n8n_*`). Cards: `n8n_connect` (the key box) and `n8n_credential_request` (the app-login form, posting to `/api/integrations/n8n/credentials`; members and up).
- Broken automations: `n8nFailures` (`n8n.ts`, rules in `n8n-watch.ts`) lists switched-on workflows whose latest non-test run failed, cached 5 minutes per workspace. Used by `GET /api/baba/notices` (kind `n8n_failed`, 8-second limit) and the daily briefing (`n8n automations` part). The tool `n8n_read what: "failures"` reads it uncached.
- Changes and undo: `n8n-changes.ts` lists what a save or restore changes (shown on the approval card by `n8nApprovalText`) and explains a workflow (`n8n_read what: "explain"`). `n8n_save` with a workflow_id, `n8n_delete` and `n8n_versions restore` keep a copy first in `n8n_workflow_versions` (newest 30 per workflow). Without the table they still work and say no copy was kept.
- Safe tests (`n8n_test safe: true`): `n8n-safe.ts` makes a copy named `[Baba safe test] …` whose sending steps are Edit Fields stand-ins (same names and links, no logins, no error workflow); `n8n-test.ts` runs it and always deletes it. Each safe test briefly creates and deletes one workflow in n8n (two on older n8n).
- Website forms: `n8n_site_form` (`n8n-site-forms.ts`, checks in `n8n-forms.ts`) links a site to a workflow's switched-on POST webhook. `/api/forms/<slug>` then calls `forwardFormToN8n` (`n8n-form-forward.ts`) in `after()` for each saved real message: a 10-second POST to `<n8n>/webhook/<path>` through the public-only client; the result is kept on the link and owners/admins get one in-app notice when it starts failing.
- Ideas: `n8n-ideas.ts` (automation ideas for connected tools and ready-made starters) feeds the new-chat suggestions and the Automations section.
- Calls to n8n go only to public internet addresses (checked after DNS). For a local test n8n, `N8N_ALLOW_PRIVATE=1` lifts that outside production only.
- An API key limited to some scopes may be refused some calls (n8n answers 403); Baba then says which permission is missing. Listing credentials needs an owner's or admin's key; without it, Baba asks which logins exist.

### C35. GitHub (2027-01)

No database update and no new required settings. Deploy, run `npm run baba:setup` once (so Baba gets the GitHub tools) and start a new chat. Each workspace connects its own GitHub account:

1. In Baba, say "connect GitHub" (or Integrations → **Code → GitHub**). Owners and admins only.
2. On GitHub, make a **classic token** with the `repo` scope (the link in the box opens the form with it ticked) or a **fine-grained token** for chosen repositories with Contents, Issues and Pull requests (and Administration, to make new repositories) set to "Read and write". Paste it into the secure box. Baba checks it with `GET /user`, refuses a classic token without `repo` or `public_repo`, saves the account's organisations, and stores the token encrypted (`integration_credentials`); the AI never sees it. Audit: `integration.github_connected`.

How it works:
- `src/lib/integrations/github-api.ts` talks to GitHub's REST API (repositories, contents, git trees and commits for pushes, branches, issues, pull requests, merges, releases, compare, zipball). `src/lib/integrations/github.ts` runs Baba's tools; names, labels and approval texts are in `github-tools.ts`.
- Tools: `github_status`, `github_repos`, `github_files`, `github_activity` (no approval; what they read is treated as outside content, not instructions); `github_create_repo`, `github_push`, `github_restore_commit`, `github_branch`, `github_issue`, `github_pull_request`, `github_release` and `vercel_from_github` (approval every time). Card: `github_connect`.
- Pushes make one commit through the git data API (blobs, tree, commit, ref update). Dependencies, build output and `.env` files are left out. Results name the previous commit so Undo (`undo-plan.ts`) can put the branch back with `github_restore_commit`.
- `vercel_from_github` uses Vercel's git endpoints (`POST /v11/projects` with `gitRepository`, `POST /v9/projects/{id}/link`, `POST /v13/deployments` with `gitSource`). If Vercel answers 400/403/404/409/422 (usually its GitHub app isn't installed on the repository), it downloads the repository zip from GitHub and deploys the files instead. Either way the code is checked first: files that would send a domain to Baba's own address are refused (`fileAimingAtBaba` with `siteLinks`, which allows a Baba website's `/api/forms/<slug>` and `/book/<slug>` links but never in `vercel.json` or other routing files).
- `GITHUB_API_URL` (optional, normally unset) points Baba at a different GitHub API address, for tests or GitHub Enterprise Server (`https://<host>/api/v3`).

### C36. Weekly admin report (2027-01)

Run `supabase/migrations/20270120090000_admin_weekly_reports.sql` in the Supabase SQL editor (it adds `admin_weekly_reports`, each platform administrator's on/off setting and the last Monday their report went out; safe to run more than once). Every platform administrator then gets one email each Monday from 08:00 in their own time zone with last week's errors, stuck chats, AI spending (with the top five workspaces) and new people waiting for approval, each with a link to the Admin page. It replaces the old email per error. It runs on the same 5-minute timer as the weekly digest (the in-app scheduler, or `/api/cron/briefings` if you use an outside scheduler). Needs email set up (`GMAIL_USER`, `GMAIL_APP_PASSWORD`). Each administrator can turn theirs off, or send one now, in **Admin → System health → Weekly admin report**. Code: `src/lib/platform/admin-weekly.ts`, `admin-weekly-summary.ts`.

### C37. Spending guard (2027-01)

Run `supabase/migrations/20270121090000_spend_guards.sql` in the Supabase SQL editor (it adds `spend_guards`, each workspace's guard setting, when it was last resumed and when its owners were last told; safe to run more than once). Until then the guard stays off. After it, every chat message, workflow run, custom agent and automatic top-up first checks the last hour's AI spending (tasks count in the hour they started): at 5 times the workspace's usual hour (its average over the last 7 days), and never below $10, new work is refused with a "Paused by the spending guard" message until an owner or admin presses **Resume** in Settings → AI & spending, or the hour's spending drops. Owners and admins get a bell notice and an email once per pause; platform admins get a bell notice. Each workspace can choose a fixed amount an hour or turn it off. Work already running carries on under its own cap per conversation. Code: `src/lib/baba/spend-guard.ts`, `spend-guard-core.ts`.

### C38. Weekly SEO watch (2027-01)

Run `supabase/migrations/20270122090000_seo_watch.sql` in the Supabase SQL editor (it adds `seo_watch`: whether each workspace gets the weekly SEO email, the Monday it last went out and last week's problem list, to say what's new and fixed; safe to run more than once). Until then the website page's **SEO check** still works, but no weekly emails go out (one warning in the log). After it, every Monday from 08:00 in the time zone of each workspace's first owner, workspaces with a website get a bell notice and an email to their owners and admins, from the built-in timer or `GET /api/cron/briefings` (its answer now has `seoWatch`). Google Search Console numbers are included when the workspace's Google account has Search Console access (up to 3 properties; numbers end 4 days ago because Google's settle late). No AI. Code: `src/lib/seo/seo-watch.ts`, `seo-watch-core.ts`.

### C39. Public status page (2027-01)

Run `supabase/migrations/20270123090000_status_page.sql` in the Supabase SQL editor (it adds `status_notices`, notices platform admins post, and `status_days`, one row a day for the database and AI work with how many of the 5-minute checks passed; safe to run more than once). Until then `/status` still shows the live checks, without notices or history (one warning in the log). The check runs on the built-in timer, or with each call to `GET /api/cron/briefings` (its answer now has `statusChecked`); it is skipped if the last one was under 5 minutes ago on that server. `/status` and `/api/status` need no sign-in and keep working during maintenance. Point an outside uptime monitor at `/api/health` as before; `/status` is for people. Code: `src/lib/platform/status.ts`, `status-core.ts`.

### C40. One-click backup check (2027-01)

Run `supabase/migrations/20270124090000_backup_checks.sql` in the Supabase SQL editor (it adds `backup_checks`: each run of the check with how many rows the main tables had, and each restore test an admin noted; safe to run more than once). Then **Admin → System health → Backups → Check backups** looks at, and only reads:
- **Supabase's backups:** needs a Supabase access token on the server as `SUPABASE_ACCESS_TOKEN` (Supabase → Account → Access Tokens; put it in the secrets store with the other keys, never in chat or git). Without it, or with a database not on `<ref>.supabase.co`, this line is grey. Passes with Point-in-Time Recovery on, or a finished daily backup from the last 36 hours; fails with none (the Free plan has none) or an older one.
- **Amount of data:** rows in `workspaces`, `platform_accounts`, `conversations`, `tasks`, `memory_entries`, `sites`, `integrations` and `workflows`; fails if any has more than 10% (and at least 5 rows) fewer than at the last check.
- **Encryption key:** tries the key on the 25 newest saved connection secrets, and says whether `INTEGRATIONS_ENCRYPTION_KEY` is set (without it the key comes from `SUPABASE_SECRET_KEY`, so changing that disconnects every connection).
- **Website files:** the `sites` Storage bucket can be read (not part of Supabase's database backups).
- **Live websites:** with the AWS setup, versioning is on for `SITES_S3_BUCKET` (the server's AWS role needs `s3:GetBucketVersioning` on that bucket: run `terraform apply` once to add it, or add it by hand).
- **Restore test:** one was noted with **I tested a restore** in the last 92 days (see `docs/BACKUP_AND_RECOVERY.md`).
Results are saved and shown when the page opens; audit log `platform.backup_check`, `platform.restore_drill`. Code: `src/lib/platform/backup-check.ts`, `backup-check-core.ts`.

### C41. Pay as you go through Stripe (2027-01)

Optional: charge workspaces for their AI use on top of a plan's price, on the same Stripe invoices.
1. Run `supabase/migrations/20270125090000_usage_billing.sql` in the Supabase SQL editor (it adds a margin and an included amount to plans, the billing period start and the pay-as-you-go item to `workspace_billing`, and `usage_reports`, each amount sent to Stripe; safe to run more than once). Until it's run, billing works as before and pay as you go stays off.
2. In Stripe: **Billing → Meters → Create meter**, event name `baba_usage_cents`, aggregation **Sum** (value key `value`, customer key `stripe_customer_id`). Then **Product catalog → Add product** (for example "AI use") with a **usage-based** price of **$0.01 per unit** on that meter, in the same currency as your plans. 1 unit = 1 cent charged.
3. On the server set `STRIPE_USAGE_PRICE_ID` to that price's ID (and `STRIPE_USAGE_EVENT` only if you named the meter's event differently), next to `STRIPE_SECRET_KEY`. Keys go in the secrets store, never in chat or git.
4. In **Admin → Plans**, give each plan that should charge for use a **margin on AI use (%)** and, if you like, **AI use included each period (USD)**. Empty margin = no pay as you go on that plan.

Charge for a billing period = (AI cost at list prices − the included amount) × (1 + margin), rounded down to whole cents. New checkouts get the pay-as-you-go price as a second item; existing subscriptions get it added (no proration) the first time usage is sent. Every 5 minutes (built-in timer, or `GET /api/cron/briefings`, whose answer now has `usageSent` and `usageFailed`) Baba sends each paying workspace's increase since the last report to the meter, with an id made from the workspace, the period and the amount already sent, so a retry or a second server is counted once by Stripe. A step Stripe didn't take stays pending (with the error) and goes again next time with the same id. When a period ends, usage from its last minutes is still sent for 50 minutes, dated inside that period (Stripe keeps the invoice open about an hour). Customers see the running charge on **Usage & billing**; spending limits still apply. Note: Stripe's customer portal may not offer **Switch plan** for subscriptions with two items; change those in the Stripe dashboard. Code: `src/lib/billing/usage-billing.ts`, `usage-billing-core.ts`.

### C42. Two-person approval (2027-01)

Optional, per workspace. Run `supabase/migrations/20270126090000_two_person_approval.sql` in the Supabase SQL editor (it adds `two_person` to `workspace_controls`, and `requested_by` and `second_person` to `tool_approvals`; safe to run more than once). Until it's run the setting in **Settings → Workspace** is greyed out and approvals work as before. No new settings, keys or cost. Code: `src/lib/baba/two-person.ts`, `two-person-core.ts`.

## Health and monitoring

- `GET /api/health` returns 200 when the app and database answer (used by the load balancer and the Docker health check), with the running `version` (the commit it was built from).
- Server errors are logged as one JSON line each (`"level":"error"`); CloudWatch counts them and alarms above 10 in 5 minutes. Set `ALERT_WEBHOOK_URL` (e.g. a Slack incoming webhook) to get a message for each error.
- Errors (no emails): every server error, browser error, error or warning the app catches and logs, refused database write from a page, failed Baba task, and problem inside a task that carried on (a tool or website the agent couldn't use, a specialist's failed step, an error Claude reported) is recorded in **Admin → Errors** with what happened, the page, the user and workspace, the browser, the time, the app version and the stack trace. Repeats are grouped with a count. Errors are not emailed (there were too many); check Admin → Errors. `ERROR_ALERTS=off` stops recording, `=on` also records in development. Secrets in addresses and messages are hidden. Code: `src/lib/monitoring/`, `src/instrumentation.ts`, `src/instrumentation-client.ts`, `/api/errors`.
- Admin → System health shows the state of every dependency, and which version is live (see C3).

## Load testing

```bash
npm run test:load -- https://app.example.com 20 30
```

Hits public pages and the health check (never the AI, which would cost money). Measured on a small dev container: about 620 requests/second at 20 concurrent users, p99 59 ms, no errors.
