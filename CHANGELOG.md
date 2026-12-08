# Changelog

## 2026-12-09
- **Alerts arrive with the app closed.** "Needs your OK", "paused at the spending cap", "done" and "failed" now reach your phone and email while Baba's app and tab are closed. Baba's server keeps following each running task by itself (and picks it up again within a minute if a server restarts), instead of waiting for you to open the chat. Each alert is sent once, not again every time you open the chat.
- **Baba carries on by itself after errors.** When a task stops on a temporary problem (Claude busy or overloaded, a dropped connection, a time-out), Baba waits a little and continues from where it stopped, up to twice, without you doing anything. Dropped connections in the app ("Load failed" on iPhone) are retried quietly until they work. If it still can't go on (for example, the Claude account is out of credit), the chat says why and shows a **Continue** button that picks up from the last finished step, not from the start; you also get the "failed" email.
- **Shorter chats.** Finished steps fold into one line (Show steps to open them), repeated steps are grouped (×3), long messages and in-between updates show the first part with Show more / Show less, and internal details (file paths in Baba's sandbox, retries, tool names) are no longer shown. **Run `npm run baba:setup`** so Baba writes shorter in-between updates.
- **Integrations: one smart search.** The search box now covers every card on the page, including Slack, HubSpot, Microsoft 365, QuickBooks, Xero, Shopify, Vercel and Hostinger, and understands what you want done ("host", "domain", "invoices", "calendar") and small typos ("vercell"). Duplicate "Coming soon" cards for Slack, HubSpot, Outlook and Shopify are gone (they already have working cards). Stripe, GitHub and Notion now connect with an API key (the key form is filled in for you). Nothing found? One click asks Baba to connect it.
- **Chat list shows what's running straight away.** A spinner (Working) or a hand (Needs your OK) appears next to chats as soon as Ask Baba opens, without opening each chat first.
- **Whole chat names.** New chats keep the whole first line of your first message (up to 120 characters) instead of being cut at 48. The chat list and the title bar wrap long names over two lines (hover shows the rest) and Rename shows the whole name.
- **Run two new SQL files in the Supabase SQL editor** (in order): `20261209090000_baba_followers.sql` (one server follows each task) and `20261209100000_full_chat_titles.sql` (gives older chats their whole name back; renamed chats are left alone). Then run `npm run baba:setup` and deploy.

## 2026-12-08
- **New: Hostinger.** Baba can set your domain's DNS at Hostinger, so a site on Vercel shows on your own domain in one approved step: say "put acme.co.uk on the Vercel site". It adds the domain (and www) on Vercel, changes only the website records at Hostinger, leaves email and other records alone, checks the change with Hostinger first and gives you a snapshot number to undo it (it also undoes itself if something fails half-way). Connect with an API token from hPanel → Account → API, in a secure box (never the chat). Integrations → **Hosting** shows it next to Vercel. **Run `npm run baba:setup` and start a new chat.** (Deployment guide, C10.)
- **New: Vercel.** Baba can put your websites and apps on your own Vercel account. Say "put my website on Vercel": a secure box asks for a Vercel token (from vercel.com/account/tokens; it never goes into the chat or to the AI). Websites go up exactly as previewed, with their forms still arriving in Baba; app packages (logins, admin areas, payments) are built by Vercel, with their settings typed into a secure settings box. Every deploy and domain needs your OK; Baba posts the address when it's live, or the build error and how it'll fix it. Your own domain gets step-by-step DNS records. Integrations → **Hosting** shows the account, team and recent deploys. **Run `npm run baba:setup` and start a new chat.** (Deployment guide, C9.)
- **Passkeys are easy to set up.** After signing in with a password on a phone or computer with fingerprint/face unlock, Baba offers "Sign in with your fingerprint or face" with a one-tap **Set up** button (Not now hides it for a month). Passkeys moved near the top of Profile. The sign-in page explains what to do when a device has no passkey yet (Chrome's "scan a QR code" window means exactly that).
- Fix (app): touching the opening screen no longer puts the cursor in the email box and pops up the keyboard. The screen now catches every touch until it has completely faded away.
- **New: budget mode** (`BABA_PROFILE=budget`): every agent runs on Claude Haiku 5.5 at its normal effort and normal limits (instead of test mode's lowest effort and small limits), except the Website Builder, which uses Claude Sonnet 5.5 for better websites. Settings and the Agents page show "Budget mode". Set it in `.env.local`, run `npm run baba:setup`, set the same value on the server and start a new chat.
- **Website import reads modern websites too.** Sites that build their pages with JavaScript (Wix, Squarespace, React apps) or that turn away automated visitors are now opened in a real (hidden) browser on Baba's server, so their text and menus come through. Up to 12 pages per import use the browser; the rest are read directly. The server image now includes Chromium (it grows by about 200 MB); just deploy as usual.
- **Agents: big projects handled properly.** For large briefs (e.g. a full charity website with donations and an admin area) Baba now saves the brief word for word for every specialist, works in phases with a preview after each one, and says up front what will be live on the preview (all pages, real content, working enquiry forms) and what comes as a ready-to-deploy app package (logins, admin dashboard, database, card payments), instead of faking them. Imported website content is shared with every specialist; your brief wins where they differ. Specialists confirm files exist before reporting and list anything they couldn't check. QA also flags heavy images, embedded frames and forms that wouldn't arrive. **Run `npm run baba:setup` and start a new chat.**
- Fix: a tool that failed on the server could leave a chat stuck on "working"; it now always reports the failure and the chat carries on. Long-running specialist tasks can no longer be started twice after a reconnect.
- **Longer messages.** Chat messages can be up to 100,000 characters (was 20,000), so a full project brief can be pasted straight in.
- **New: Baba can read existing websites.** Give Baba a website address (e.g. "redesign wmet.co.uk") and it reads the site itself: every page's text, the logo, photos and linked documents (PDF timetables, forms), plus contact details, and hands them to the designer and website builder, who reuse the real logo and photos. It runs on Baba's server (the agents' sandbox stays offline for safety), only reads public addresses, respects the site's robots.txt, and reads up to 60 pages (120 if asked). **Run `npm run baba:setup` once** so Baba learns the new tool.
- **New: opening screen.** Tapping the Baba app icon shows a Baba launch screen (iPhone/iPad pictures for every current device) that animates and fades into the app, instead of a black screen.
- **New: approve from the notification.** "Needs your OK" notifications have Approve and Decline buttons (Android, computers); the app icon shows how many are waiting. Answering in the app clears the notification.
- **New: quiet hours** (your time zone; approvals can still come through), a **weekly email digest** (Monday morning, off by default) and a list of **your devices** with notifications on.
- **New: sign in with a passkey** (Face ID, Touch ID, fingerprint, Windows Hello). Profile → Passkeys to add one. Two-step verification still asks for the code. **Turn on Supabase → Authentication → Passkeys** (see the deployment guide, C7).
- **New: faster opening.** Your chat list and recent messages are kept on the device and show instantly (wiped on sign-out).
- **New: share into Baba** on Android: share photos, PDFs, documents, text or links from other apps into a new chat.
- **New: Google Play / App Store groundwork**: `docs/APP_STORES.md`, Digital Asset Links, Bubblewrap config.
- **New: Admin → Insights** (active people, sign-ups, task success, funnel, most-used features and pages, phone/app use) and **Admin → Errors** (grouped errors with counts, details, resolve). Optional Sentry with `SENTRY_DSN`.
- **New: automatic checks on every push** (GitHub Actions "CI"): type check, lint, unit tests, build and 80 browser tests (pages, sign-in, app files, phone layout).
- Security: when there's no custom domain, only CloudFront can reach the server; rate limits are shared by every server through Supabase.
- **Run three new SQL files in the Supabase SQL editor** (in order): `20261208110000_rate_limits.sql`, `20261208120000_notification_extras.sql`, `20261208140000_insights.sql`. Then `bash infrastructure/aws-setup.sh` and deploy.

## 2026-12-07
- **New: Baba is an app.** Install it on Android (tap **Install** on the green bar) or iPhone/iPad (Safari → Share → **Add to Home Screen**). It opens full screen with its own icon, fits around the notch and home bar, doesn't zoom into text boxes, and shows a proper "You're offline" screen without a connection.
- **New: phone and computer notifications.** Settings → Notifications → **Turn on notifications** (on each device), with **Send a test**. Each event has Email and Phone switches. Tapping a notification opens that chat. iPhone needs iOS 16.4+ and Baba installed on the Home Screen. **Run `supabase/migrations/20261208090000_push_subscriptions.sql` in the Supabase SQL editor, then `bash infrastructure/aws-setup.sh`** (it makes the notification keys), then deploy.
- **New:** search on phones (magnifier in the top bar, full screen).
- Fix: leaving Ask Baba while a task runs no longer marks it "Done"; coming back picks it up and shows the result.
- Fix: links that open a page with a setting (a workflow's "Run now", an agent's activity, a Settings tab) work even when that page was open before.
- Fix: the microphone switches off when you leave the page; new webhook links show in a proper box with Copy; no duplicate "Paused" badge; "Add to knowledge base" without a file opens the file picker; save errors on custom agents show next to the Save button; the plan editor starts fresh each time; billing buttons don't stay on "Loading…" after coming back from Stripe.
- Phones: the notifications panel fits small screens and scrolls; the account menu no longer hides behind the bottom bar; long links wrap in chats; switches, the password eye and message-box buttons are easier to tap.
- Fix (billing): a short Stripe outage can no longer end a paying workspace's plan; failed saves make Stripe send the update again. Platform default limits apply again after a subscription ends.
- Fix: scheduled workflows, daily briefings and admin totals no longer stop at 1,000 rows.
- Fix: invites. Sending again gives 14 more days, an expired invite doesn't block a new one, and there are limits (20 an hour, 50 open). Data export limited to 3 per 10 minutes. Website forms report save errors and cap their size.
- Fix (sign-in): password reset with two-step verification asks for the code first; an admin's "send password reset" link now works; expired or other-device email links say why and let you send a new one; a signed-in person whose workspace can't load sees a status page instead of a redirect loop; the sign-in page only shows its own error messages.
- Security: rate limits read the visitor's real address behind CloudFront (re-run `bash infrastructure/aws-setup.sh`); app and account pages are hidden from search engines.
- Fix: clicking a search result (the top search bar or "Search all chats") now opens that chat, scrolls to the exact message and highlights it. Before, a result in the chat already open did nothing, and older chats sometimes didn't open. A task result goes to the message that asked for it.
- **New:** crop your profile photo (round preview) and the workspace logo before saving: drag to move, slider or mouse wheel to zoom.
- **New:** every email has the same Baba design, including the sign-up, password-reset, email-change and security emails Supabase sends (`npm run auth-emails -- --upload`, see the deployment guide, step C5). Emails now show a proper preview line in the inbox.
- Fix: after visiting Ask Baba, other pages (Dashboard and the rest) were cut off at the bottom and wouldn't scroll until you refreshed. Next.js keeps pages you've left loaded in the background, and the hidden Ask Baba page kept its "fit the screen" rule on.
- Fix: in Ask Baba only the messages scroll; the page, the chat list, the task details and the message box stay in place.
- **New:** create more workspaces ("New workspace" in the workspace menu, also on phones; you become the owner) and decline invites you don't want.
- **New:** Approvals page (in the menu): everything Baba is waiting for a yes on, across all chats, oldest first, with a button to review each one in its chat.
- **New:** Workflow run history: "Run history" in a workflow's ⋮ menu lists every run with its result, how long it took, what it cost, any error and a link to the chat.
- **New:** search all chats: the search box in Ask Baba now looks through every chat's title and messages (not only the 50 most recent), with a snippet of where the words appear.
- **New:** edit a memory entry in place (Memory → pencil). Deleting a memory or a document now asks first.
- **New:** Activity → "Download spreadsheet": every task matching the page's filters (not just the page on screen) as a CSV for Excel or Google Sheets. Spreadsheets of website messages are now safe to open (a visitor's text can't run as a formula).
- **New:** notifications are marked as read: the bell shows how many are unread, opening one marks it read, and "Mark all as read" clears them. Messages stay read on every device.
- **New:** Settings → Change log (owners and admins): who changed what in the workspace, such as settings, team and roles, invites, workflows, memory, documents, connected apps and websites, with the old and new values (secrets are never shown).
- Fix: changing your password with two-step verification on now asks for the code from your authenticator app (before, it could fail or sign you half out).
- Fix: when a Baba administrator deletes an account that owns a workspace with other people in it, the longest-standing admin (or member) becomes the owner and is told, instead of the workspace being left without an owner.
- Fix: the data export (Profile → Download my data) now includes everything in large workspaces; before, lists stopped at 1,000 rows.
- Fix: Ask Baba fits the screen when a notice banner shows (before, the message box could be pushed off the bottom).
- Fix: keyboard focus stays inside pop-up panels while they're open, and the page behind doesn't scroll; ⋮ menus are never cut off by the edge of a table or the screen, open upwards near the bottom, work with arrow keys, and don't show for people who can't do anything in them.
- Phones: small buttons are bigger and easier to tap (message actions, removing an attachment, Connect, small buttons everywhere).
- **Run the new SQL `supabase/migrations/20261207100000_workspaces_invites_change_log.sql` in the Supabase SQL editor** (needed for new workspaces, declining invites and the change log).

- Error emails: any error in Baba is emailed to you with the details: server errors (pages, API routes, server actions), errors in people's browsers (crashes, failed promises, "Something went wrong" screens), errors the app catches and logs, and Baba tasks that fail. Each email says what happened, where (page or API and the full address), who was signed in and their workspace, the browser and device, the time, the app version and the stack trace (Baba's own lines only). Repeats are grouped: one email per error every 30 minutes (the next one says how many times it happened), at most 30 an hour. Passwords, tokens and keys in addresses and messages are hidden. Goes to `ERROR_ALERT_EMAIL` (or the Gmail account Baba sends from). **Add `ERROR_ALERT_EMAIL=your@email` to `.env.local`, run `bash infrastructure/aws-setup.sh`, then deploy.** To check it works: Admin → System health → Error emails shows where reports go, with buttons that send a test server error and a test browser error (platform admins only).
- Error emails also cover failures a page handles itself and shows as a message, such as Supabase's "Error sending confirmation email" on sign-up: Supabase answering with a server error (or a sign-in or email limit), and Baba's own API answering with a server error. Passwords and other form data are never included.

## 2026-12-06
- Baba app review (fixes found checking the app itself):
  - Stop in Ask Baba: if stopping fails, the chat now says so and keeps the task running, instead of looking stopped while Baba carries on.
  - Spending totals (Settings, Usage, the daily and monthly limits, spending alerts) counted only the first 1,000 tasks of the month; every task is counted now.
  - Pictures attached in the chat could fail to save (the database didn't accept the file kind); fixed.
  - Phone menu: Projects, Websites, Memory, Integrations and Usage & billing are reachable from the top menu, which now scrolls on small screens; joining a workspace shows progress and errors.
  - Opening a link to an older chat (beyond the 50 most recent) now opens it; following a chat link while Ask Baba is open switches to that chat.
  - Viewers: no rename, delete, retry or edit for chats they can't change; approval and connection requests show "Waiting for a member, admin or owner" instead of buttons that fail. Deleting a chat asks first. Rename or delete that the database refused now shows an error instead of pretending it worked.
  - Workflows: schedules can be paused and resumed ("Paused" badge); editing a paused workflow no longer turns it back on; webhooks for manual workflows work.
  - Settings: the spending limits show the plan's cap when it's lower than yours; the Billing tab links to Usage & billing instead of "Plans coming soon". A workspace that already has a subscription is sent to the billing portal instead of a second checkout. Time zones list every zone.
  - App setups (Google, OAuth apps) no longer count towards the plan's connection limit. **Run the new SQL `supabase/migrations/20261206100000_app_setups_not_connections.sql` in the Supabase SQL editor.**
  - The notifications bell refreshes when opened and every minute, instead of only when the page loads.
  - Sign-up: no flicker or warning when opened from an invite link; /login, /signin, /signup and /register go to the right page; small grey text is easier to read (contrast).
- Order numbers: every order, booking or message sent on a Baba website gets a short reference (e.g. K7Q2MX). The visitor sees it on the thank-you page ("Your order number: K7Q2MX") and it's in the email title and on the Websites page, so a phone call can be matched to the order. Sites built before this don't show it on their thank-you page until they're rebuilt or changed.
- No duplicate orders: the same form sent again within 10 minutes (a double tap, a resend) is saved and emailed only once.
- Websites page: form messages can be marked as handled (and back); handled ones are tucked away under "Show handled", and the count shows how many are new. The CSV includes the reference and when it was handled.
- Websites built by Baba get Google business details for local businesses (address, phone, opening hours), a share picture for WhatsApp and social media, and a submit button that can't be pressed twice. **Run `npm run baba:setup` again.**
- Fix (found testing the Spice Route site): after an order, booking or message on a preview link, the visitor stayed on the form instead of seeing the thank-you page (the browser blocked Baba sending them back). The submission was saved, so a visitor could send it twice. Previews may now be sent back to their own pages. **Run `bash infrastructure/aws-setup.sh`.**
- Fix: a missing page on a preview still showed a storage "AccessDenied" error, because CloudFront skips the earlier fix when a file is missing. CloudFront now shows its own page that sends the visitor to the website's "page not found" page (also on live sites), or a plain message if the preview has expired. **Run `bash infrastructure/aws-setup.sh`.**
- Websites built with sample content (when you say "use placeholders") read finished: no "(placeholder)", "Chef Name" or "Photo coming soon" labels on the page; sample items are listed in the report and in SAMPLE-CONTENT.md. Order totals are sent as money ("PKR 3,250"). The QA check now flags these labels. **Run `npm run baba:setup` again.**
- Readable orders and bookings: emails and the Websites page show a form as a tidy list: the person's name, phone and email first (tap to call or email), then other details, the order items one per line, and the totals last with the total in bold. Titles say what it was ("New order on Spice Route", "New booking on …"). Emails now include every field, not just the first 8. The CSV download is unchanged.
- Website previews on AWS: a missing page shows the site's own "page not found" page (and an expired or deleted preview shows a clear "no longer available" page) instead of an error. Previews can now keep things in the browser (a cart, a saved choice), which they couldn't before; this only applies to preview addresses, never Baba itself or live sites. **Run `bash infrastructure/aws-setup.sh`.**
- Stronger website checks by the Website Builder and QA Reviewer: they look at full-page screenshots in sections; click through every interactive feature (add to cart, change amounts, booking forms, menus, filters) in a real browser with a new tool, including checking what an order form sends; and run Lighthouse for speed, accessibility, SEO and best-practice scores, fixing what's listed. Order forms send the items one per line plus subtotal, delivery and total. **Run `npm run baba:setup` again.**
- Fix: "Completed in …" could be far too short (e.g. 7s for a task over a minute) when the computer's clock was off, because the start came from the computer and the end from the server. Both now come from the servers (the computer's clock is used for both only when the server times are missing), and the start is taken before any setup.
- A file Baba names in its reply is shown in the chat even if it was made in an earlier message (e.g. a screenshot asked for again). Websites get their real address in the sitemap and share links: the builder writes https://__baba_site__ and publishing fills in the preview link, the live address or the user's own domain (no more example.com). **Run `npm run baba:setup` again.**
- Files in Ask Baba: each task now offers only the files it made (no more old website zips under every reply); screenshots and other pictures show as an image in the chat (click for full size). Fix: only the first page of a conversation's files was read, so new files (like a requested screenshot) could be missing and publishing could pick an older zip of the same name; all pages are read now, newest first. Baba saves requested screenshots where the chat shows them and doesn't repackage a site when nothing changed. **Run `npm run baba:setup` again.**
- Closing Baba mid-task no longer loses anything: the task carries on on the server, and when the chat is opened again (any device or browser) it rebuilds everything from Baba's own record (steps, replies, files) and adds the "Completed in …" line with the real finish time, then saves it so it shows everywhere. The same chat open in two places no longer adds the time line twice.
- Fix: reopening or reloading a chat while Baba was still working (after it had already written a reply such as "I've asked the Website Builder…") showed the task as finished, hid the timer and never added the "Completed in …" line. A task now counts as running until its time line is there, and the chat keeps following it.
- Task times in Ask Baba: while Baba works, a live timer shows under the task ("Working for 1m 05s · started 2:28 PM"); when it ends, a line shows how long it took and when it finished ("Completed in 3m 12s · 2:31 PM", or stopped / paused / had a problem). Scheduled workflow runs get the same line. Tasks from before this change have no time line. No `baba:setup` needed.
- Website quality, from reviewing the first real site: the Website Builder and QA Reviewer now open every page in a real browser (installed from npm) on desktop and phone, look at the screenshots, and check text contrast, broken files, sideways scrolling and visible placeholders; a CSS check stops styles that silently override Tailwind classes (the cause of the invisible footer headings, and why the requested fix didn't show). No more "[to be supplied]" boxes or fake maps, no "today" labels frozen at build time, and Baba doesn't call a change done until it's confirmed on screenshots. **Run `npm run baba:setup` again.**
- Website previews now run on AWS (S3 + CloudFront): every website gets a link like `https://<id>.cloudfront.net/p/<site>`, and changes asked for in the same chat update the same website and the same link. Previews expire 30 days after their last update. Old `/preview/...` links forward to the new address. **Run `bash infrastructure/aws-setup.sh`, deploy, and run `npm run baba:setup`.**
- Live on AWS (us-east-1): ECS Fargate behind a load balancer, keys in Secrets Manager, deploys from GitHub Actions (OIDC, no AWS keys in GitHub).
- Works without a domain: CloudFront's own https address until one is added; live customer websites stay off until then.
- One-command setup: `bash infrastructure/aws-setup.sh [domain]` (bucket, Terraform, secret from `.env.local`, GitHub values).
- Fixes found during launch: one default subnet per zone, GitHub's immutable-ID OIDC subject, empty `public/` folder in the Docker build.
- Fix: tasks started from a multi-line message failed ("title must not contain Unicode control characters"); session titles are now cleaned.
- Websites are now built with Next.js (App Router, TypeScript, Tailwind CSS) as a static export. Baba delivers the site and its source code; changes start from the source. Previews and live sites fill in the site's base path automatically. **Run `npm run baba:setup` again.**
- Agent review: clearer briefs for every specialist; the QA Reviewer builds and tests Next.js sites itself; the Mobile App Builder works without Expo's servers (they're blocked in the sandbox) and its web preview now loads correctly; the Writer re-opens files before delivering; the Data Analyst checks data quality first.
- Fixes: self-hosted fonts were blocked on website previews; pages like /about didn't open on own domains; form "thank you" pages sent visitors from an own domain back to the preview; Slack and Microsoft were wrongly called "coming soon" in the chat; outdated "coming soon" notes on the dashboard.

## 2026-11-28
- Getting-started checklist on the Ask screen (ticks off steps by itself; can be hidden).
- One-click task ideas that match the workspace's connected tools.
- Daily briefing: calendar, unread email, overdue invoices, shop orders and Baba's activity, in the bell menu and by email. Switch it on or off and pick the hour in Settings → Notifications.
- Profile: no password form for accounts that sign in only with Google.

## 2026-11-26 (later)
- Knowledge base accepts PDF and Word files.
- Forms on Baba-built websites: stored, emailed to owners, CSV download, spam protection.
- QuickBooks, Xero and Shopify connections (read-only).
- Provider-independent AI gateway: custom agents on OpenAI or Google Gemini, with admin-set prices and fallback models.
- Visual workflow editor (drag and drop, flow diagram); voice dictation in the chat; five more custom agent templates.
- Automated custom domains for live websites (certificate + CloudFront).
- Internal security review: 38 findings fixed. Highlights:
  - Every API-key request now needs approval, and approval cards show the full message.
  - Database connections have encryption modes (verify / require / off) and stricter query checks.
  - The agents' sandbox network is limited to package registries. **Run `npm run baba:setup` again.**
  - Stored secrets use a new encryption format; old values still work.
  - Sign-in links to other services expire after 10 minutes.
  - Website previews show a warning banner.
  - `x-forwarded-host` is only trusted in production with `TRUST_FORWARDED_HOST=1`.

## 2026-11-26
- Custom agents can use read-only connected tools (knowledge, memory, databases, Drive, Gmail, Calendar).
- Admin chooses each agent's model and effort.
- Mobile App Builder specialist (Expo source + web preview link).
- Multi-step workflows (do / only continue if / ask me first / notify me) with version history.
- Stripe billing: checkout, customer portal, signed webhook, invoices.
- Native Slack, HubSpot and Microsoft 365 connections (12 tools; writes need approval).
- Publish websites live on AWS (S3 + CloudFront) with approval, rollback and custom-domain requests.
- Knowledge base search by meaning (pgvector) when an embeddings key is set.
- Docker image, docker-compose, Terraform for AWS, deploy workflow, health endpoint, error alerts, load test, deployment/backup/security/admin/user/troubleshooting guides.

## 2026-11-24 – 2026-11-25
- Account approval enforced by the database; master admin; admin area (users, workspaces, agents, plans, usage, audit log, health, settings).
- Specialists: QA Reviewer, Website Builder, UI/UX Designer, Marketing & SEO, Finance Analyst; plan-first and QA rules.
- Business memory and knowledge base; website previews with versions; read-only database connections; workflow webhooks.
- Usage & billing page, plan quotas, spending warnings, message search, edit last message, data export, security headers, rate limits, unit tests and CI.
- Custom agent builder.
- Public website pages: Features, AI Agents, Integrations, Use cases, Pricing, About, Contact.

## Earlier
- Ask Baba on Claude Managed Agents, Supabase database and auth, Google (Gmail, Drive, Calendar), scheduled workflows, everything manageable from the chat.
