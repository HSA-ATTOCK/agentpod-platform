# Implementation status

The product measured against the Master PRD ("Project Nexus"). Updated 14 Dec 2026.

**Statuses**
- **VERIFIED**: built and tested end to end (browser tests against the real database, or unit/database tests).
- **IMPLEMENTED**: built, typechecks, lints and builds, but not run against the live outside service from the development container, because that needs your keys or accounts.
- **PARTIAL**: part of the requirement is done (the note says what's missing).
- **NOT_STARTED**: not built.

Everything marked IMPLEMENTED turns on when its settings are added (see `.env.example` and `docs/DEPLOYMENT_GUIDE.md`).

## Architecture decisions

| PRD suggestion | What we use | Why |
|---|---|---|
| Python FastAPI backend | Next.js 16 route handlers (TypeScript) | One codebase; a modular monolith, as the PRD recommends. |
| LangGraph orchestration | Claude Managed Agents (multi-agent sessions) | Hosted, sandboxed execution per conversation with spending caps; no agent servers to run. |
| Postgres on RDS + custom auth | Supabase (Postgres, Auth, Storage, pgvector) | Row Level Security on every table, MFA, email verification. |
| Provider-independent model gateway | `src/lib/ai/gateway.ts`: Anthropic, OpenAI, Google Gemini (retries, backoff, fallback models, admin-set prices) | Baba and its built-in specialists run on Claude Managed Agents (Claude models only: Opus/Sonnet/Haiku per agent). Custom agents can run on any allowed provider. Embeddings: OpenAI or Voyage. |
| Celery/Redis queues | The workflow scheduler claims each slot in the database; Claude runs the work | Never runs a slot twice; no separate queue to operate. No dead-letter queue. |
| AWS (ECS, S3, CloudFront, Secrets Manager, CloudWatch) | Terraform in `infrastructure/terraform` | Validated with `terraform validate`; not applied (no AWS account here). |

## Status by area

### Accounts and administration (PRD §3, §15)
| Feature | Status |
|---|---|
| Registration, email verification, password reset, two-step verification | VERIFIED |
| Approval workflow, enforced by the database (pending users get no data) | VERIFIED |
| Waiting screen; admin notified; approve/reject/suspend emails | VERIFIED (screen, database rules); IMPLEMENTED (emails) |
| Master admin bootstrap (`npm run admin:bootstrap`) | IMPLEMENTED |
| Admin area: overview, registrations, users, workspaces, agents (on/off + model), plans, usage & costs, audit log, system health, settings | IMPLEMENTED (non-admins blocked: VERIFIED) |
| Workspaces, invitations, roles (owner/admin/member/viewer) | VERIFIED |
| Maintenance mode, announcement banner | IMPLEMENTED |

### Chat and tasks (PRD §4, §8)
| Feature | Status |
|---|---|
| Streaming chat, attachments, file deliverables, approvals, progress, background tasks | VERIFIED |
| Plan first for complex work, QA before delivery | IMPLEMENTED (Baba's instructions) |
| Search inside messages; edit and retry the last message | VERIFIED |
| Task statuses, cost per task, Activity | VERIFIED |
| Voice input (dictation in the chat box) | VERIFIED |
| Getting-started checklist; one-click task ideas matched to connected tools | VERIFIED (browser-tested) |
| Daily briefing (on/off and hour in Settings; bell + email) | PARTIAL: settings screen, scheduling and time-zone logic tested; sending needs SUPABASE_SECRET_KEY, not tried here |
| Monthly "What Baba did" email (on/off in Settings → Notifications; 1st of the month, 08:00 local) | PARTIAL: when it's due (time zones, a missed 1st), the month's wording and the email are unit-tested; sending needs `20270108090000_monthly_reports.sql`, SUPABASE_SECRET_KEY and Gmail, not tried here |
| Cost by agent and sub-task ("Where did it go?") | VERIFIED against a stand-in for Claude's API; not yet tried on a real chat |
| Continue in a fresh chat (Haiku summary, files carried over) | VERIFIED against a stand-in for Claude's API (summary request, new chat, first message with summary and files); the real Haiku summary not tried here |
| Model picks kept on the server (follow you across devices) | VERIFIED with the mock database; needs `20261210090000_chat_model_picks.sql` |
| Trusted actions (deploys of one project, DNS of one domain) | VERIFIED: card, Settings list, change log, trusted run and refusal for members, against stand-ins; not yet tried on real Vercel/Hostinger. Needs `20261210100000_trusted_actions.sql` |
| Voice output | NOT_STARTED (PRD: future release) |

### Agents (PRD §5, §6, §28)
| Feature | Status |
|---|---|
| Baba plus 14 specialists: Research Analyst, Writer, Data Analyst, QA Reviewer, Website Builder, Mobile App Builder, UI/UX Designer, Marketing & SEO, Finance Analyst, Sales & Outreach, Customer Support, Legal & Policy Drafter, Social Media Manager, HR & Recruiting (the last five are new and not yet tried on real tasks) | IMPLEMENTED |
| Agent registry; on/off and model per agent from Admin | PARTIAL: changing a specialist's model now also re-saves Baba's team (it pointed at the old version before, so the old model kept being used), and Default goes back to the `team.mjs` model at once. Tried through the admin API against a stand-in for Claude; not yet on the real Claude account. Default needs `npm run baba:setup` to have run once since this change |
| Per-workspace allowed agents (a disallowed specialist stops the task) | IMPLEMENTED |
| Custom agent builder (instructions, model, web, read-only connected tools, cost limit, 8 templates) | IMPLEMENTED (screens, templates and validation VERIFIED) |
| Custom agents on OpenAI / Gemini through the gateway, with fallback models | IMPLEMENTED (gateway unit-tested against a fake provider) |
| CRM/Sales, Support, Scheduling, Operations and Social Media agents | IMPLEMENTED as ready-made custom agent templates (with suitable connected tools); Baba also covers these directly with its tools. |

### Integrations (PRD §7)
| Feature | Status |
|---|---|
| Google: Gmail, Drive (long docs read in parts), Calendar; several accounts; per-workspace app | VERIFIED |
| Slack, HubSpot, Microsoft 365 (Outlook mail and calendar): per-workspace app, several accounts, token refresh, 12 tools | IMPLEMENTED (sign-in links and checks unit-tested) |
| Any REST API via an encrypted, host-locked API key | IMPLEMENTED |
| PostgreSQL / MySQL, read-only | IMPLEMENTED (SQL safety unit-tested) |
| Revocation, reconnect state, audit of connections and every tool call | IMPLEMENTED |
| QuickBooks, Xero (reports and records), Shopify (orders, products, customers, inventory, sales totals) — read-only | IMPLEMENTED (Shopify signature check and store addresses unit-tested) |
| Google Search Console and Google Analytics 4, read-only (sites, search performance by query/page/country/device/date, page index check, sitemaps, GA4 properties and reports), asked for as an extra Google permission only when wanted | PARTIAL: every call, its defaults, input checks and Google's error replies unit-tested against a fake Google (11 cases); not yet run against a real Google account (needs the three APIs switched on in the Google app's project) |
| Social media posting: Facebook Pages, Instagram (accounts linked to a Page) and LinkedIn (as the person, or as a company page); post now or schedule up to 180 days ahead; list and cancel scheduled posts; failures notify the person who scheduled; every post waits for approval showing exactly what goes out | PARTIAL: post checks, approval card text, every Facebook/Instagram/LinkedIn call and their error replies, the sign-in (one connection per Page, LinkedIn company-page permission) and the scheduled queue (posts once at its time, cancel, workspace isolation, interrupted posts, maintenance mode, failure notifications) tested against fakes and the stand-in database (29 cases); not yet run against real Facebook, Instagram or LinkedIn accounts |
| WhatsApp Business (Cloud API): read customers' messages, reply within the 24-hour window, send approved templates outside it, delivery receipts, notifications for new messages (owners and admins, 30-minute quiet period) and failed sends; every send waits for approval showing the exact text | PARTIAL: message text for every message type, the signed webhook (wrong signature refused, other numbers ignored, duplicates saved once), the 24-hour rule, templates (filling in values, unsupported kinds refused), delivery-status order, viewers blocked, workspace isolation, connect checks and error replies tested against a fake Meta API and the stand-in database (29 cases); not yet run against a real WhatsApp Business number |
| Online booking on generated websites: services, hours, closed days, notice, buffer and capacity; free times from the rules and the Google or Microsoft calendar; booking and cancel pages on Baba's address; confirmation and cancellation emails; calendar events; notifications; a locked database function so a time can't be double-booked; Baba tools (set up, list, free times, cancel with approval); Website Builder links "Book" buttons to the page; bookings list, cancel and pause on the website's page | PARTIAL: free-time maths (time zones, clock changes, closed days, buffers, capacity), the rules, both calendar APIs against fakes, the pages and limits, the database function on real Postgres (two bookings at once), the Baba tools, the website page actions and the QA link check are tested (unit, stand-in database and a real browser); not yet run against a real Google or Microsoft calendar or with a real customer's email |
| Google Business Profile: list profiles, read reviews, reply or remove a reply, change weekly and special opening hours, list and publish posts, visibility numbers (Search/Maps views, calls, website clicks, directions, bookings), new reviews in the daily briefing; every change waits for approval | PARTIAL: every call, the hours and post formats, input checks, approval cards and Google's error replies unit-tested against a fake Google (12 cases); not yet run against a real Business Profile (Google must first approve the Cloud project for these APIs) |
| Opening the real preview link after every publish and restore (up to 8 pages on a laptop, home on a phone, one click between pages; error screen, blank page, script errors, missing own files, a link that does nothing); a broken link is a tool error and isn't shared; QA's local server has the preview's security rules; QA's tools catch a page that crashes after it appears and console errors; old build files kept | PARTIAL: unit-tested (with mutation checks) and tried end to end against a stand-in for S3 and CloudFront with real Next.js 16 exports, the real security rules and page router (a site blocked by the rules, a working site, and a site whose link did nothing). Needs: a publish on the real AWS preview, and the Docker image's Chromium |
| Database updates not run yet: listed on Admin → System health; the monthly report waits quietly instead of logging an error every 5 minutes | VERIFIED (unit-tested; the list is checked against the migrations folder) |
| Notion, Teams, Google Ads, Salesforce | NOT_STARTED as native integrations; usable through API keys where the service offers them |
| MCP servers | NOT_STARTED |

### Websites and apps (PRD §9, §10)
| Feature | Status |
|---|---|
| Build → QA → preview link, versions, rollback, sandboxed previews | IMPLEMENTED (unpacking safety VERIFIED) |
| Publish live on AWS (S3 + CloudFront, `https://<site>.<domain>`), with approval; rollback by republishing | IMPLEMENTED |
| Custom domains: certificate request, DNS records shown, CloudFront distribution created when issued, live status | IMPLEMENTED (Terraform permissions validated) |
| Mobile apps (Expo source + web preview) | IMPLEMENTED |
| App Store / Play Store publishing | NOT_STARTED (needs the customer's developer accounts; never automatic) |
| Forms on generated websites (stored, emailed, CSV export, spam protection) | IMPLEMENTED (unit-tested) |
| Real-link checks: after publish and restore, then daily for every address (preview, live, own domain, Vercel, Cloudflare), with a test message through each form (deleted straight away); owners told when a link breaks or works again (2027-01) | PARTIAL: unit-tested with mutation checks; tried end to end with the real app, the stand-in database and real Chromium (several days simulated). Not yet tried on real CloudFront, Vercel or Cloudflare, or with the Docker image's Chromium. Needs `20270113090000_site_link_checks.sql`. Sites on a path of another domain aren't checked daily yet |
| Websites with their own custom server code or database | NOT_STARTED (sites are static plus Baba's form backend) |

### Data, memory and knowledge (PRD §11, §13)
| Feature | Status |
|---|---|
| Business memory (Baba's suggestions marked until confirmed) | VERIFIED |
| Knowledge base: keyword search | VERIFIED |
| Knowledge base: search by meaning (pgvector) | IMPLEMENTED (database function and access rules VERIFIED) |
| PDF and Word (.docx) upload into the knowledge base | VERIFIED (text extraction tested; scanned PDFs get a clear message) |

### Workflows (PRD §12, §27)
| Feature | Status |
|---|---|
| Schedules (workspace time zone), run now, results, webhooks | VERIFIED |
| Steps: do / only continue if / ask me first (approval checkpoint) / notify me; version history and restore | VERIFIED |
| Created and edited from chat | VERIFIED |
| Visual editor: drag-and-drop steps with a flow diagram | VERIFIED |

### Billing (PRD §15.4, §16)
| Feature | Status |
|---|---|
| Spend caps (conversation, daily, monthly), plan quotas (enforced by the database), 80%/100% warnings, Usage & billing page | VERIFIED |
| Plans configured by the admin | IMPLEMENTED |
| Stripe Checkout, customer portal, signed de-duplicated webhook, invoices | IMPLEMENTED (signature checks unit-tested) |

### Security, privacy, operations (PRD §18, §24, §30)
| Feature | Status |
|---|---|
| RLS everywhere; encrypted secrets; approvals; append-only audit log | VERIFIED |
| Security headers; rate limit on Baba requests | VERIFIED |
| After-deploy reminder (missing database updates, agents' instructions) and Admin self-test button (2027-01) | PARTIAL: unit-tested; the self-test was run through the real app on the stand-in database (publish, browser, form, delete all passed). Email, phone notifications and Stripe in the self-test not yet tried with real accounts |
| Website visitor counts without cookies (2027-01): counter on every published page, daily counts per page and source, website page card, daily briefing line | PARTIAL: unit-tested (9 deliberate mistakes caught), counting function tested on real PostgreSQL, and checked in a browser through the real app on the stand-in database (a page view through the counter showed on the website page); not yet seen on a real published website |
| Admin uses a workspace's chats as Baba support (2027-01): join as a member for 24 hours, owners told, audit log, messages marked by the database, banner with Leave | PARTIAL: database rules tested on real PostgreSQL (the mark can't be faked or removed), unit-tested, and the whole flow checked in a browser on laptop and phone on the stand-in database (join, open the chat, send, label, leave). A message getting a real reply from Baba wasn't tried (the stand-in has no Claude); the owner's email wasn't tried with a real mail server |
| Data export; account deletion; sign out of all devices | VERIFIED |
| Health endpoint; structured error logs; alert webhook; CloudWatch alarms | VERIFIED (health); IMPLEMENTED (alerts) |
| Docker image (standalone server, non-root, health check) | PARTIAL: the standalone server was built and run and its health check passed; the full image build was blocked here by registry rate limits |
| Terraform for AWS (ECS Fargate, ALB + HTTPS, ECR, Secrets Manager, S3 + CloudFront, IAM, alarms) | IMPLEMENTED (`terraform validate` passes) |
| AWS bill alert (AWS Budgets: emails at 80% and 100% of a monthly amount, and when forecast to go over; set by the setup script, kept on later runs) | PARTIAL: tested offline with `terraform test` against a fake AWS and the setup script against fake commands; not yet applied to a real AWS account |
| CI on every push; manual deploy workflow (OIDC, automatic rollback) | VERIFIED (CI); IMPLEMENTED (deploy) |
| Deploy workflow: checks first, confirms the new version answers, optional auto-deploy (`AUTO_DEPLOY_BRANCH`), smoke test after deploying | IMPLEMENTED (`actionlint` passes; not yet run on GitHub) |
| Admin → System health: live version and the branch's updates not yet live | VERIFIED against a test server with real GitHub data; needs `BABA_GITHUB_TOKEN` in production (private repository) |
| `npm run smoke`: a real chat end to end (message, file download, approval, model switch, reload) | PARTIAL: all 8 steps pass with real Claude in the live website test (below). Not yet run against the deployed site and the real database (needs `npm run smoke:setup` and the two GitHub secrets) |
| `npm run smoke:pause` (nightly in GitHub Actions): a chat pauses at a $0.01 cap, reload, Continue, reload while working, task finishes once; the cap is always put back | PARTIAL: helpers unit-tested; run against the stand-in app (lowers the cap, puts it back, deletes the chat). The pause and Continue steps need real Claude and haven't been run yet |
| Live Vercel deploy card (phase, timer, build log, link, failure) | PARTIAL: unit-tested and checked on laptop and phone with pretend progress; not yet seen with a real Vercel deploy |
| Websites in one place: list, a page per website/app (preview, live links, domains and DNS, last deploy, files, Redeploy, Roll back / Make live), deploy history | PARTIAL: unit-tested and checked on laptop and phone against a pretend Vercel (rollback and "rebuild what's live" end to end); redeploying a website's newest version or a zip, and everything on real Vercel, not yet tried. Needs `20261211090000_websites_and_waitlist.sql` |
| Public home page: demo video, plans from Admin → Plans, waitlist | VERIFIED against a test server (sign-up with a plan picked, bad email, success, video saved in Admin and shown); the waitlist emails not yet sent for real |
| Built-in demo videos (home page and each example page, `public/videos`) | VERIFIED: played in Chromium on a laptop and a phone size, range requests answered; recorded with sample data and scripted chats, not real Claude runs. Not yet checked in Safari |
| Video guide (`/videos`): a video per specialist and per part of the app, linked from the site and the app | VERIFIED in Chromium at laptop and phone size (all 19 players, anchors, a video played, no page errors, links from the home, AI Agents and app pages); same sample data and scripted chats. Not yet checked in Safari |
| Waitlist in Admin → Registrations (Invite, Decline, approved on email confirmation) | PARTIAL: Invite and the "send this link yourself" fallback checked against a test server; the automatic approval on confirmation is in the migration and not yet run on a real database |
| Example projects (/examples, home page, new-chat screen, Try it in Baba) | VERIFIED: pages checked on laptop and phone, files load under their strict policy with no errors, figures re-added from the data by a unit test |
| Cloudflare: host Baba's websites on the customer's Cloudflare account (Workers static assets) and connect their domains, with a secure token box in the chat and on Integrations | PARTIAL: unit-tested, and every tool run end to end against a pretend Cloudflare (deploy, skipping unchanged files, refusing to replace a Worker Baba didn't make, domain with old records asked first then replaced, email records kept, putting records back when attaching fails, adding a new domain and its nameservers); the card checked on laptop and phone; the Websites list and a website's page show Cloudflare sites as live, with Redeploy, deploy history and Roll back like Vercel (tried end to end against the pretend Cloudflare, including a failed upload; checked on laptop and phone); rolling back from the chat; trusted deploys (needs migration `20261219090000`). A site under a path of another domain (`cloudflare_add_path`, e.g. 6wix.com/bb): every case run against the pretend Cloudflare, and the Worker's path handling unit-tested in Node with a stand-in for Cloudflare's HTML rewriter (not yet on real Cloudflare). Not yet tried on a real Cloudflare account. Needs `npm run baba:setup` |
| Brand logos on the Integrations page (21 services) | VERIFIED in Chromium at laptop and phone size |
| HeyReach (LinkedIn outreach): connect with a secure key box in the chat and on Integrations; all 106 endpoints of HeyReach's official API (docs.heyreach.io/openapi.json): workspace API, voices and the organisation/agency API with its own key; read campaigns, leads, lists, inbox, stats, blacklists, senders and their proxies, voices, voice messages (as audio files) and webhooks; with approval every time (never trusted) reply in conversations, build (also from a template, with voice notes and reply exits), start, pause and resume campaigns, add, stop and remove leads, custom fields, email lookup, lists, tags, blacklist, webhooks, sender reconnect/proxy/sync/remove, voice cloning (consent required), voice clips and sender voices; a secure form logs LinkedIn accounts in (password or cookies, PIN, own proxy; never seen by the AI); organisation: workspaces, seat limits, API keys (always hidden), invites, moving senders | PARTIAL: unit-tested (including all 106 endpoints), and every tool run end to end through the server code against a pretend HeyReach built from HeyReach's API description. Not yet tried on a real HeyReach account or LinkedIn login (this sandbox can't reach it); the login form and audio in the chat not clicked through in a browser. Needs `npm run baba:setup` |
| 👍 / 👎 on Baba's messages with an optional note, saved per person; Admin → Feedback (tabs, Mark fixed / seen with an optional notification, Reopen, Delete; count in the menu) | PARTIAL: unit-tested, and clicked through in Chromium at laptop and phone size against a test server (rate, note, reload, swap, take back, admin list, mark fixed, notification written). Needs `20261226090000_message_feedback.sql`; not yet run on the real database |
| Teach Baba from a like or dislike: Claude (Haiku) suggests a lesson; an admin edits it and saves it for one workspace (Memory, source "feedback") or every workspace (`baba_lessons`); Lessons tab (turn off/on, delete), Undo, notification and "Baba learned…" under the message; lessons added to every new chat | PARTIAL: unit-tested, and clicked through in Chromium against a test server: suggest, both scopes, Memory row, notification, audit log, Lessons tab, turn off, delete, undo, the chat note, and both kinds of lesson at the start of a new chat's first message. Real Claude suggestions not tried yet. Needs `20261227090000_feedback_lessons.sql`; not yet run on the real database |
| Live preview of a website while Baba writes it (beside the chat on large screens, a sheet on phones): page tabs, phone size, glow on the changed part, Follow Baba; specialists' files followed through their threads | PARTIAL: unit-tested, and checked in Chromium at laptop and phone size with a fake stream (CSS and SVG inlined, site script runs, its network calls and access to the app blocked, edit highlighted, tabs, phone size, close and reopen). Following a specialist's thread is tested only with a fake event stream, not against real Claude yet |
| Talk mode: hands-free spoken conversation (browser speech recognition and speech), short spoken replies, interrupt by talking, "stop", "cancel this task", "goodbye"; approvals stay on screen | PARTIAL: unit-tested, and checked in Chromium at laptop and phone size with a fake microphone and speaker (greeting, sending with the voice flag, reading the reply without links or code, ignoring its own echo, interrupting, goodbye, typed text kept). Not yet tried with a real microphone; how well it hears depends on the browser |
| Pick from versions: Baba shows 2–4 images, SVGs or web pages side by side (`show_choices`), View larger, Use this one, pick kept after reload; swipe on phones | PARTIAL: unit-tested, and clicked through in Chromium at laptop and phone size against a test server with a fake stream (SVG script didn't run, HTML preview blocked from the network, pick sent and kept). Real Claude used it in the live website test (three taglines, words only) and the card showed; images and web pages not yet tried with real Claude. Needs `npm run baba:setup` |
| Time and cost guess while typing; "Go?" before big tasks (Go / Not now / Don't ask me again) | PARTIAL: unit-tested and checked in Chromium against a test server with sample past tasks; the guesses are only as good as the workspace's history |
| Baba noticed: failed deploys, new form messages, waiting approvals, failed tasks, unread HeyReach replies, with one-tap actions and dismiss | PARTIAL: unit-tested and checked in Chromium (show more, dismiss kept, Retry, Read them). HeyReach replies only unit-tested, not against a real HeyReach account |
| Share a replay link: public `/replay/[token]` page that plays a chat back, with private parts left out; New link, Stop sharing, view count, audit log | PARTIAL: unit-tested and checked in Chromium at laptop and phone size against a test server (play, pause, show all, no file links or paths, stopped link shows not found). Unknown links return status 200 with the not-found page. Needs `20261229090000_conversation_shares.sql`; not yet run on the real database |
| Team view: board of specialists working at once | PARTIAL: unit-tested and checked in Chromium with a fake stream; not yet seen with real specialists' threads |
| Make it look like this: screenshot or sketch to website | PARTIAL: checked in Chromium (picture attached, request filled in); the website Baba builds from it not yet tried with real Claude. Needs `npm run baba:setup` |
| Unit tests (`npm test`: 498 tests); load test (`npm run test:load`) | VERIFIED |
| Baba toolkit (checking tools for the specialists, `baba/toolkit/`): 95 self-tests (`python3 tests/toolkit/selftest.py`), tuned on the December deep-test outputs and on a re-run of that deep test with the toolkit (average grade 8.4 → 9.3 out of 10); uploaded by `npm run baba:setup` | VERIFIED (tools); agents using it live: VERIFIED on test copies (`npm run test:toolkit-live`, 2026-12-11: all six specialists used it and named their checks, on Claude Haiku 5.5 at low effort, $0.08 over three runs, nothing left behind); your real agents on their own models: NOT YET RUN (`npm run baba:check-toolkit`) |
| Live team test (`npm run test:team-live`): every specialist does one small task handed over by Baba, on TEST copies on Claude Haiku 5.5 at low effort, removed afterwards | VERIFIED on test copies (2026-12-11: 15 of 15, $0.19, nothing left behind). It found two problems, both fixed since: web searches came back empty (now `search_web` on Baba's server) and Baba did sums in its head. Not re-run since those fixes; `search_web` itself passed in the live website test |
| Live website test (`npm run test:website-live`): the real app, built and run against the stand-in database, with real Claude on the TEST team: the smoke test's 8 steps, then 18 of Baba's own tools, each in its own chat | VERIFIED (2026-12-11, fourth run: 8 of 8 steps and 18 of 18 tools, $0.01, nothing left behind). The first three runs found three app problems and some wrong checks, all fixed: a file from a quick task missing from the chat, a change waiting for an OK that looked busy forever, the model button wrong while a chat loads (plus the stand-in returning a chat's messages out of order). Not on the real database |
| Internal security review (3 reviewers, 38 findings) | VERIFIED: all fixed except the optional separate preview domain; see `docs/SECURITY_GUIDELINES.md` |
| Access review (2026-12-30): app answers only on its own address; tools refuse Baba's own site; database rules so a workspace can't link to or move into another's data | PARTIAL: unit-tested; the host check tried on a real build (own address 200, other domains 421); the database rules tested before and after on a copy of the full schema in a local PostgreSQL 16 (3 holes confirmed and closed, normal saves and settings still work). Not yet run on the real database: needs `20261230090000_access_hardening.sql` and `npm run baba:setup`. Since closed (2027-01-07): invited people no longer get a workspace nobody approved (tested in local PostgreSQL; needs `20270107090000_invited_workspaces.sql`), and Vercel build logs hide settings and keys (unit-tested with a fake Vercel; not yet seen on a real failed build), and maintenance mode is checked on every API route (unit-tested, including a check that reads every route) |
| "Baba is back" email after maintenance, only to people who tried to use Baba during it | PARTIAL: email and wiring unit-tested, database part tested on a copy of Postgres; not yet tried end to end with real sign-ins and Gmail |
| Backup/restore runbook | IMPLEMENTED (`docs/BACKUP_AND_RECOVERY.md`); restores not rehearsed |
| Independent security assessment / SOC 2 | NOT_STARTED (needs an outside auditor) |

## January 2027 additions

Tested against the stand-in database and stand-in services (unit tests, end-to-end scripts, deliberate-bug checks and browser checks on laptop and phone). None were run against the live outside service from the development container. Each needs its database update (`DEPLOYMENT_GUIDE.md` part C) before it switches on.

| Feature | Status | Notes |
|---|---|---|
| Website analytics without cookies, version compare, form reply drafts, SEO check and weekly SEO email, Google review reply drafts, multi-language websites | IMPLEMENTED | Drafts and translations use Claude Haiku; not run with a real Claude key here. |
| Public status page (`/status`) | VERIFIED | Notices and 30-day history need `20270123090000_status_page.sql`. |
| Spending guard, weekly admin report, one-click backup check | VERIFIED | Supabase's own backups need `SUPABASE_ACCESS_TOKEN`; S3 versioning needs the AWS permission in Terraform. |
| Pause at the cap: choose an amount, automatic top-up, cost warning, nightly real pause test | IMPLEMENTED | The nightly test needs `SMOKE_URL`, `SMOKE_EMAIL`, `SMOKE_PASSWORD`. |
| Chat to workflow, comments, team templates, chat retention | VERIFIED | |
| Exact website copy with live progress card | IMPLEMENTED | The final hand-over to Claude needs a real key. |
| Pay as you go through Stripe | IMPLEMENTED | Tested with a stand-in Stripe; needs a Stripe meter and `STRIPE_USAGE_PRICE_ID`. |
| Two-person approval for risky steps | VERIFIED | Needs `20270126090000_two_person_approval.sql`. |

## What's needed from you to switch everything on

1. `npm run baba:setup` and `npm run admin:bootstrap -- your@email`. Run `npm run baba:setup` again even if you ran it before: it limits the agents' sandbox network and updates the tool descriptions.
2. Optional keys, as you need them:
   - Stripe (payments)
   - OpenAI or Voyage (search by meaning)
   - `ALERT_WEBHOOK_URL` (error alerts)
3. Developer apps for Slack, HubSpot and Microsoft. Each workspace adds its own through the setup card.
4. For production: an AWS account and a domain, then `docs/DEPLOYMENT_GUIDE.md` part C.
