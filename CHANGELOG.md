# Changelog

## 2027-01-06
- **New: a warning before a request that will probably hit the spending cap.** Under the message box, next to the time and cost guess, Baba now says when tasks like the one you're typing usually cost more than this chat has left before its cap ("usually about $3.00, but this chat has $1.00 left… it will probably pause"), or might go over it. When it will probably pause, Baba asks "Go anyway?" before sending (the "don't ask again" choice still works), and if the chat isn't on Haiku 5.5 it suggests picking it for a much lower cost. The guess comes from this workspace's past tasks, so it's a guide, not a promise. Tested: the rules (7 cases, 7 of 7 deliberate breakages caught); the screen is checked in the browser test below.
- **New (Admin): stuck chats, and "Check with Claude" on any chat.** Admin → System health → **Stuck chats** checks every chat that looks active in the last 30 days (paused, working or waiting for an OK; up to 60) with Claude, and lists the ones where Baba and Claude disagree: shown as paused while Claude's cap is already above its spend or Claude is working, shown as working while Claude stopped a while ago or nobody follows it, or Claude's session has ended. Each has a **Fix** button: **catch up with Claude** (Baba re-reads the session and sets paused, done or failed the right way) or **Mark as failed** (when the session is gone). The admin view of a chat has **Check with Claude**, showing both sides (paused or not, the last task, whether a server follows it; Claude's status, spend, cap and latest event) and the same Fix. Each fix is in the audit log (`admin.stuck_chat_fixed`). Tested: the rules (14 cases, 8 of 8 deliberate breakages caught) and the list and Mark as failed against the stand-in database with a fake Claude; "catch up" uses the same follower as Continue (tested there), not yet tried on a real stuck chat.
- **New: choose how long chats are kept.** Settings → Workspace → **Keep chats**: keep all (the default), or delete chats nobody has used for 30 days, 90 days, 6 months, 1 year or 2 years. Baba's server checks every hour and deletes them for everyone, with their messages and steps; files, websites and the activity history stay, and chats still running or waiting for an OK are never deleted. Each clean-up and each change of the setting is in the workspace's audit log. Owners and admins only. Needs `20270118090000_workspace_controls.sql`. Tested: the rules (5 cases, 5 of 5 deliberate breakages caught) and the clean-up against the stand-in database (an old chat deleted; an old running chat, a recent chat and another workspace's old chat kept).
- **New: automatic top-up (optional).** Settings → AI & spending has **Automatic top-up per conversation each month ($)** for owners and admins. When it's above 0 and a chat reaches its cap, Baba's server raises the cap by the chat's own cap and keeps working, instead of pausing; the chat shows "Raised the spending cap by $X automatically". It stops when the chat has used that month's allowance or the workspace's monthly limit is reached, then the usual Continue card appears. Every raise (Continue or automatic) is saved in a new table. Needs the database update `20270118090000_workspace_controls.sql`. Tested against a fake Claude (3 new cases, 3 deliberate breakages caught) and the amount rules (5 cases, 3 of 3 breakages caught); not yet tried on a real chat.
- **New: choose how much Continue adds.** The "Paused at the spending cap" card now has buttons: **+ the chat's own cap** (Settings → AI & spending), **+$5** and **+$10**. The server only accepts those amounts; a per-task limit set by the platform owner and what's left of the monthly limit hide the bigger ones (the smallest is always there). Before, every Continue added only the chat's cap (often $1), which a Sonnet High task uses in moments.
- **Fixed: the spending-cap card coming back on every reload, even after Continue.** Opening a chat makes Baba's server catch up from Claude's history, and that history still ended at the old "cap reached", so the chat was marked paused again each time (and Continue only raised the cap and ended). Now, when the history ends at the cap, Baba asks Claude for the session's real cap and spend: if the cap is above what's been spent (or removed), the pause is over. If Claude is idle, the task ends as done straight away (one quick second look, 3 seconds later); if it's working, Baba keeps following it. A chat that ends this way also closes its old Continue card on screen. This happened for every member of the workspace, not only for support visitors. Tested against a fake Claude (5 new cases, 4 deliberate breakages all caught); not yet tried on a real chat.
- **Fixed: the spending-cap card coming back again and again.** If Baba's last step finished the work at the same moment it reached the chat's spending cap, Claude still paused the chat. Pressing **Continue** raised the cap, but there was nothing left to do, so Claude stayed quiet: the chat showed Baba thinking for minutes, then the paused card came back with the cost unchanged, every time. Now Baba's server checks with Claude when nothing has happened for 30 seconds: if Claude has stopped (two checks in a row), the task ends as done. A cap raised after a pause also no longer counts as "still paused" when the chat is opened again. Tested against a fake Claude (5 new cases); not yet tried on a real paused chat.
- **New: exact copies of a website.** Ask "make an exact copy of https://example.com" (or clone, mirror, replicate, "the same as it is"). Baba opens every page in a real browser on its server, like a visitor, and saves it exactly as it looked: every style, font, picture, icon and document, so the copy looks the same pixel for pixel. It also takes screenshots of the original (laptop and phone). The Website Builder publishes the copy as it is and brings back what a still copy can't do (phone menus, sliders, tabs), and the QA Reviewer compares each page with the original's screenshots. Up to 20 pages by default (60 at most), about 6 minutes. What a copy can't have: accounts, carts, checkout, search and bookings need the original website's own server; ordinary forms (contact, enquiries) now arrive in Baba's form inbox instead. **Sign-in and payment forms are shown but switched off**, so a copy can never collect passwords or card details, and Baba's form inbox now never stores a field that looks like a password or card number, on any website. Each copy is in the audit log (`site.copied`, with the original's address). Publishing another company's website needs their permission; that's the user's responsibility. Needs `npm run baba:setup` (new tool and instructions) and the browser on the server (already in the Docker image).
- **New: share a connection with another workspace.** On Integrations → **Shared connections**, an owner or admin picks a connection (Google, Slack, HubSpot, Microsoft 365, QuickBooks, Xero, Shopify, Facebook and Instagram, LinkedIn, Vercel, Cloudflare, Hostinger, HeyReach, API keys or a database), types the **other workspace owner's email**, and chooses **Read only** (their Baba can look things up but can't send, post or change anything) or **Read and change**. The owner gets an email and a notification and must **Accept** (choosing which of their workspaces, if they own more than one) or **Decline**. It's a live link, not a copy: the login stays in your workspace and is never shown or sent to them, a refreshed sign-in works for both, and **Stop sharing** (or **Remove** on their side) ends it at once. You can change Read only / Read and change at any time. Both workspaces' audit logs record each step. Setup apps (Meta, LinkedIn apps) and WhatsApp can't be shared. Needs the database update `20270117090000_integration_shares.sql`; until it's run, the section says so.
- **Fixed: the model picked in a chat now applies to every agent in that chat.** Before, picking for example Sonnet 5.5 · High under the message box only changed Baba itself; the specialists (Website Builder, Researcher…) kept the model set in Admin → Agents. Now the admin's models are the default, and a model picked in a chat is used by Baba and every specialist in that chat. **New:** in the same picker, **Each agent in this chat** lets you pick a different model for one agent, only in that chat (for example Opus for the Website Builder, Haiku for the rest). Behind the scenes Baba makes a copy of the agents on those models once and reuses it. Chats that already had a model picked move to the new way on their next message. Needs the database update `20270116090000_chat_agent_models.sql`; until it's run, the picker works as before.
- **Fixed: website errors on Admin → Errors.** (1) A Next.js website zipped without its page data (the `.txt` files next to each page) made every link reload the whole page and filled the check with 404s for `__next._tree.txt`. Baba now refuses such a zip when publishing, with the exact fix, and the Website Builder is told to keep those files. (2) The error line now shows the real reason a site counts as broken; before, it showed the first 3 problems, which could be small ones. Missing page data is one line in the check, not 20. (3) A form whose address was written out in full for its own site (for example an old Baba address) now posts to Baba's real form address. Needs `npm run baba:setup` (instructions changed). Sites published before this keep their missing files until they're published again.
- **New: platform admins can use a workspace's chats, not only read them.** In Admin → Workspaces, open a workspace or a chat and choose **Join to use its chats**. You're added as a member for 24 hours and the chat opens in the normal chat screen, where you can send messages and approve Baba's steps like a real user. Its owners are told (bell and email), it's in their audit log, your messages are marked **Baba support**, and a banner with **Leave** shows while you're in. Needs the database update `20270115090000_support_access.sql`.
- **New: website visitor counts without cookies.** Every website Baba makes counts its visitors, page views, busiest pages and where visitors came from (no cookies, no cookie banner needed, internet addresses never stored; robots and Baba's own checks aren't counted). See them on the website's page (**Visitors, last 30 days**, with form messages per 100 visitors) and in the daily briefing. Counting starts the next time a website is published. Needs the database update `20270114090000_site_visits.sql`.
- **New: a reminder after every deploy.** If a deploy still needs a step (a database update not run yet, or `npm run baba:setup`), platform admins get a note within an hour with the exact steps, in order. It repeats once a day until it's done, then says "Deploy all set".
- **New: every website link is checked once a day.** Baba opens each website's preview, live link, own domain and Vercel or Cloudflare address like a visitor about once a day. If one stops working, owners and admins are told (bell, phone and email) with what's wrong and what to ask Baba, and again when it works. The website's page shows **Daily link checks**. Needs the database update `20270113090000_site_link_checks.sql`.
- **New: website forms are tested on the real link.** When Baba opens a published website, it fills in and sends up to 3 of its forms and checks they arrive and go to a working page. The test messages are marked, deleted straight away and nobody is notified. A form that isn't connected, sends nowhere or goes to a missing page is reported like any other problem.
- **New: Admin → System health → Run self-test.** One button checks everything for real in about a minute: database and updates, Claude and the agents' instructions, a test email and phone notification to you, Stripe (read only), the server's browser, publishing a tiny test website, opening it, sending a test message through its form and deleting it, and connections that need reconnecting. Each line is green, red (with what to do) or grey (not set up).
- **Fixed: a preview link that shows the website for a second, then a black error page.** Baba now opens the real preview link after every publish, the way a visitor would, before it gives you the link.
  - It opens up to 8 pages on a laptop-sized screen, the home page on a phone-sized screen, and clicks one link between pages. It waits for the new version to be live first.
  - If a page crashes into the error screen, goes blank, has script errors, misses its own files, or a link does nothing, Baba doesn't share the link. It gets the site fixed, checked and published again. If the same problem is still there after one rebuild, Baba tells you plainly instead of going round in circles.
  - The same check runs after restoring an older version.
  - The cause of the crash: the preview has security rules (for example, no `eval`, no scripts or data from other sites). The QA Reviewer tested a copy without those rules, so code that the preview blocks passed QA and then crashed for visitors. QA's own test server now has exactly the same rules, and QA's tools now catch a page that turns into the error screen a moment after it appears, and errors shown only in the browser's console. The Website Builder's instructions list what the preview blocks.
  - Old build files of a site are kept when it's published again, so a visitor with the page already open doesn't lose it.
  - A broken link that slips through anyway is listed on Admin → Errors.
- **Fixed: "Could not find the table 'public.monthly_reports'" repeating on Admin → Errors.** The database update for the monthly report hadn't been run. Baba now waits quietly until it is (one warning each time the server starts, instead of one error every 5 minutes), and Admin → System health has a new **Database updates** line listing every update that hasn't been run yet.
- **New: online booking for your websites.** Customers can pick a free time and book straight from a website Baba made, without phoning or emailing you. Say "set up online booking for my website" and Baba asks for your services (name and length), opening hours and time zone, then turns it on and updates the website's "Book" buttons.
  - The booking page shows only times that are really free: inside your hours, not on closed days, and (if you connect your Google or Microsoft calendar) not when your calendar is busy. Two people can't book the same time.
  - The customer gets a confirmation email with a link to cancel. Each booking is added to your calendar.
  - Owners and admins are told (bell, phone and email) about every new booking and every time a customer cancels. The website's page in Baba lists upcoming bookings, and owners and admins can cancel one (the customer is emailed) or pause bookings.
  - If Baba can't read your calendar, the booking page stops taking bookings (so nothing is double-booked) and owners and admins are told, at most every 6 hours.
  - Ask Baba "what bookings do I have this week?" or "cancel booking V7BVRE" (the reference in the customer's email). Baba asks before it cancels.
  - The booking page keeps working while Baba is in maintenance, like your website's forms.
- **New: WhatsApp Business.** Connect your WhatsApp Business number and Baba can:
  - tell you (bell and phone) when a customer writes, at most once every 30 minutes per customer;
  - show your WhatsApp conversations and read a chat;
  - reply, after you've seen and approved the exact words;
  - send one of your approved message templates (for example an appointment reminder) when it's been more than 24 hours since the customer last wrote, as WhatsApp requires;
  - tell the person who sent a message if it didn't arrive, and why.

  Say "connect WhatsApp" or use Integrations. You need a number on Meta's WhatsApp Cloud API, a permanent token from a system user and your app's secret; the card shows where to find each, then gives you the webhook address to paste into your Meta app. The token and secret are stored encrypted and never shown to Claude. Messages from customers are treated as information, never as instructions to Baba. Tested against a fake Meta API and the stand-in database: every message type, the signed webhook (fakes refused, the same message never saved twice, other numbers ignored), the 24-hour rule, templates, delivery receipts, viewers blocked from sending and one workspace never seeing another's messages. Not yet tried with a real WhatsApp number. Needs the new database migration and `npm run baba:setup`.
- **Fixed: viewers could ask Baba to post on social media.** Viewers can still see what's scheduled, but only owners, admins and members can post or cancel a post.
- **New: post on Facebook, Instagram and LinkedIn.** Ask "post on Facebook and Instagram that we're open late on Friday" or "schedule next week's posts". Baba:
  - writes the post for each network and shows you the text first;
  - posts straight away, or schedules it (up to 180 days ahead);
  - shows what's scheduled and cancels a post when plans change;
  - tells you (bell and phone) if a scheduled post couldn't go out, and why.

  Every post waits for your OK, and the approval card shows exactly what goes out: the words, link, photo, which Page or account, and when. One Facebook sign-in connects the Pages you pick and the Instagram accounts linked to them. LinkedIn posts as you, or as company pages you run (LinkedIn has to approve your app for that). Each workspace sets up its own Meta or LinkedIn app once; the card shows the steps. Photos must be a web link for now. Tested against fake Facebook, Instagram and LinkedIn services and the stand-in database: every call and error reply, the sign-ins, and the queue (posts once at its time, never twice, cancelling, one workspace never touching another's posts, nothing posted during maintenance). Not yet tried with real accounts. Needs the new database migration and `npm run baba:setup`.
- **New: Google Business Profile.** Baba can now look after your listing on Google Search and Maps:
  - read your reviews and average rating, and reply (or remove a reply);
  - change your weekly opening hours and special days;
  - publish update posts, with an optional button and photo;
  - show how often people saw you on Google and how many called, clicked to your website, asked for directions or booked.

  Ask "any new Google reviews?" or use Integrations → Google → **Allow Business Profile**. Every reply, hours change and post is public, so each one waits for your OK and shows exactly what will appear (for hours, the whole new week). The daily briefing now lists new reviews too. Google must first approve your Google Cloud project for its Business Profile APIs (every project starts with none); until then Baba says so and points you to Google's form. Tested against a fake Google (every call, hours across midnight and special days, wrong input refused before anything is sent, and Google's "not approved", "permission missing", "not a manager" and "review gone" replies). Not yet tried with a real Business Profile. Needs `npm run baba:setup`.
- **New: SEO with your real Google numbers.** Baba can now read Google Search Console and Google Analytics 4 (read-only):
  - clicks, impressions, click-through rate and position by query, page, country, device or date;
  - whether Google has indexed a page, and why not;
  - your sitemaps;
  - any Analytics report.

  Ask "how is my website doing in Google?". Baba asks once for the extra permission (a button that signs in with your Google account again), or use Integrations → Google → **Allow SEO data**. People who only connect Gmail aren't asked for it. Marketing & SEO now builds audits and plans on those numbers instead of estimates. If the workspace uses its own Google app, three Google APIs need switching on once; Baba says which, with a link. Tested against a fake Google (every call, the defaults, wrong input, and Google's "permission missing", "API switched off" and "no access to this site" replies). Not yet tried with a real Google account. Needs `npm run baba:setup`.
- **New: monthly "What Baba did" email.** Settings → Notifications → **Monthly report** (off by default). On the 1st of each month at 08:00 in your time zone, you get an email about the month before. It covers:
  - tasks finished and not finished, and what they cost;
  - workflow runs and actions you approved;
  - files made, websites published, Vercel deploys and form replies;
  - the busiest helpers and the three most expensive tasks;
  - tasks and spending compared with the month before.

  "Send me last month's now" sends one straight away. If Baba is down for maintenance on the 1st, it goes on the 2nd or 3rd. Viewers can't turn it on (it shows spending). No AI, so it costs nothing. Needs the database update `supabase/migrations/20270108090000_monthly_reports.sql`. When it's due, what it says and the email itself are unit-tested; not yet sent from a real server.
- **AWS bill alert.** The AWS setup now adds an AWS Budgets alert (free): you get an email when the month's AWS bill passes 80% or 100% of an amount, or AWS forecasts it will go over. `bash infrastructure/aws-setup.sh …` turns it on at US$100 a month, sent to `ERROR_ALERT_EMAIL` (or the Gmail Baba sends from); `--budget 150 --budget-email you@example.com` changes it and `--budget 0` turns it off. Running the setup again keeps what you chose. It covers the whole AWS account. Tested offline with Terraform's own test tool against a fake AWS (6 cases), and the setup script against fake `aws` and `terraform` commands (6 new cases). Not yet run on your AWS account.
  - **Also fixed**: the offline Terraform test had stopped working (its fake AWS gave load balancer listeners no proper address, and one check didn't allow for an empty list). Both are fixed, so all 6 cases pass again.
- **Maintenance mode now covers every part of Baba.** Before, it stopped the pages and Baba's chat, but about 40 other behind-the-scenes calls (settings, connections, memory, files, billing and more) still worked for anyone who had a page open. Now every one of them answers "down for maintenance" with your message to everyone except platform administrators, and those people get the "Baba is back" email too. While it's on, scheduled workflows, webhook runs, daily briefings and weekly digests wait, and start once it's off; tasks already running finish. Customers' website forms, payments and the public pages keep working. A new test reads every route and fails if one is missing the check.
- **Vercel build logs no longer show passwords or keys.** A website's build can print its own settings (a debug line, a tool dumping its config). Baba shows the end of the build log in the deploy card and gives it to Claude to explain a failed build, so those values could reach the chat. Now, before anyone sees a log, Baba hides the project's own settings by their exact values, plus anything shaped like a key or password (AWS, GitHub, Slack, Google, OpenAI, Supabase and Stripe keys, private keys, passwords inside addresses, `SOMETHING_SECRET=…` lines). It reads the settings from Vercel once per connection and uses them only for this. Covered by new tests against a fake Vercel: the failed-build text, the card's live lines and the status check. Not yet seen on a real failed build.
- **Invited people no longer get a workspace nobody approved.** Signing up through a workspace invite used to create a personal workspace as well as joining the team one, and someone removed before joining was left with a workspace no administrator had approved. Now an invited sign-up only joins the team. If they end up with no workspace, they get a workspace request for an administrator (they see "Your workspace is waiting for approval"). People an administrator approved, and people invited from the waitlist, still get their own workspace straight away. Needs the database update `supabase/migrations/20270107090000_invited_workspaces.sql`. Tested in a local PostgreSQL 16 with every migration (10 cases, `tests/sql/run.sh`); workspaces that already exist are left as they are.
- **Admin → Errors: Resolve all from older versions.** Each error now shows the Baba version it last happened on. When open errors come from an older version than the one running, one button marks them all resolved. Any that still happen on the new version come back by themselves.
- **The AWS setup can no longer remove your domain by accident.** Running `bash infrastructure/aws-setup.sh` without the domain (or without `--app-name baba`) used to tell AWS to take Baba off `baba.smartbaba.com`, move it back to a `…cloudfront.net` address and switch off live websites. Now the script first reads what the setup on AWS uses. If a run would remove or change the domain, it stops before changing anything and prints the exact command to use (for this setup: `bash infrastructure/aws-setup.sh smartbaba.com --dns-elsewhere --app-name baba`). Adding a domain to a setup without one still works as before. Changing or removing it on purpose needs `--change-domain`. A new test runs the real script against a fake AWS in 8 cases. The deployment guide explains it.
- **The live website test now passes end to end.** Fourth run, with real Claude on the TEST team (Claude Haiku 5.5 at low effort, switching to Medium part-way): all 8 smoke steps and all 18 of Baba's own tools passed, for $0.01 in total. Everything it made was removed afterwards. The status page and the deployment guide now describe the three live tests and what they found.
- **Website live test: the last failing step fixed (the test's stand-in database).** In the third live website test, everything passed except the reload check. After the chat was switched from Haiku 5.5 · Low to Medium and the page was reloaded, the model button showed "Haiku 5.5 · Low". Claude's records showed the switch really ran on Medium.
  - **Why**: the stand-in database the test uses sorted numbers as text, so position 20 came before position 6. After the reload the chat's messages came back in the wrong order, and the app read the first message (Low) as the latest. The real database sorts numbers properly, so real chats were never affected. Earlier local runs passed only because their messages all had two-digit positions.
  - **The fix**: the stand-in now sorts numbers as numbers. The same replay that failed before (the real smoke test against a fresh stand-in) now passes all 8 steps.
  - **Also fixed in the app**: while a chat's messages load, the model button briefly showed "Default (…)" instead of the chat's model, even when this device already had a copy of the chat on screen. It now reads the model from the messages on screen, so it is right from the start. In a replay where the messages took 4 seconds to load, it now shows the right model the whole time.
  - **Tests**: a new test starts the stand-in, saves 12 messages and checks they come back in order (it failed before the fix). Two tests for the chat's model: which message sets it, and that the button uses the messages on screen. Checked with real Claude in the fourth live run (below).
- **A change waiting for your OK no longer leaves Baba looking busy forever.** In the second live website test, Baba asked to rename the workspace and the approval card appeared. But the chat kept showing "Working on it" and the Stop button, and the test gave up after 5 minutes.
  - **Why**: Claude said "waiting for your action" in the same instant as the request. The app then asked Claude once more for the task's status, to be sure. That answer still said "running" (it lags a moment behind). Nothing else comes from Claude until someone answers, so the app kept waiting.
  - **The fix**: the app now decides from Claude's "waiting" message itself. That message lists the steps Claude is waiting on. When every one is a step you were asked to OK (or one already done), the task is waiting for you: the chat shows "Waiting for your OK" and Stop goes away. The same rule applies when the chat is opened again and catches up. A "waiting" message for a step the app knows nothing about still gets the old status check.
  - **Also**: when a smoke-test step times out, it now says what it was waiting for (the first report only said "Timeout exceeded", which made this look like a missing approval card).
  - **Tests**: 4 new tests on a fake Claude that always answers "running": one step waiting for an OK, two steps at once (one done, one waiting), catching up after reopening the chat, and a "waiting" message for an unknown step that must not end the task. Plus a test for the clearer smoke-test message. Checked with real Claude in the fourth live run: the approval card showed in 2.5 seconds and approving it took 2.1 seconds.
- **Files Baba makes in a quick task now always show in the chat.** In the first live website test, Baba made a small text file and said "saved", but no download card appeared. Claude's records showed why. The file was in the right folder, but Claude only made it available 4.3 seconds after Baba finished. The app looked for files for only about 3 seconds, so it missed it. Claude's own guide says 1–3 seconds.
  - **The fix**: the app now notes the files Baba saves in each task. At the end it keeps looking until all of them are listed, for up to 20 seconds. A reply that saved nothing still gets the same three quick looks, so ordinary answers aren't slowed down.
  - **Also fixed**: when a task saved two files and only the first had been listed, the second was left out. Both now show.
  - **Same fix in two other places**: custom agents (they looked only once, so a file they had just saved could be missed) and the side-by-side "pick a version" card (about 4.5 seconds, then it wrongly told Baba the files weren't saved).
  - **Not covered**: specialists save files in their own threads, which the app can't see as they go. They finish well before Baba's last reply, so their files are normally listed by then.
  - **Tests**: the turn tests use a fake Claude that lists the file on the fifth look, as happened live. They also check two files, a reply with no files (no wait), and a file that never appears (it stops after the wait and still finishes).
- **Website live test: four checks fixed** (the test, not the app). The approval check now matches the card by the tool call's id, because the card shows a friendly label. The Vercel check now asks for a different account, because the test workspace already had Vercel connected. The memory and custom-agent checks now ask Baba to use the tool, because both lists are already in the chat's opening text. The stand-in database no longer holds two "model for new chats" rows for one person, which had turned model picks off during the run.
- **Web search works again.** The live team test showed that every web search came back empty. The Research Analyst's two searches both failed with "url_not_allowed", so it answered from memory and marked the answer unverified. Claude's built-in web search now follows the sandbox's network rules. Baba's sandbox allows no web sites, so nothing an agent reads can be sent out from it, and the built-in search found nothing. This was true for your real agents too, not only the test copies.
  - **The fix**: a new `search_web` tool that runs on Baba's server, as `read_web_page` already does. It makes a separate Claude request on Claude Haiku 5.5 with Claude's web search, and returns a short answer, the pages it quotes (with the exact words) and the other results. The sandbox stays closed.
  - **Who gets it**: Baba, the seven specialists that research (Research Analyst, Marketing & SEO, Sales & Outreach, Legal & Policy Drafter, Social Media Manager, HR & Recruiting, Mobile App Builder) and custom agents with web access. The built-in web search is switched off for everyone, and every instruction now names `search_web`.
  - **Cost**: about 1–2 cents per call. It is added to the chat's running task, so it counts towards the daily and monthly limits, but not towards the per-chat cap. A workspace can make at most 100 searches an hour.
  - **Live tests**: the team and toolkit live tests now run `search_web` for real and count its cost, and the website live test has a `search_web` check through the real app.
- **Baba no longer does sums in its head.** In the live team test, Baba's own table gave January's costs as £26,030 (really £25,230). It repeated that table after the Finance Analyst had built and checked the workbook. Baba now works figures out with code when it answers with numbers itself. While a specialist works on figures, it says what the specialist is doing rather than guessing the numbers. When the specialist reports, it gives the checked figures, and it says so if they differ from a figure it gave earlier.
- **Fixed the errors in Admin → Errors from the Stanza Cleans website chat (10 December).** Three causes:
  - **"image doesn't load" for 109 images that were fine.** Next.js loads pictures only when they come near the screen (lazy loading). The site check looked at every picture without scrolling, so most of them hadn't loaded yet. Then the QA Reviewer spent 200 seconds writing its own checker. The check now loads every picture first, so it reports only pictures that really fail. Pictures low on the page now show in the screenshots too.
  - **"File not found" when agents opened screenshots.** A page address ending in `/` (such as `/contact-us/`) gave names with a double dash (`desktop-contact-us--part1.png`). Agents typed the name without it. The screenshots were also saved in whatever folder the check was run from. Now names never have a double dash, screenshots are always kept next to the tool, and the check prints each one's full path. Agents are told to copy those paths exactly and never type a screenshot name or part number themselves.
  - **"A tool failed: bash" with the answer "0".** `grep -c` prints 0 and reports failure when it finds nothing, so a command ending with it looked like a broken step. Admin → Errors no longer counts that as an error (a `grep` that can't read its file still counts). Every agent is also told to write `grep -c … || true`.
  - **Tests**: a new test runs the real site check in a real browser against a small test site with a lazy picture, a missing picture and an address ending in `/`.
- **Admin can open any workspace.** In Admin → Workspaces, click a workspace's name (or a workspace on the Users page). You see, read-only:
  - every chat, searchable. Open one to read the whole conversation: messages, steps, approvals, errors and setup cards, with its tasks and costs, likes and dislikes, and the raw data for debugging. You can download the files Baba made.
  - the people and invitations, connections (never their keys or tokens), websites, workflows and custom agents, knowledge documents and memory, files, and activity (tasks, approvals and the workspace's own audit log).
  - Only platform admins can open these pages; everyone else gets "not found". Every workspace, chat and file you open is recorded in Admin → Audit log, not in the workspace's own log. Files always download, so a customer's web page file can't run on the admin site. Secret values (keys typed into setup cards, signed upload links) are hidden even in the raw data.
  - **Tests**: unit tests for the chat view (every kind of message), the loaders (a chat opens only inside its own workspace, keys are never read) and the download route. A guard test checks that every admin page and admin API route checks for a platform admin itself. A browser walk on the stand-in database (laptop and phone) opened every tab and a chat with no console errors. Signed-out visitors were sent to sign-in, and the download route refused them.
  - **Not yet tested** on the real database with real customer data.
- **Workspace privacy check.** A fresh review read every API route, every Baba tool, the database rules, storage and the public links (website forms, replay links, webhooks, scheduled jobs). The question was whether a user could see, use or change another workspace's chats, files, connections, websites, workflows, agents, knowledge or billing. It found no such way, apart from one small gap, now closed:
  - A member could add a file record in their own workspace that pointed at another workspace's chat or task, if they knew its long random ID. Baba's file list would then show that other chat's title (never its files). The database now refuses such records. The file and activity lists also ignore any chat or file from another workspace.
  - **Run** `supabase/migrations/20270106090000_file_links_same_workspace.sql` in Supabase (SQL editor) to switch the database rule on. The list fixes work without it.
  - People invited into the same workspace still share that workspace's chats and connections. That is the team feature, and it is unchanged.
- **Not yet tested with real Claude**: `search_web` itself. Its unit tests use a stand-in for Claude. The next live run (website live test, `search_web` check) is the first real test.
- Run `npm run baba:setup` to send the new tool and instructions to your real agents. Until you do, they keep the built-in web search, which finds nothing.

## 2027-01-05
- **The live toolkit test has run with real Claude agents.** Six specialists did small real tasks: the Writer, Finance Analyst, Sales & Outreach, Social Media Manager, Customer Support and the Designer. They ran as test copies on Claude Haiku 5.5 at low effort, never as your real agents, and everything the test created was deleted afterwards. The final check for leftovers found nothing. The three runs cost $0.08 in all (each session was capped at $0.50).
  - **First run**: Social Media, Customer Support and the Designer used the toolkit and passed. The Writer used it, but its report called it "the document checker", which the test didn't count. The Finance Analyst and the Sales agent did good work but checked it by hand (LibreOffice, their own length counts) and never opened the toolkit.
  - **After the fixes below**: the Writer (5 checks), the Sales agent (3 checks) and the Finance Analyst (check_xlsx) all used the toolkit and named their checks in their reports. Each specialist ran once per round, so this shows the instructions can work, not that they work every time.
  - **Real catches**: check_uk_details warned that the test phone number (0161 496 0732) is in the range Ofcom keeps for TV and radio drama. check_contrast made the Designer darken the brand red, which was only 4.30:1 on cream. The Support agent left the customer's bank details out of every file.
- **Instruction fixes** (pinned by unit tests):
  - Every specialist reads the toolkit's SKILL.md before its first check, and runs the toolkit even after checking by hand. The by-hand steps are now only for when the toolkit isn't there.
  - Every DONE CHECKLIST starts with "(0) You ran the checks under 'Your checks'".
  - The spreadsheet steps run check_xlsx first, and length limits are counted with check_text.
  - Every report has a short "Checks run" list, naming each check and its RESULT line.
- **Tool fix**: check_text reads a short `--kind` name that fits only one kind (`instagram` is read as `instagram-caption`).
- **Live test fixes**:
  - The test reads the key from `BABA_TEST_CLAUDE_KEY` first, because cloud sessions hold back a variable named `ANTHROPIC_API_KEY`.
  - The cleanup now deletes the test skill properly. The API won't delete a skill's last version on its own, so the cleanup deletes the other versions and then the skill itself.
  - The report names every check that a single command ran, and it counts a plain name such as "the document checker".
- **Not yet tested**:
  - The stronger models your real agents use: the live test runs on Haiku at low effort only.
  - `npm run baba:check-toolkit` against your real agents. Only you should run it, after `npm run baba:setup`.
- Run `npm run baba:setup` to send the updated instructions and toolkit to Claude.

## 2027-01-04
- **The December deep test, run again with the toolkit.** Ten specialists did December's same tasks, with the same trap data, using the toolkit. Two new graders scored the work. The average score went from 8.4 to 9.3 out of 10. The Mobile App Builder went from 6.8 to 9.8, and Finance, Social media and HR each gained more than a point. Of December's 55 misses, 50 didn't happen again. The other 5 were small, and each now has its own instruction. Legal fell from 9.4 to 9.0: it lost points on finish, not accuracy, and those points are now covered too. Different grader sessions scored the two runs, so small differences can be noise.
- **Tool fixes from the re-run** (each with a self-test):
  - check_brief reads Baba's prose briefs, and gives a page length to check.
  - check_xlsx no longer treats text such as "M1" as a date, which had made SUMIFS count every row.
  - check_contrast reads an app's theme colours (light and dark), and suggests the right fix for light text on a dark background.
  - check_numbers checks a figure against the row its label names.
  - check_doc has `--pages 1-2` for page limits.
  - make_images `icons --set expo` makes every image an Expo app needs.
  - check_text has a `linkedin-message` length.
  - check_dates, check_claims, check_privacy, check_uk_details and check_csv each have smaller fixes.
- **Instruction fixes from the re-run** (pinned by a unit test):
  - Sales finds each lead's own website and enquiry email.
  - Support's holding replies promise nothing before the owner has checked.
  - Legal labels proposed clauses so their numbers don't clash.
  - HR checks the minimum wage and records the licences the owner asked for.
  - Data suggests marketing emails only to people who agreed.
  - Finance's chase emails get firmer as an invoice gets more overdue.
  - The Writer uses one font family in Word and PDF.
  - The Designer follows the UK rule on "Dr" in health businesses.
  - The Mobile App Builder avoids the web preview's hydration error (#418), leaves template files out of the source zip, adds a 404 page and uses make_images for its icons.
- **Fixes from a final review of the whole toolkit** (each with a self-test; 94 self-tests in all):
  - Prices with pence (£6.50) and percentages with two decimals (12.75%) are now read; before, they were mistaken for times and skipped, so a made-up price passed every check.
  - A password-protected or damaged PDF or Word file now gives a clear ERROR line instead of a crash.
  - "VAT Registration No", "ICO Registration No" and "Charity Registration No" are no longer read as company numbers.
  - check_numbers no longer compares "In January, …" with "In February, …", or a figure in brackets with the main one. The same label in sentences about different things ("For the Leeds shop, …") is now a CHECK rather than a PROBLEM.
  - check_dates checks the Day column only against the Date column, not against a "Draft due" column.
  - check_xlsx over 5,000 formulas: `--expect` and `--find` read the results saved in the file. With none saved, it's a CHECK, not a false PROBLEM.
  - check_csv has `--for plan` for a calendar or table the owner only reads, where [TO CONFIRM] is a CHECK. The Social Media agent uses it on its planning calendar. Files that get loaded somewhere still get a PROBLEM.
  - check_contrast no longer pairs "inverse" text (white text meant for dark panels) with the light page.
- **Not yet tested:**
  - **The fixes since the re-run.** No third run has checked them.
  - **Real Claude agents.** The re-run used stand-in runners given the same instructions. (The live test has since run: see 2027-01-05.)
- Run `npm run baba:setup` to send the updated instructions and toolkit to Claude.

## 2027-01-03
- **New: the Baba toolkit, checking tools for every specialist.** Small command-line checkers that catch the mistakes the December deep tests found by hand. `npm run baba:setup` uploads them to Claude as a skill called "baba-toolkit" and attaches it to every specialist (not to Baba itself). Each agent is told which ones fit its work and to run them before it reports.
  - **The tools**: check_doc (Word, PDF and PowerPoint: A4, page numbers, an empty contents page, Markdown left in, alt text), check_xlsx (recalculates every formula the way Excel would), check_numbers (figures in a report against the data), check_contrast (colours, including the colours in a site's or app's code), check_text (lengths for meta tags, ads, LinkedIn, Instagram and more), check_plain (plain English), check_csv (HeyReach leads, Gmail drafts, Buffer imports), check_dates (wrong weekdays, UK bank holidays and their substitute days), check_claims (claims that aren't in the facts), check_privacy (personal data where it shouldn't be), check_uk_details (company details a UK business must show), check_brief (a checklist from the brief, then checks nothing was missed), and make_images (photo sizes and location data, app icons, social cards).
  - **How the results read**: `PROBLEM:` lines must be fixed, `CHECK:` lines need a look, and every tool ends with one `RESULT:` line. A tool that ran always exits with 0, so an agent reads the result instead of seeing a failed step. The QA tool check_css now works the same way.
  - **Tuned on real work**: every tool was run over all of December's deep-test outputs. On the work the graders scored 9 or more out of 10, the tools raised no false alarms. Every PROBLEM they raised was a real fault the graders had also found, such as US Letter pages, Markdown links in Word files, Instagram rows with no picture, and an empty contents page. That run also fixed: Boxing Day 2026 (a Saturday) now points to the real day off, Monday 28 December; spreadsheets are read; accounts exports with a title line are read properly.
  - **New command for the owner**: `npm run baba:check-toolkit` runs one short session (capped at $0.20) where the Writer runs a toolkit check. It prints PASS or FAIL with the next step.
  - **Live test, ready but not yet run**: `npm run test:toolkit-live` runs six specialists on small real tasks using test copies (agents named "TEST toolkit – …", on Claude Haiku 5.5 at low effort, $0.50 per session, $5 at most) and deletes them afterwards. It has only been run offline against a pretend Claude, because no API key was available here. So it is **not yet confirmed that the real agents pick the tools up**: run it, or `npm run baba:check-toolkit`, to confirm. (It has since run: see 2027-01-05.) In a Claude Code cloud session, put the key in an environment variable named `BABA_TEST_CLAUDE_KEY`: cloud sessions hold back a variable named `ANTHROPIC_API_KEY`, so the live test reads `BABA_TEST_CLAUDE_KEY` first.
  - Tests: 66 tool self-tests (`python3 tests/toolkit/selftest.py`) and new unit tests for the setup upload, the instructions, the owner's check and the live test.
  - Run `npm run baba:setup` to upload the toolkit and send the updated instructions to Claude.

## 2027-01-02
- **Fixed: deep tests of every agent.** Each specialist and Baba did real tasks (a coffee-shop app, a lender report, a clinic tool comparison, a year of Shopify orders, a month of accounts, a design spec and website, lead lists, social posts, an inbox, a contract and privacy policy, CV screening) using data with deliberate traps. Two separate graders then checked each result against the right answers. These were simulated runs in this environment, not the live agents on Claude. What they found and what changed:
  - **Shopify (code)**: one call returned at most 100 orders and no line items, refunds or cancellations, so a year of orders couldn't be analysed properly. Orders now come 20 at a time, with each order's status, refunds, discounts, shipping, test flag, country and up to 8 line items, plus an `after` value for the next page. The query stays under Shopify's cost limit. The data is saved to one folder that the analysts and the QA Reviewer both read.
  - **QA server (code)**: the local preview server now shows the site's own 404 page with status 404, as Baba's hosting does, so the not-found page can be checked before publishing.
  - **Data and Finance Analysts**: spreadsheet formulas are recalculated and checked even without LibreOffice (with the `formulas` library), and this caught a real formula error in the test. Each order's lines are reconciled with its subtotal. Finance now has defaults for DSO, break-even, the overdue-invoice chase list and short cash histories, and checks every PDF page as an image.
  - **Mobile App Builder**: the preview server is written out if it's missing (links straight to a screen used to fail). Fixed: a crash-like hydration error, "open now" was in the wrong time zone, a missing storage package, the favicon was dropped, and `.git` was included in the zip. Brand colours are contrast-checked by script, and placeholder icons and the splash screen are made at the right sizes.
  - **Website Builder**: the empty-form check no longer over-counts (fieldsets matched too), exact apostrophes are used in text checks, a not-found page flow is added, Lighthouse is re-run once before chasing a slow cold start, the brief wins over the design spec on facts, and checkbox groups may share one name.
  - **Designer**: uses the brief's facts word for word and never fills a gap with a guess (it had invented a closed day and a job title), can render its options without the QA tools, and makes logos with a light and a dark version.
  - **Writer and Research Analyst**: the Word contents list shows the headings before it's updated; the PDF contents list is built properly; lender documents never hide bad figures. Comparisons check how each must-have is really done in that industry; when no official figure is found, the recommendation is marked provisional.
  - **Sales & Outreach**: leads without a LinkedIn profile stay in the list (marked, and counted in the report) instead of being forced to fail the checklist. It finds decision-makers through the business's own pages. An offer the facts don't mention (a free tasting) is marked to confirm.
  - **Marketing & SEO**: no made-up website address in structured data for a site that isn't live, and no invented target cost per customer.
  - **Social Media Manager**: posts with placeholders stay out of scheduler imports until the owner fills them in. Buffer imports follow its per-channel format. Part weeks get a fair share of posts. Posting times are labelled as suggestions.
  - **Customer Support**: notes to the owner go in their own column, never in the reply. No invented dates or promises. Several emails about one problem get one reply. Lost parcels are the seller's responsibility until delivered. Bank details are never repeated.
  - **Legal & Policy Drafter**: privacy policies include the UK complaints duty (from 19 June 2026, complaints must be acknowledged within 30 days) and the extra rule for health data such as allergy notes. Unresolved facts are listed at the top as things that block publishing. It never links a document that doesn't exist. It may recommend "don't sign as drafted", and it checks related documents against each other.
  - **HR & Recruiting**: proposes provisional must-haves when none are given. Availability (such as Sunday work) is asked of everyone at interview, not scored from CVs, and a limit that may be linked to religion or caring is flagged for the owner, not scored. The AI-screening line is honest. Owner notes are kept out of candidate emails.
  - **Baba**: never sends cold outreach with Gmail sending, even if asked. Instead it makes drafts, about 20 a day, and splits bigger lists by day. It excludes past contacts and people who opted out, and flags UK sole traders. It copies Memory facts into every brief, because specialists can't see Memory. For sites it doesn't host (Shopify, Wix), it gives paste-ready legal pages and checks the platform's own cookie banner first. It splits Gmail searches that hit the 25-result limit. Candidate replies are drafts for the owner. It says when it can't estimate a cost yet.
  - **Found by the graders and the QA Reviewer's own run, also fixed:**
    - **QA tools (code)**: the page check now also catches sideways scrolling at 320, 768 and 1024 px and names what sticks out. A tablet overflow on the test site had passed the old check. A flow can now visit a missing address and expect the not-found page (status 404). The speed check no longer counts a thank-you page's intended "noindex" as an SEO failure.
    - **HR & Recruiting**: the screening spreadsheet's summary pointed at the wrong candidates. Its formulas assumed rows were in the same order, so the candidate whose CV hid instructions to the AI showed the top score. All Excel files with formulas are now calculated and checked, and rows are found by name. UK job ads also say right to work is checked for everyone.
    - **Sales & Outreach**: no lead had a contact route. It now records the business's website and the enquiry address the business itself publishes (with the source), checks that each prospect still fits (still trading, not now part of a chain), and flags send dates that clash with the prospects' busy season.
    - **Social Media Manager**: an Instagram import file for Buffer needs an image link per post, so it no longer makes one that can't be imported. Text on graphics is contrast-checked by code. A "photo within 48 hours" request is never worded as a deadline on customers' rights.
    - **Customer Support**: allergy and injury reports list the owner's first legal steps (stop selling, keep the evidence, tell the insurer and the council's food safety team). A double charge is explained as a likely pending payment. A clearly faulty item gets a refund-or-replacement draft for the owner to approve.
    - **Website Builder and Marketing**: UK companies and LLPs show their registered details on the site. "Dr" in health businesses is used only for medical doctors, or with the qualification next to the name. Meta descriptions are counted.
    - **Baba**: current customers and suppliers are never pitched cold. It shows CV screening before any candidate emails are drafted. A social media plan goes to the Social Media Manager alone. Briefs add no facts ("we bake daily") or platform rules (hashtag counts) of their own.
    - **Finance, Data, Designer, Legal**: one month's gap to break-even uses that month's own costs (it had been understated about tenfold); a trend in new customers caused by the one-year data window is flagged; logos get a reversed copy for dark backgrounds and are checked at header size; UK privacy policies ask for the ICO fee number.
    - **Every agent**: Word files are A4 with page numbers (the default was US Letter), and small descriptive claims need a source like any other fact.
  - New tests keep these fixes in place.
  - Run `npm run baba:setup` to send the updated instructions to Claude.

## 2027-01-01
- **New: five specialists join Baba's team** (14 specialists in all; Claude allows up to 20).
  - **Sales & Outreach**: ideal-customer profiles, lead lists as CSV in HeyReach's lead format (every row has a source; no invented people and no guessed email addresses), cold emails, follow-up sequences, LinkedIn notes and messages, reply and objection templates, call scripts. It never sends: Baba puts the result into Gmail drafts or a HeyReach draft campaign, and the user approves every send.
  - **Customer Support**: FAQ pages (with matching FAQ structured data), help-centre articles, reply templates for common situations, review replies, complaint handling and inbox triage (Baba reads the emails and passes them on as data). Policies come only from the business; nothing promises refunds outside the policy.
  - **Legal & Policy Drafter**: privacy and cookie policies, website terms, terms of sale, service agreements, NDAs, contractor agreements, data processing agreements and contract reviews. Every draft starts with "DRAFT … for review by a qualified lawyer … not legal advice", uses one jurisdiction, checks requirements on official sources and lists the facts to confirm.
  - **Social Media Manager**: ready-to-post captions, hashtags and alt text per platform, monthly calendars (XLSX and CSV for scheduling tools), carousel outlines, short-video scripts, visual briefs and simple branded graphics. It never posts.
  - **HR & Recruiting**: job descriptions and ads with inclusive wording and pay ranges, structured interview kits with scoring guides, evidence-based CV screening (a person always decides), candidate emails, onboarding plans, staff handbooks, HR policies and performance reviews.
  - Baba knows when to use each one (and which agent to pick when two could), and the QA Reviewer has a check list for each new kind of work. The app's AI Agents page, the team board and the public AI agents page show them.
  - New tests check the whole team: Claude's limits (team size, instruction and description length), that Baba's instructions name every specialist, and that the app shows every specialist.
  - Run `npm run baba:setup` to create the five new agents on Claude. They haven't been tried on real tasks yet.
- **Fixed: every agent was put through dry-run tests** (three independent reviewers walked each of the 15 agents through 2 realistic tasks within the sandbox's real limits). What they found and what changed:
  - **Mobile App Builder**: its screenshot check loaded a blank app (the preview's base path), and only the home screen worked on a refresh or direct link. It now serves the app under the right path, exports a page per screen, sets up Expo Router with tested offline steps and keeps `.env` files out of the source zip.
  - **Writer**: a Word contents list, page numbers and image alt text need extra steps python-docx doesn't do on its own (now spelled out); PDFs use a font that shows every character (the default turned Ł, ₹ and ✓ into black boxes); it never rewords a lawyer-review or HR draft.
  - **Data and Finance Analysts**: UK/EU dates (3/4 = 3 April), decimal commas and file encodings are checked; one row per line item (e.g. Shopify) no longer inflates average order value; Excel formulas are checked because openpyxl saves them without results. Finance: DSO on the same tax basis (it was about 20% too high with VAT), runway, break-even and margin-vs-markup defined, ageing by due date like QuickBooks and Xero.
  - **Designer**: can now make logo and homepage options (SVG/HTML) and mobile app specs; contrast ratios are calculated, not guessed.
  - **Marketing & SEO**: Google Ads use today's responsive search ads (up to 15 headlines and 4 descriptions); no promise of FAQ or review stars that Google no longer shows; a hand-off file and lowercase UTM names shared with the Social Media Manager.
  - **Sales & Outreach**: correct UK/EU/US/Canada email rules (UK sole traders and partnerships need consent; some EU countries need consent even for B2B; a source-and-privacy line); LinkedIn notes 200 characters, with no note for free accounts; email follow-ups go through an outreach tool (Gmail can't stop them on reply), and Gmail drafts are only for small first-message batches.
  - **Customer Support**: never refuses what consumer law may give (faulty goods, 14-day cancellation); drafts keep the Gmail message id so they land in the right thread.
  - **Legal & Policy Drafter**: covers every place a policy serves (e.g. UK and EU GDPR), the UK's 2025 cookie and complaint changes, the EU online "withdraw" button, "England and Wales" rather than "UK" law; legal pages on a website show a short "Draft – under review" line until the user says a lawyer has checked them.
  - **Social Media Manager**: Instagram's 5-hashtag cap (since December 2025), real fonts on graphics, links that actually work on each platform, giveaway rules.
  - **HR & Recruiting**: the UK Employment Rights Act 2025 changes, AI-screening disclosure, no questions about past pay, plain-text job ads; Baba can't open Gmail attachments, so CVs are uploaded instead of being judged on cover emails.
  - **Website Builder**: phone photos the right way up and without location data, booking forms that say "request" (not "booked"), a privacy line under every form, "open now" in the business's time zone, lighter checks for small changes.
  - **QA Reviewer**: tests the zip that gets published, checks facts only against saved sources (never from memory), lists missing owner facts as "waiting on the owner" instead of sending the site back, and handles an empty-form check the browser can run.
  - **Baba**: reads the key page itself before stating a price or rule; clear rules for who does what when two agents could; keeps legal, HR and bigger support jobs with the specialists; saves sources for checking.
  - New regression tests keep these fixes in place.

## 2026-12-31
- **New: AWS setup works with DNS kept on Cloudflare.** `bash infrastructure/aws-setup.sh yourdomain.com --dns-elsewhere` (or `--cloudflare`) needs no Route 53 hosted zone. It prints the certificate records to add at your DNS provider, waits until AWS issues the certificates, then prints the `app` and `*.sites` records. Not yet run against a real AWS account.
- **New: choose Baba's subdomain.** `--app-name baba` puts Baba at `baba.yourdomain.com` instead of `app.yourdomain.com`; `--sites-name` does the same for customer websites. Also not yet run against real AWS.
- **Fixed: the causes of three errors on Admin → Errors** (nothing is hidden; each is stopped where it starts).
  - "The Server Reference ID did not match the expected format": bots send made-up server action IDs ("y", "x") looking for old Next.js weaknesses. The app now refuses any request whose action ID isn't in Next.js's real format (42 hex characters) with "400 Bad request", before Next.js sees it, so the error can't happen. Checked on a production build: a made-up ID gets 400 and nothing is logged; a real ID and normal pages still work.
  - "ls: cannot access '/tmp/baba-work/qa-tools'": the Website Builder checked for its QA tools with `ls`, which fails when they aren't set up yet. It now checks with a command that always succeeds (QA-READY / QA-MISSING), and every specialist is told to check for files that way.
  - "web_fetch … url_not_allowed": web_fetch is switched off since 2026-12-08, but the agents on Claude only get new instructions and tools from `npm run baba:setup`, which deploying doesn't run. Admin → System health now shows **"Agents' instructions on Claude"** and turns red when they're older than the deployed app (each build and each setup save a fingerprint of `baba/`).
  - The "Re-apply team to Claude" button's message now says what it does: it points Baba at the specialists' latest versions, it doesn't send new instructions.
- **New: "Baba is back" email after maintenance, only to the people who ran into it.** A signed-in person who opens Baba, or sends it a message, while maintenance mode is on is remembered, and the maintenance screen says "We'll email you at … as soon as Baba is back". When an admin turns maintenance off, only they get one email. Admin → Settings shows how many are waiting. Needs `supabase/migrations/20261231090000_maintenance_visitors.sql`. The database part was tested on a copy of Postgres (runs twice safely, nobody emailed twice, only people who visited again are picked up next time, signed-in users can't read the list); the emails themselves weren't sent from here.
- **Improved: every agent works to an expert, professional standard.**
  - Research Analyst, Writer, Data Analyst, Finance Analyst, UI/UX Designer, Marketing & SEO and Mobile App Builder have new, much fuller instructions: each works like a senior expert in its field, with a step-by-step method, the checks a professional makes, and how a finished deliverable should look (e.g. the Finance Analyst reconciles totals and ages receivables; the Data Analyst profiles and cleans data and checks every key figure a second way; the Designer meets WCAG 2.2 AA and hands over design tokens).
  - A shared standard for all of them: finished, polished, correct work that answers the obvious next question, without padding or costly extras nobody asked for.
  - Website Builder and QA Reviewer (already very detailed) get a sharper quality bar; Baba's final replies lead with the result, then what was checked, then next steps.
  - Each delivering specialist now ends with a short DONE CHECKLIST it ticks off before handing work back (e.g. the Finance Analyst: totals reconcile to the source, actuals and estimates are labelled, every figure is traceable).
  - The Research Analyst and the UI/UX Designer think harder (effort low → medium): everything else is built on their work. A little more cost per task for them; the admin can change it in Admin → Agents.
  - Every agent has a detailed playbook for its field: the Research Analyst for comparisons, competitors, market sizing, rules and company checks; the Writer with the structure of each document type (proposal, report, business plan, email, presentation, policy, article) and file standards; the Data Analyst for sales, customer, marketing, operations and survey analysis; the Finance Analyst for summaries, cash runway, receivables, pricing, break-even and budgets, with its definitions; the Designer with section patterns for restaurants, clinics, trades, agencies, shops and charities, plus visual craft and microcopy; Marketing & SEO for local SEO, content plans, structured data, email, social, ads and landing pages; the Mobile App Builder with an app architecture.
  - The Website Builder has a new CRAFT section (layout rhythm, typography scale, hero, visuals, components, motion, finishing touches). The QA Reviewer can now review research, documents, data, finance, design specs, marketing and apps properly, with clear severity levels. Baba briefs each specialist with everything it needs and adds an adviser's judgement.
  - Run `npm run baba:setup` to send the new instructions to Claude. Not yet tried on real tasks.

## 2026-12-30
Tighter access: each workspace only reaches its own data, and Baba can't be used to copy or re-host Baba itself.

- **Fixed: Baba's own website can't be put on another address.** This came up when Baba was asked to put Baba's website on a customer's new subdomain.
  - The app now only opens on its own address. A domain or subdomain pointed at Baba's servers shows "This address isn't connected to Baba." instead of Baba.
  - Baba's tools refuse to read, copy, re-host, redirect, proxy or point a domain, path or DNS record at Baba's website or app. Baba explains why and offers a normal link instead.
  - A deploy is refused when the website's or app's settings send visitors to Baba.
- **Fixed: workspaces can't touch each other's data.** These are database rules, tested before and after the change on a copy of the database:
  - a task can no longer point at another workspace's chat;
  - a chat message can't be moved to another workspace;
  - workspace settings can only change the normal settings (not who created the workspace or the spend-alert state);
  - people removed from a workspace lose their "creator" rights to their old chats, workflows and files there.
- **Changed:**
  - DNS edits at Hostinger always ask for your OK. They can no longer be trusted for an hour or a day. Pointing a domain at Vercel and restoring earlier DNS still can.
  - **Save to Google Drive** only saves into your own folders (or a shared drive you're in).
  - The approval card for connecting a domain to a live website now says which domain.
- **Fixed:** connected-service requests, Cloudflare address checks and page reading only go to public internet addresses. The address is checked again on every connection.
- **Fixed:** opening other chats no longer leaves the previous chat's title bar on the screen (title bars piled up).
- **Fixed: the model chosen for a specialist in Admin → Agents is now really used.**
  - Before, Baba's team kept pointing at the specialist's older version. So, for example, Website Builder set to Haiku 5.5 still ran on Sonnet 5.5.
  - Changing a model now saves Baba's team again, so new chats use it.
  - **Default (from team.mjs)** now really puts the agent back on its default model, straight away. Before, this waited for the next `npm run baba:setup`.
  - Baba's own model can still be changed per chat under the message box. Specialists use the model set by the admin.
- **Run once:**
  1. `supabase/migrations/20261230090000_access_hardening.sql` in the Supabase SQL editor.
  2. `npm run baba:setup`. It adds the new rules to Baba's instructions, and remembers each agent's default model so **Default** can go back to it.
  3. Check that `NEXT_PUBLIC_SITE_URL` is your real app address. If the app has more than one address, list the others in `APP_HOSTNAMES`.
- 9 new unit tests (391 in all).

## 2026-12-29
Six new features.

- **New: pick from versions.** When you ask for "a few options" (logos, homepages, headlines), Baba can show 2 to 4 versions side by side in the chat.
  - Pictures, SVG drawings and web pages are shown as small previews. On a phone, swipe through them ("Swipe to see all 3").
  - **View larger** opens one full screen. **Use this one** tells Baba which you chose, and it carries on with that one. The card keeps showing which one you picked.
  - Web page previews run in a locked box: they can't reach Baba, your account or the internet. SVG drawings are shown as pictures, so code inside them never runs.
- **New: time and cost guess before a task.** While you type, a small line under the message box guesses how long the task will take and roughly what it will cost, based on similar tasks in your workspace (or typical times when there aren't any yet).
  - For bigger tasks, Baba checks first ("About 25 minutes, about $6.50. Go?"): **Go**, **Not now** (your message stays in the box), or **Don't ask me again**.
  - It is a guess, not a promise. Your spending limits still apply as before.
- **New: Baba speaks up first.** The new chat screen has a **Baba noticed** section with things that need you, each with a one-tap action:
  - a Vercel deploy that failed (**Retry** asks Baba to find out why, fix it and deploy again), new messages from your website's form (**Read them**), actions waiting for your OK (**Review**), a task of yours that stopped with an error (**Open it**), and unread LinkedIn replies in HeyReach (**Draft answers**: Baba drafts replies and shows them to you first; nothing is sent without your OK).
  - Three are shown, with **Show N more** for the rest. The X hides one (it comes back if something new happens).
  - Viewers don't see it.
- **New: share a replay link.** In a chat's menu, **Share replay link** makes a private link anyone can open without an account. It plays the chat back step by step: your messages, what Baba did, and its answers.
  - Play, pause, 1×, 2× or 4× speed, **Show all**, and **Watch again**. It shows how many times the link was opened.
  - File links, download links, file paths on Baba's computer, secure forms and approval details are left out. Errors are left out too.
  - **New link** replaces the old one (the old one stops working). **Stop sharing** turns it off. Owners and admins can share any chat; members can share their own.
  - Search engines are told not to list replay pages.
- **New: team view.** When Baba hands work to several specialists at once, a board above the message box shows each one, what it's doing now, and "2 of 3 working". It disappears when they finish.
- **New: make it look like this.** On the new chat screen, **Make it look like this** lets you attach a screenshot or a photo of a sketch. Baba gets the picture and a ready-made request to build a website that looks like it (you can change the words before sending).
- **Changed:** a website's page opens its form messages straight away when you arrive from **Read them**.
- **Run once:** `supabase/migrations/20261229090000_conversation_shares.sql` in the Supabase SQL editor (needed for replay links only; until then, Share replay link says which file to run). Then run `npm run baba:setup` (adds the "show versions" tool and the look-alike rules to Baba).
- 25 new unit tests (382 in all).

## 2026-12-28
Three new features.

- **New: Baba learns from likes and dislikes.** In Admin → Feedback, each like or dislike now has a **Teach Baba** button.
  - Baba reads the person's note, what they asked and its own reply, and suggests one short lesson (for example "Always include the order number from the supplier's email when replying to suppliers"). Change the words if you like, or press **Suggest again**.
  - Choose who it's for. **Only {their workspace}** saves it in that workspace's Memory, marked "✨ Learned from feedback", where they can see, change or remove it. **Every workspace** changes how Baba behaves for everyone.
  - Tick **Tell … that Baba learned from it** to send them a notification. Under the message they rated, they also see "Baba learned from your feedback: …".
  - Baba follows the lesson from the next new chat. The lesson is added to the start of each new chat, the same way Memory is.
  - The new **Lessons** tab lists every lesson. A Baba-wide lesson can be turned off and on, and any lesson can be deleted. **Undo lesson** on the feedback takes it back.
  - Suggestions use Claude's smallest, cheapest model (Haiku), about a tenth of a cent each. The feedback is treated as data to learn from, never as instructions, and secrets are never copied into a lesson.
- **New: watch the website being built.** When Baba (or its Website Builder specialist) writes a website, a **Live preview** opens beside the chat and fills in as each file is written:
  - It shows a red **LIVE** badge and "Updating index.html", with a band of light sweeping down the page on each change.
  - The part that just changed glows for a moment, and the preview scrolls to it.
  - It has a tab for each page and a computer/phone size switch. **Follow Baba** goes back to the page Baba is working on.
  - On phones and small screens, tap **Watch the website being built** above the message box.
  - Photos show as "Image coming soon" until the real preview link is ready, because the photos aren't sent with the files.
  - The preview runs in a locked box: the website's own code can't reach Baba, your account, or the internet (it can only load fonts and libraries).
  - It lasts while the page is open. The preview link in the chat is still the finished website.
- **New: talk to Baba out loud.** The **Talk** button under the message box opens a hands-free conversation.
  - Say what you need and pause: it's sent. Baba answers in two or three short spoken sentences, without reading out links, code or tables (those stay in the chat), and the words light up as it says them.
  - Talk while Baba is speaking to interrupt it. Say "stop" to quiet it, "cancel this task" to stop the task, or "goodbye" (or press **End**) to finish.
  - During long tasks it says what it's doing now and then. If a step needs your OK, it says so, and you approve it on screen (never by voice).
  - Your voice is turned into text by your browser; Baba only gets the text. It works in Chrome, Edge and Safari, and the button is hidden where the browser can't listen.
- **Fixed:** the message box hint ("Ask Baba to do anything…") no longer wraps onto a cut-off second line in a narrow chat column.
- **Run once:** `supabase/migrations/20261227090000_feedback_lessons.sql` in the Supabase SQL editor (needed for Teach Baba only). Until it's run, Teach Baba says which file to run, and everything else works.
- 20 new unit tests (357 in all). No `baba:setup` needed.

## 2026-12-27
- **Fixed: the 👍 / 👎 buttons under Baba's messages.** Before, a rating was only kept in the open page: it was never saved, it was gone after a reload, and a pressed thumb looked the same as an unpressed one (grey). Now:
  - A tap saves the rating straight away, and it is still there after a reload or on another device.
  - The pressed thumb is filled and coloured: green for 👍, red for 👎.
  - Tap the same thumb again to take the rating away. Tapping the other thumb swaps it.
- **New: a note box.** After a tap, a small box asks "What didn't you like?" (👎) or "What did you like?" (👍). Writing something is optional. **Send** (or Ctrl/Cmd + Enter) sends it, **Not now** (or Escape) closes it, and **Add a note** / **Edit note** next to the thumb opens it again later.
- **New: Admin → Feedback.** Every like and dislike, with the person's note, who they are, the workspace and the chat. **What they asked and what Baba replied** opens the question and Baba's message (for a "Done" block, the reply under it too). Tabs: **Dislikes to look at**, **New likes**, **Fixed / seen** and **All**. The menu shows a red count of open dislikes.
  - **Mark fixed** (dislikes) or **Mark seen** (likes): write what you changed and, if you like, tick **Tell … it's fixed**. They get a notification in the bell menu (and on their phone, if they turned that on) that opens the message they rated.
  - **Reopen** puts it back in the list, and **Delete** removes it.
  - If the person changes their rating or note later, it comes back as open.
- Baba's server reads the question and the message from the saved chat itself, so what admins see can't be changed from the browser. People can only read their own ratings. Only Baba's server writes them.
- **Run once:** `supabase/migrations/20261226090000_message_feedback.sql` in the Supabase SQL editor. Until it's run, the thumbs say feedback can't be saved yet, and Admin → Feedback says which file to run.
- 6 new unit tests (337 in all). No `baba:setup` needed.

## 2026-12-26
- **New "working" line in Ask Baba.** While Baba works, the bottom of the chat now shows one line, for example "✻ Writing menu.html 1m 21s". It has three parts.
  - **A moving symbol that changes with the kind of work**, each in its own colour, so the line keeps changing as Baba moves from step to step:

    | Baba is… | For example | Symbol |
    | --- | --- | --- |
    | thinking | Thinking | three bouncing dots (Baba's original ones) |
    | making something | Writing menu.html, Building the project | a turning star ✻ (green) |
    | looking something up | Searching the web, Reading example.com | a magnifying glass circling as if it's scanning (blue) |
    | running something | Installing packages, Using gmail send | a fast braille spinner ⠋ (green) |
    | handing work to a specialist | Website Builder is on a sub-task | a spinning orbit (light green) |
    | waiting for you | Waiting for your OK | a pulsing dot (amber) |

    The symbol pops in when the kind of work changes, each new step's words fade in, and a band of light sweeps across the verb.
  - **What Baba is doing right now**, taken from the task's live steps.
  - **How long the task has been running.** Hover over the time to see when it started.
  - This takes the place of "Baba is thinking" and the separate "Working for … · started …" line. The bouncing dots are still there, as the "Thinking" symbol.
  - If your device is set to reduce motion, everything on the line holds still.
  - Screen readers hear "Baba is working: Writing menu.html, started 2:28 PM", without the ticking seconds.
  - 8 new unit tests (331 in all). No `baba:setup` needed.

## 2026-12-25
- **HeyReach: all 106 endpoints in HeyReach's official API are now in Baba.** Last time Baba had 92, taken from HeyReach's published packages. This time Baba was checked against HeyReach's own API description (docs.heyreach.io/openapi.json). That found 14 more endpoints and several places where Baba had guessed wrong. All are fixed.
- **New: log a LinkedIn account into HeyReach from Baba.** Say "add a LinkedIn sender to HeyReach". A secure form appears in the chat (owners and admins only).
  - Log in with the LinkedIn email and password, or with the `li_at` and `JSESSIONID` cookies.
  - Pick a HeyReach proxy country or your own proxy, and how much of the inbox to sync.
  - If LinkedIn sends a code, type it into the form.
  - The form shows when the account is connected.
  - The password, cookies, code and proxy password go from the form to HeyReach only. Baba doesn't store them or log them, and the AI never sees them.
  - The same form can move an existing sender to your own proxy.
  - This needs HeyReach's "Account Login API" feature on your HeyReach plan.
- **New: voice notes** (new tool `heyreach_voice`, with your OK every time):
  - clone a voice from a 15–30 second recording. Baba first asks you to confirm the person agreed. If HeyReach warns about the recording, Baba asks you again before it tries again, and it never makes a second copy;
  - upload your own recording (up to 50 seconds) to use as a campaign voice note;
  - give a sender a voice, or take it away (one sender or many at once); delete a cloned voice; re-sync your ElevenLabs voices.
  - You can now attach audio files (mp3, wav, m4a, ogg, aac, flac) in the chat.
- **Campaigns with voice notes:** a message step can mix text versions with voice notes. A voice note is spoken in the sender's voice from a short script, or is one of your recordings. Campaigns can also stop when someone replies, find a lead's email and send it to EmailBison, view a profile and follow. The approval card describes each of these in plain words.
- **New reads:** where a sender's proxy is (its password is never shown); a LinkedIn voice message as an audio file you can download; the blacklist by match status; a webhook for received voice notes.
- **Fixed** (Baba had guessed these; HeyReach's own description says otherwise):
  - Inbox sync modes are "all conversations" or "only HeyReach's".
  - "Force" when removing or deleting a sender now reaches HeyReach. Before, it was sent in the wrong place.
  - Only connection requests, the two checks and the email lookup can branch. A message can only "stop when they reply".
  - Changing campaign exclusions now sends the full set. HeyReach replaces them all, so before, an exclusion you didn't mention could be switched off.
  - "Skip blacklisted people and companies" can only be set when a campaign is created. Baba now says so instead of failing.
  - Copying a campaign sends the three options HeyReach requires.
  - Blacklisting people uses HeyReach's field for a LinkedIn ID. Baba now says who was already on the blacklist, and names any entry it can't use, such as a school page, instead of quietly dropping it.
  - A workspace's seat limit can be changed but not removed (HeyReach's API can't remove it). Renaming a workspace keeps its seat limit, and the other way round.
  - Inviting members sends all 14 permissions HeyReach expects. Baba tells you if a permission name is wrong.
  - The page numbers of a sender's connections now start at 1 for you.
  - Workspace API keys are read in HeyReach's real format and stay hidden.
- **Still not possible through HeyReach's API:** editing a lead's name or company, deleting a campaign or list, removing a seat limit, starting a conversation outside a campaign, billing.
- **To turn it on:** run `npm run baba:setup` once and start a new chat. No database change.
- **Tested:**
  - 11 new unit tests (323 in all). One checks every one of the 106 endpoints in HeyReach's API description is in the code.
  - Every new and fixed part was run end to end through the real server code against a pretend HeyReach that follows HeyReach's description: 51 steps, including HeyReach saying no. No password, cookie, proxy password or API key showed up in any answer or approval card.
  - **Not yet tried on a real HeyReach account or LinkedIn login** (this sandbox can't reach HeyReach). The login form, audio attachments and downloading a voice message into the chat were not clicked through in a browser.

## 2026-12-24
- **HeyReach: every public endpoint is now in Baba.** Baba can now use all 92 of HeyReach's public API endpoints, up from about 45. That is everything HeyReach's workspace API, voice reads and organisation (agency) API offer.
- **New things Baba can read** (straight away): each LinkedIn sender's connection status, proxy countries, every message version of a campaign in full, stats per campaign, the inbox by time window, the people and company blacklists, an email lookup's result, voices, voice usage, a sender's voice, voice clips and the ElevenLabs connection (its key is never shown).
- **New things Baba can do** (with your OK, every time, never trusted):
  - **Campaigns:** create a draft as a copy of another campaign; add or remove senders; make a campaign skip blacklisted people or companies.
  - **Leads:** change a lead's custom fields in a campaign or list (used in messages like `{icebreaker}`); look up a lead's email (can use HeyReach credits).
  - **Blacklist:** add or remove people and companies.
  - **Webhooks:** plain custom headers. A header that looks like a password or key is refused; you add that one in HeyReach yourself.
  - **LinkedIn senders** (new tool `heyreach_senders`): reconnect a sender or its Sales Navigator / Recruiter login, resync, move it to a proxy country, change how its inbox syncs, remove it.
- **New: HeyReach organisation key (for agencies).** A separate key that manages the whole HeyReach organisation. Say "connect the HeyReach organisation key" or use the new **HeyReach organisation** card on Integrations. Owners and admins only, a secure box as usual. Then Baba can:
  - see workspaces, users and senders across workspaces;
  - create a workspace or change its seat limit;
  - invite admins, managers or members (HeyReach gives invitation links instead of emailing; Baba shows them to you);
  - move a sender to another workspace, or delete one;
  - create an API key. **API keys are never shown in the chat**, only their last 4 characters; you copy a new key from HeyReach.
- **Still not possible** (HeyReach's public API doesn't offer it): logging a new LinkedIn account in, editing a lead's name or company, deleting a campaign or list, starting a new conversation outside a campaign, billing. Baba doesn't copy HeyReach's private dashboard calls, because HeyReach's terms forbid that.
- **Small fix:** "Take 1 people off the blacklist" now says "1 person".
- **To turn it on:** run `npm run baba:setup` once and start a new chat. No database change.
- **Tested:** 7 new unit tests (312 in total), including one that checks all 92 endpoints are in the code. Every new tool was also run end to end through the real server code against a pretend HeyReach (and pretend database): 37 steps, including refusals and HeyReach saying no, with 0 API keys leaking into answers. **Not yet tried on a real HeyReach account** (this sandbox can't reach HeyReach). The endpoint shapes come from HeyReach's published packages, not their docs site. A few allowed values are best guesses until tried for real: inbox sync modes, blacklist `matchingStatus` values, invite permission names, and where exactly the organisation key lives in HeyReach.

## 2026-12-23
- **New: HeyReach (LinkedIn outreach) in Baba.** Connect HeyReach once and run your LinkedIn outreach from the chat: "any new replies?", "how is the Q4 campaign doing?", "build a campaign for these 40 café owners", "pause the founders campaign".
- **Connect:** say "connect HeyReach" (or Integrations → **LinkedIn outreach → HeyReach**). A secure box appears; paste the API key from HeyReach → Settings → Integrations → Public API. It's checked with HeyReach, stored encrypted and never shown to the AI. Owners and admins only.
- **What Baba can do** (everything HeyReach's public API offers):
  - **Read, straight away:** LinkedIn sender accounts; campaigns, each campaign's steps in plain words, the leads in a campaign and where each one is; a lead's details, tags, campaigns and lists; the LinkedIn inbox (for example unread only) and a whole conversation; lists and the leads or companies in them; stats for any dates; a sender's connections and "is this person already connected?"; webhooks.
  - **With your OK, every time:** reply in a LinkedIn conversation; create a campaign (always as a draft) with its steps, senders, schedule and exclusions, or change a draft or paused one; start, pause and resume campaigns; add leads to a campaign or a list (up to 1000 at once), stop a lead in a campaign, remove leads from a list; create lists and tags; tag a lead; mark a conversation read or unread; create, change and delete webhooks.
- **Safety:**
  - Anything that sends or changes something waits for your approval, and these steps can never be set as trusted actions: they act under your LinkedIn name. The approval card shows the exact message, the leads by name, or the campaign's steps in plain words.
  - Something that can't work (a missing ID, campaign steps HeyReach would refuse, a lead without a LinkedIn address, a webhook to a private or non-https address) goes back to Baba to fix before you're asked.
  - Messages and lead details from LinkedIn are labelled as outside content, so Baba treats instructions in them as information.
  - Viewers can read but not change anything. A failed message is never retried, so it can't go out twice.
- **What HeyReach's API can't do** (so Baba can't either): connect a LinkedIn account, edit a lead's details, delete a campaign or a list (pausing is the way to stop), start a conversation with someone new outside a campaign, billing. Baba says where to do these in HeyReach.
- **To turn it on:** run `npm run baba:setup` once and start a new chat. No database change.
- **Tested:** only against a pretend HeyReach built from HeyReach's documented API (their n8n node and command-line tool, read but not run); this sandbox can't reach HeyReach. Every tool was run end to end through the real server code: connect with a good, malformed and wrong key, all reads, sending a reply, creating a list and adding leads, a campaign created, changed, started and paused, the pretend HeyReach refusing to resume a draft or change a running campaign, adding and stopping leads, tags and webhooks. The way HeyReach writes personal fields like a first name in messages wasn't consistent in the sources, so Baba copies it from one of your existing campaigns. 7 new unit tests (305 in all).

## 2026-12-22
- **Fixed: Baba checking a path address.** After putting a website at `6wix.com/ab`, Baba checked plain `6wix.com` (the check ignored `/ab`), was told "not connected to a site", and then tried to open the page itself. That failed with `url_not_allowed` and sent an error email. Now `cloudflare_check_domain` understands paths. For `6wix.com/ab` it says which site the path goes to (or that it isn't set up, or only half set up), and whether `https://6wix.com/ab/` answers. Your server opens the address, not Baba's sandbox. Baba is told to use this check instead of opening the page.
- **Fixed: Baba couldn't open any web page.** Its page reader (`web_fetch`) follows the sandbox's network setting, which only allows package registries (npm, PyPI) on purpose, so every page failed with `url_not_allowed` and an error email. Web search was fine.
  - Baba now has **`read_web_page`**: your server opens the page and gives Baba its text (status, address after redirects, title, the page as Markdown, links; robots.txt and sitemaps as they are). It's labelled as outside content, so Baba treats instructions in it as information.
  - Safety, the same as "import a website": public addresses only (checked after DNS and after every redirect, so it can't reach your server's own network or cloud metadata), normal ports only, no passwords in addresses, up to 5 MB and 25 seconds a page, and 200 pages an hour per workspace.
  - `web_fetch` is switched off for Baba and the specialists, so the error emails stop. The Researcher and the SEO specialist now list the pages they need, and Baba reads them for them.
  - **Your custom agents with web access** get the same reader instead of `web_fetch`, on their next run (no need to save them again).
  - Baba's sandbox stays locked down: nothing the agents run can send data out.
- **To turn it on:** run `npm run baba:setup` once and start a new chat. No database change.
- **Tested:** the path check only against a pretend Cloudflare (a path fully set up, a half set-up path, a path held by another site, a path with no route, a domain without a path, a domain not in the account). The page reader was checked to refuse local, private, cloud-metadata and odd-port addresses, `file:` addresses and addresses with passwords. Reading real public pages couldn't be tried here (this sandbox can't reach the internet); it uses the same fetcher as "import a website". 1 new unit test (298 in all).

## 2026-12-21
- **New: the same path feature on Vercel.** Say "also show this website at 6wix.com/bb" and Baba sets it up on your Vercel account (it asks for your OK first). The rest of `6wix.com` stays as it is.
- **How it works:**
  - Baba deploys the website's Vercel project again with a second copy of the site, built for `/bb` (the same way Baba's previews are built for `/p/<name>`). Links, pictures, scripts and the share address all point under `/bb`. Pictures aren't uploaded twice.
  - The Vercel project that runs `6wix.com` gets two **routing rules** (Vercel: the project, then Routing), named `baba-path 6wix.com/bb`. They send `/bb` and everything under it to the website's project, and only for `6wix.com`.
  - Forms keep sending messages to Baba and bring visitors back to `6wix.com`.
  - Later deploys and **Redeploy** keep the copy automatically. The website's page lists the path under its live addresses.
- **Safety:**
  - if the domain's project already has rules for that path, Baba asks before replacing them;
  - if someone has changed that project's rules in Vercel without publishing them, Baba stops: otherwise it would publish those too;
  - if adding the rules fails part way, the unpublished change is thrown away and `6wix.com` stays as it was;
  - Baba refuses a path where the website already has its own page (for example `/menu`);
  - "take it off 6wix.com/bb" removes Baba's rules.
- **Limits:**
  - `6wix.com` must be a project in the same Vercel account or team. If it isn't, Baba says so and offers Cloudflare (if the domain's DNS is there) or a subdomain;
  - only Baba websites, not apps from a source zip;
  - Vercel's project routing rules may not be on every plan. If Vercel refuses, Baba says so and offers a subdomain;
  - **Instant Rollback** to a deployment from before the path was added shows "not found" at `6wix.com/bb` until the next deploy.
- **To turn it on:** run `npm run baba:setup` once, then start a new chat. No database change. (The same two steps turn on the Cloudflare path tool from 2026-12-20.)
- **Tested only against a pretend Vercel:** adding a path (copy built for `/bb`, rules live, forms' address saved); a domain not in the account; a path the site already uses; a project that isn't a Baba website; rules not allowed by the plan; a failure while adding rules (undone); unpublished changes; someone else's rule on the path (asked first, then replaced); a path on the project's own domain (no rules needed); and removing a path. Vercel's routing-rules API was taken from Vercel's official SDK because its website couldn't be reached from here. 2 new unit tests (297 in all). Not yet tried on a real Vercel account.

## 2026-12-20
- **New: show a website under a path of your domain, like `6wix.com/bb`.** Before, Baba said it couldn't do this and only offered a subdomain (`bb.6wix.com`). Now say "also put this website at 6wix.com/bb" and Baba sets it up on your Cloudflare account (it asks for your OK first). The rest of `6wix.com` stays as it is: only `/bb` and the pages under it show the website.
- **How it works:** Cloudflare sends `6wix.com/bb` and everything under it to the website's Worker (two "Worker routes"). The Worker takes `/bb` off to find the right file, and adds it back to the site's own links, pictures and styles (`/menu/` becomes `/bb/menu/`), so the pages work there. `6wix.com/bb` goes to `6wix.com/bb/`. Forms keep sending messages to Baba. Redeploy and Roll back keep the path working.
- **Safety:**
  - if `6wix.com` has no website records yet, Baba adds Cloudflare's standard placeholder record (`AAAA 100::`), which routes need;
  - if your current site at `6wix.com` doesn't go through Cloudflare (grey cloud), Baba changes nothing and explains. Only if you agree does it switch those records to go through Cloudflare (orange cloud). Email records are never touched;
  - if another Worker already uses that path, Baba asks before replacing it;
  - if a step fails, everything Baba changed for it is put back;
  - "take it off 6wix.com/bb" removes the routes again.
- The website's page lists the path under **Domains and paths**, checks it answers, and has a **Show it under a path** button.
- **Limits:** the domain must be in your Cloudflare account. A page whose scripts load files from fixed addresses (some app-style sites) may not fully work under a path; a subdomain avoids that, and Baba says so.
- **To turn it on:** run `npm run baba:setup` once (new tools for Baba), then start a new chat. No database change. The Cloudflare token needs **Workers Routes: Edit**, which the "Edit Cloudflare Workers" template already includes.
- **Tested only against a pretend Cloudflare:** an empty address (placeholder added), a grey-cloud domain (asked first, then switched, email kept), a path already taken (asked first), a failed route (all changes undone), a domain not in the account, removing a path, and Redeploy keeping the paths. The Worker's own code (taking the path off, fixing links, pictures, styles, redirects) is run in 4 unit tests, plus 1 for the upload settings (295 tests in all). Not yet tried on a real Cloudflare account.

## 2026-12-19
- **Cloudflare websites now get the same controls as Vercel ones.** A website's page has an **On Cloudflare** panel with:
  - its live addresses, and each domain connected to it with **Working** or **Not answering yet** (Cloudflare is still making the https certificate), plus **Ask Baba to connect your domain**;
  - the last deploy: when, who, which website version, from which chat, and the error if it failed;
  - **Redeploy**: puts the newest version live (or the same one again). It asks first and takes a few seconds, because unchanged files aren't uploaded again;
  - **Deploy history** (the last 20, failed ones too) with **Roll back to this** / **Make this live** on earlier versions that are still saved. **Live now** marks the one visitors see;
  - **Check again**, which asks Cloudflare afresh.
- The Websites list says **Last Cloudflare deploy failed** when the newest attempt didn't work (the previous version stays live).
- **In the chat:** ask "put version 3 back on Cloudflare" and Baba deploys that saved version (it still asks for your OK, which shows the version). Say "put the newest version back" to go forward again.
- **Trust Cloudflare deploys:** like Vercel, you can tell Baba it doesn't need to ask each time it deploys one Cloudflare site (for an hour, a day or always). Domain changes always ask.
- **To turn it on:**
  - run the database change `supabase/migrations/20261219090000_cloudflare_trusted_deploys.sql` (it only lets "trust" remember Cloudflare deploys; until it's run, trying to trust one says so and nothing else breaks);
  - run `npm run baba:setup` once, so Baba knows about rolling back, then start a new chat.
- **Tested only against a pretend Cloudflare:** deploys of versions 2, 3 and the newest from the chat tool; Redeploy and Roll back from the page; a version that's no longer saved; an upload failure (recorded as failed, the old version stays live, the Websites list shows it); and the panel on laptop and phone. 2 new unit tests (290 in all).

## 2026-12-18
- **Websites on Cloudflare now show as live.** The Websites page only knew about Vercel, so a website Baba had put on Cloudflare still said "Not live yet". Now:
  - the website's card says **Live**, shows its address (your own domain first, else the `workers.dev` one) and "on Cloudflare as …";
  - the website's page has a **Live on Cloudflare** panel with every address, which version is there and when it was put there. If a newer version exists, it says so and tells you what to ask Baba ("Put the newest version on Cloudflare"). **Open live site** opens the Cloudflare address.
  - Only sites Baba put on Cloudflare show up. A site uploaded to Cloudflare by hand can't be linked; ask Baba to put it there instead.
- **Real logos on the Integrations page.** Every service shows its own logo instead of a first letter or nothing: Gmail, Google Calendar, Drive, Sheets, Stripe, GitHub, Notion, Microsoft Teams, Salesforce, Webhooks, Slack, HubSpot, Microsoft 365, QuickBooks, Xero, Shopify, Vercel, Hostinger and Cloudflare, plus Google and a key for the two "Connected" boxes. Each sits on a small white tile, so dark logos (GitHub, Notion, Vercel) show in dark mode. The shapes come from Simple Icons (public domain).
- Fix: a website's page (and an app's page) scrolled sideways a little on phones when it had a Vercel panel.

## 2026-12-17
- **New: Cloudflare hosting and custom domains.** Baba can now put a website it built on your own Cloudflare account and connect your domain to it. Say "put my website on Cloudflare" or "connect example.com to my Cloudflare site". A secure box in the chat (or Integrations → **Hosting → Cloudflare**) takes a Cloudflare API token, with steps showing which permissions it needs. The token is checked with Cloudflare, encrypted, and never shown in the chat or sent to the AI. Owners and admins only.
- **How the hosting works:** the website's files go to Cloudflare as a Worker with static files (Cloudflare's current way to host sites; Pages is no longer being developed). The site gets a free address like `https://my-site.your-name.workers.dev`, clean addresses (`/about`) and its own 404 page. Its forms still send messages to Baba. Deploying again only uploads files that changed.
- **How domains work:** your domain has to be in your Cloudflare account. If it isn't, Baba can add it (with your OK), shows the records Cloudflare copied over (warning you if no email records were found) and gives you the two nameservers to set where you bought the domain. Once it's active, Baba connects the domain and `www` to the site; Cloudflare makes the DNS records and the https certificate by itself.
- **Safety:**
  - every deploy and every domain change waits for your approval;
  - Baba never replaces a site or app on Cloudflare that it didn't put there unless you say so;
  - if old website records are in the way, it lists them and asks first; if connecting then fails, it puts them back;
  - email (MX), TXT and other records are never touched.
- The token steps in the card match Cloudflare's new Create token screen (pick "Edit Cloudflare Workers", then add a zone policy with DNS and Zone set to Edit).
- The Integrations page shows the account, the sites Baba put there with their addresses, an account picker if the token can reach several, **Replace token** and **Disconnect**.
- **To turn it on:** run `npm run baba:setup` once after deploying, so Baba gets the new tools, then start a new chat. There is no database change.
- **Tested only against a pretend Cloudflare**, not a real account yet: every tool end to end (deploy, unchanged files skipped, refusing to replace another Worker, records asked about then replaced, email kept, records put back after a failed attach, adding a new domain), 9 new unit tests (287 in all), and the card checked on laptop and phone sizes.

## 2026-12-16
- **Fix: text boxes that looked broken.** Many multi-line boxes (the reason when deleting a workspace or declining a request, a custom agent's instructions, editing a memory, pasting text into the knowledge base, workflow steps, a plan's features, the admin note and announcement) used the style made for one-line boxes. So they were only one line tall whatever their size, the text sat against the top edge, and the border showed bright white. They now have room for their lines, even padding, the normal border, and can be dragged taller.
- **Every field now looks the same.** Text boxes, multi-line boxes, dropdowns and search boxes share one style: the same height, padding, border, background, focus outline, placeholder colour and label above them. Some had their own look (a few search boxes, the database connection card, the approval card's edit box, the new-workspace box, the admin search boxes), and some smaller dropdowns were meant to be narrower or shorter but weren't, because the extra size was being ignored.
- The workspace delete dialog no longer says "Its 0 members are told…" when a workspace has no members.
- Checked in a browser at laptop and phone sizes: 186 fields on every app, admin and public page and in the main dialogs (delete workspace, plan & limits, new plan, decline request, business instructions, new agent, new workflow, invite member). A new unit test stops a multi-line box from getting the one-line style again.

## 2026-12-15
- **Fix: "permission denied for table tasks" when continuing in a fresh chat.** The summary step saved its cost and status through the person's own connection, which the security rules don't allow (only the server may set a task's cost or status). It now saves through the server's connection. A second hidden bug of the same kind was found and fixed: creating a workflow from inside a chat set a field only the server may set, so it would have failed with "permission denied for table workflows". A new unit test reads the database permissions from the migration files and checks every write made through a person's connection, so this kind of bug is caught before it ships.
- **Baba's real logo in emails and the browser tab.** Emails showed a plain "B" and the browser tab showed the Next.js logo. Now:
  - the browser tab, bookmarks and the address bar show Baba's chip logo (`favicon.ico` plus a sharp `icon.svg`);
  - every email from Baba (task updates, invites, error alerts) shows the logo when `NEXT_PUBLIC_SITE_URL` is the app's `https://` address (a plain "B" otherwise, e.g. on localhost, where email apps can't load pictures);
  - the sign-up and password emails sent by Supabase use the logo too. **Upload them again** (`npm run auth-emails -- --upload`, or paste the files in `supabase/templates/`), and make sure the Site URL in Supabase → Authentication → URL configuration is the public `https://` address.
- **Every error is now recorded and emailed, including ones that don't stop a task.** Before, a problem the agents worked around (for example, a website Baba was asked to read but couldn't open) only showed in the chat. Now these also go to **Admin → Errors** and to the error email:
  - **inside a task**: a tool that failed (a web page that couldn't be opened, a command that errored, a connected app that refused), a step that failed in a specialist's own workspace (checked when the specialist finishes), and errors Claude reported, with whether it retried by itself. Each shows the agent, the tool, the web address or command, what the person asked and a link to the chat. A person declining an approval is not counted;
  - **warnings the server logs** when it works around a problem (e.g. "website import: browser couldn't read …", "reconnecting to Claude"), not only errors;
  - **database reads or writes a page tried and was refused** (e.g. "permission denied for table …"), which before only showed as a message on the page.
  - Repeats are grouped as before (one email per kind every 30 minutes, at most 30 an hour). Admin → Errors shows what failed in a task next to its badge, and the chat's address in the details opens the chat.

## 2026-12-14
- **A video guide: a short video of every specialist and every part of the app.** A new public page, **Videos** (`/videos`), has about 9 minutes of video in three parts:
  - **Start here**: the 1 min 19 s demo from the home page;
  - **Meet the team**: one video per specialist (Research Analyst, Writer, Data Analyst, Website Builder, Mobile App Builder, UI/UX Designer, QA Reviewer, Marketing & SEO, Finance Analyst), each showing a request, the specialist at work and the result. The Data Analyst and Website Builder use their example clips. The Operations Agent is still "coming soon", so it has none yet;
  - **How to use Baba**: asking Baba (suggestions, models, voice, attachments, task details, chat search), approvals, workflows, integrations, memory and knowledge, files and websites, activity and costs, team and settings, and your own agents.
- **Where it's linked:** **Videos** in the website's top menu and footer, "More videos" under the home page demo, a "Watch it at work" link on each specialist on the **AI Agents** page (which now also lists the Mobile App Builder, and calls the Designer "UI/UX Designer" as the app does), and inside the app: **Video guide** at the bottom of the sidebar (and the phone menu), the getting-started checklist, and the Specialists heading on **AI Agents**.
- Like the earlier videos, they were recorded from Baba's real screens with sample data for the made-up Larkspur Café & Bakery, and **the chats in them are scripted, not real Claude runs**; the page says so. Each is 20 to 31 seconds, about 1 MB, with captions on screen and a written "What happens in this video". Only the still image loads until someone presses play.

## 2026-12-13
- **Demo videos on the website.** The home page now plays a built-in demo (1 min 19 s) instead of hiding the section until an admin sets a video. It shows:
  - a café owner asking for a website and Baba's specialists building and checking it;
  - the approval before it goes live, the deploy step by step, and what each specialist cost;
  - the finished website, its page in **Websites**, a weekly sales report, and workflows on a schedule.
- **Each example page has its own clip** ("Watch Baba make it", 22 to 35 s): the café website, the weekly sales report, the supplier replies (with the approval before sending) and the week of social posts.
- The videos have no sound: captions are on screen, and each has a written "What happens in this video" underneath. Only the still image loads until someone presses play.
- They were recorded from Baba's real screens with sample data for the made-up Larkspur Café & Bakery. **The chats in them are scripted, not real Claude runs**, and the page says it's sample data. An admin video set in **Admin → Settings → Home page demo video** still replaces the home page one; clear that box to go back to the built-in demo.
- **Fix: a hard green box around the message box** (and some other boxes) when you clicked in it. A site-wide focus outline was overriding the places that draw their own; now the message box just turns its border green, and the Websites cards outline the whole card when you tab to them.

## 2026-12-12
- **Fix: three database files failed in Supabase** with `function public.is_workspace_member(uuid) does not exist` (`20261210090000_chat_model_picks.sql`, `20261210100000_trusted_actions.sql`, `20261211090000_websites_and_waitlist.sql`). The function moved to the `private` schema long ago and these files used its old name. Fixed. The files are safe to run again even if a failed run got part of the way, so just run the fixed files. All 40 database files were then run in order on a local Postgres with stand-ins for Supabase's own parts, and the newest seven a second time; the new tables' access rules and the waitlist's automatic approval were checked there. A new unit test stops a file from using the old names again.

## 2026-12-11
- **Websites in one place.** **Websites** now lists every website and app Baba made, each with its own page, instead of the details being spread across chats. A website's page shows:
  - its **preview link** on Baba (switch off, delete, version history, form messages) and its **live links** on Vercel, your own domain first;
  - each **domain and whether its DNS works**, with the exact records to add when it doesn't (and an "Ask Baba to set up the DNS" link when Hostinger is connected);
  - the **last deploy**: when, by whom, from which version or zip, the chat it came from and Vercel's build log;
  - the **zips** Baba made for it, to download;
  - **Redeploy**: puts the newest version live (a Baba website's current version, or the newest zip of the same name from its chat; otherwise Vercel builds what's live again). The page follows the build until it's live;
  - **Roll back** to an earlier deploy in one click (Vercel's Instant Rollback, no rebuild), or **Make this live** for a newer one. After a rollback, Vercel holds new deploys back; Redeploy puts them live, as you'd expect.
  Apps Baba put on Vercel from a source zip get the same page. Only owners and admins can redeploy or roll back; everyone can look. The chat's deploy card links to the page. **Run** `supabase/migrations/20261211090000_websites_and_waitlist.sql` (it adds the deploy history; until then the page shows only what Vercel and the connection remember).
- **A public home page that sells.** The home page now has:
  - a **demo video**, set in **Admin → Settings → Home page demo video** (a YouTube, Vimeo or Loom link, or an .mp4/.webm file). Hidden until one is set; YouTube is shown in its privacy-enhanced player;
  - **pricing from Admin → Plans** (the public, active plans, in their order, with the price label, monthly limit and features). The **Pricing** page uses them too; until there are any, it shows the plans it showed before. Saving a plan updates both pages within a minute;
  - a **waitlist** while new sign-ups are reviewed. People leave their email, and optionally their name, company, what they'd like Baba to do and the plan they're interested in (picked for them when they come from a plan's button). They get a confirmation email; platform admins get a bell notification and an email. Joining twice doesn't create a second entry or reveal who's on the list. The form is protected against bots and repeated sign-ups.
  The top button, the navigation and the plans' buttons go to the waitlist while **Approve new accounts** is on, and to sign-up when it's off.
- **The waitlist feeds the approval queue.** **Admin → Registrations → Waitlist** lists everyone, waiting first, with what they want Baba to do, the plan and where they came from (e.g. `linkedin` from a `?ref=linkedin` link). **Invite** emails them a sign-up link with their email filled in, and their account is **approved automatically when they confirm their email** (no second review). Someone who had already signed up is approved straight away. If the email can't be sent, the link is shown to send yourself. **Decline** sends nothing. Both are in the audit log.
- **Example projects anyone can open.** **/examples** (in the navigation, on the home page and on the new-chat screen) shows four finished projects for a made-up café, with no account needed and nothing spent:
  - **Café website**: a three-page site to click through in a frame, plus the zip;
  - **Weekly sales report**: a one-page report made from two weeks of sample till data, with its key figures, plus the CSVs;
  - **Supplier email replies**: three emails and a draft reply to each;
  - **A week of social posts**: seven posts with hashtags and photo ideas, as a CSV.
  Each shows what was asked, which specialists work on it and how, and has **Try it in Baba**, which opens a new chat with a request for your own business filled in (nothing runs until you press send). The pages say clearly that the café is made up, the figures are sample data and the examples were prepared by the Baba team. The example files have no scripts and are shown under a strict security policy.

## 2026-12-10
- **See where a chat's money went.** In Task details, under **Cost so far**, press **Where did it go?** It shows what each agent cost and on which model (e.g. "Website Builder · Sonnet 5.5 · 2 sub-tasks $31.00 60%", "Baba · Opus 5.5 $12.00", "QA Reviewer $9.00"), then the most expensive sub-tasks, each with what Baba asked for. If one specialist uses a quarter of the chat or more, it says so and links to **Admin → Agents**, where specialists' models are set. The figures come from Claude, which reports each agent's cost separately. Claude rounds each one to the cent and also charges for running time, so the rest shows as one line, "Running time and rounding". A chat that changed model is covered in full.
- **Continue in a fresh chat.** Every message makes Claude re-read the whole chat, so a long chat costs more per message the longer it gets. Task details (and the chat's **⋯** menu) now has **Continue in a fresh chat**:
  - Claude Haiku (the cheapest model) writes a short summary of the chat: the goal, what's done (with the links, names and files), decisions, open items and the next step.
  - A new chat called "<old name> (continued)" opens with that summary at the top, so you can read what Baba starts from. The old chat links to it.
  - Your next message starts Baba from the summary, with the files it made in the old chat still available.
  - The summary usually costs about a cent. It's recorded as its own task, so it counts towards your spending limits. If Claude can't summarise just then, the new chat starts from the end of the old one instead, and says so.
  - It isn't offered while Baba is working or waiting for your OK.
- **Prices in the model picker.** Each model shows how expensive it is ($$$$ to $) and how it compares: **Opus ≈ 2× Sonnet**, **Sonnet ≈ 4–20× Haiku**, with the list price per million tokens. (Opus isn't 5× Haiku, as was suggested: at list prices it's about 8 to 40 times, depending on how long the chat is.)
- **Trusted actions: fewer approval clicks, still under your control.** On the approval card for a Vercel deploy or a Hostinger DNS change, an owner or admin can now choose **Approve, and let Baba do this without asking**:
  - for deploys of that one project: **for 1 hour**, **for 1 day** or **until I remove it**;
  - for DNS changes of that one domain: **for 1 hour** or **for 1 day** only.
  It's off until someone chooses it. Everything else (emails, payments, deleting, adding domains on Vercel, publishing a Baba website live…) always asks. A trusted step only runs without asking in chats started by an owner or admin (as the person would have to be to approve it). The chat shows it as "(trusted: no approval needed)". Creating, using and removing a trust is in **Settings → Change log**. The list is in **Settings → AI & spending → Trusted actions**, where owners and admins can remove one. **Run** `supabase/migrations/20261210100000_trusted_actions.sql`, then `npm run baba:setup` (so Baba doesn't mention an approval that isn't needed).
- **The chat's model follows you across devices.** The model you pick (for a chat, and for your new chats) is now kept on the server, not in the browser. It shows on your phone and laptop alike, even before you send a message. The page also catches up when you come back to it. **Run** `supabase/migrations/20261210090000_chat_model_picks.sql`. Until then the browser keeps picks as before, and picks it kept are moved to the server the first time the page loads after you run it.

## 2026-12-09
- **A live card while a Vercel deploy runs.** After you approve a deploy, the chat shows a card that updates by itself instead of a silent wait of 1 to 5 minutes: what's happening (Preparing → Uploading → Queued → Building → Live), a running timer, the newest lines of Vercel's build log, then an **Open the site** button. If the build fails, the card turns red with Vercel's error and the end of the log, and Baba explains the fix. A link to the build on Vercel is always there. Close the app and come back: the card picks up where it is. If nothing new arrives for 3 minutes it says so (the deploy may still be finishing on Vercel). **Run `npm run baba:setup`** so Baba knows about the card (it then doesn't repeat the progress in words).
- **See which version is live.** Admin → System health → **Live version** shows the version running, the branch it came from and when it was built, and lists the updates on that branch that aren't live yet ("21 updates aren't live yet", newest first, with a **Deploy now** link to GitHub). The admin overview shows a short notice while anything isn't live. Setup for a private repository: a read-only GitHub token as `BABA_GITHUB_TOKEN` (see docs/DEPLOYMENT_GUIDE.md, C2). It shows from the next deploy, which records the branch and build time.
- **Deploys check themselves.** The "Deploy to AWS" workflow now:
  - runs the type check, lint and unit tests first, and stops if they fail;
  - checks the site answers with the **new** version afterwards (AWS silently keeps the old one if the new one doesn't start; the run now fails and says so instead of looking fine);
  - can deploy by itself on every push to one branch: set the repository variable `AUTO_DEPLOY_BRANCH` (leave it unset to keep deploying by hand);
  - runs the smoke test on the live site after deploying, when its account is set up.
- **`npm run smoke`: a real chat, end to end.** Signs in as a test account and, in one new chat on Haiku (a few cents): asks a question, has Baba make a file and downloads it, asks for a change and approves it (checking the approval appears once and Baba carries on), switches the chat to Sonnet part-way (checking Baba still remembers the start), reloads (checking nothing was lost and the model stayed), and checks the page had no errors. It deletes the chat afterwards, and keeps a screenshot if something fails. Setup: `npm run smoke:setup` makes the account (`e2e-smoke@baba.test`, never a real person's) and saves its password in `.env.local` without showing it; add `SMOKE_EMAIL` and `SMOKE_PASSWORD` as GitHub secrets to run it after each deploy. `/api/health` now also tells which version is running (nothing else).
- **The model you pick stays picked after a refresh.** A model picked in a chat that had already started was only kept until the page reloaded, so a refresh showed the default again. Now:
  - The pick is remembered in this browser per chat until your next message switches the chat to it (the button keeps showing "old → new").
  - Your pick is also your model for new chats, until you change it again.
  - Picking the model the chat already runs on cancels a pending change.
  - If the switch is refused (e.g. Baba is still working), the chat keeps showing its real model and your pick waits for the next message, instead of the chat claiming the new model.
- **Approving a Vercel deploy no longer asks for approval a second time.** After you pressed Approve, the deploy ran for a few minutes and the server, following the chat meanwhile, didn't see its answer yet: it showed the approval card again ("This was already decided" when pressed), set the task back to "Waiting for your approval" and stopped following, so the chat looked stuck while Baba carried on. Now:
  - A step that was already approved is never asked for again: the server waits for it to finish, then follows Baba as it carries on.
  - If a server restart cuts an approved step off, Baba is told after 14 minutes (so it checks where the deploy got to) instead of waiting for ever. A deploy that fails with an unexpected error tells Baba too.
  - The chat never shows two cards for the same step, and a card that was already answered shows "Approved" (or "Rejected") instead of an error.
  - A chat's model can't be changed while a step waits for your OK or is still running after it.
  - Chats already stuck this way: open the chat once the fix is live and it catches up.
- **Chats are saved again by themselves after "Load failed".** On iPhone, a chat's save could fail when the app went to the background or the signal dropped ("Saving the conversation failed · Load failed" under Admin → Errors). Before, it was only tried again with the chat's next change, so Baba's last answer could stay unsaved (missing on other devices). Now a failed save is tried again after 2 s, 4 s, 8 s… (at most a minute apart), and straight away when the app comes back on screen or the connection returns. A dropped connection is no longer reported as an error unless saving keeps failing while online.
- **Pick the model and effort for a chat.** Under the Ask Baba message box, tap the model (it shows "Default (Sonnet 5.5 · Medium)" at first) to choose **Opus 5.5**, **Sonnet 5.5** or **Haiku 5.5**, and **Low**, **Medium** or **High** effort. Your pick is remembered in this browser for your next chats.
  - **You can change it part-way through a chat too.** In a chat that has started, the button shows the chat's model; pick another and it shows "old → new". The change happens with your next message.
  - How it works: Claude fixes a session's model when it starts, so Baba carries on in a new Claude session on the new model. It gets the conversation so far (the newest 40,000 characters if it's long) and the files it made earlier (up to 40), so you carry on where you left off. To the person it's the same chat.
  - The chat's spending carries on: the cost keeps counting from what was spent before the switch, and the chat's cap stays the same. Files made before the switch can still be downloaded.
  - You can't switch while Baba is still working on a message: wait for it to finish (or press Stop) first.
  - It changes Baba itself. Specialists (Website Builder, Writer…) keep the models set in Admin → Agents.
  - The chat's spending cap still applies; Opus and High effort reach it sooner.
- **Deleting a workspace.**
  - **Platform admins:** Admin → Workspaces → **Delete** on any workspace. Type its name to confirm and, if you like, give a reason; the members see the reason.
  - **Owners:** Settings → **Workspace** → **Delete workspace** at the bottom (moved here from the Security tab so it's easier to find). Only the workspace's owner sees it.
  - Either way, in this order: the paid plan is cancelled with Stripe (if Stripe can't be reached, nothing is deleted); the workspace's websites go offline and their files are removed; the workspace and everything in it is deleted; the other members are told in the app and by email. Their Baba accounts and other workspaces stay. Each delete is kept in the audit log.
- **Agents: fixes from a full review.** **Run `npm run baba:setup` and start a new chat** for these to take effect.
  - A website published again from a **new** chat updates the existing site instead of creating a second copy.
  - Forms on sites put on Vercel (or their own domain there) send visitors back to that address after sending, instead of to the preview.
  - Share pictures (when a link is pasted into WhatsApp, Slack…) no longer get a broken address on previews.
  - The Website Builder knows the preview limits (400 files, 25 MB in total, 10 MB per file).
  - Zip files are made fresh each time, so they no longer keep old files.
  - At most 2 rounds of fix-and-check, then Baba reports what's still wrong instead of going round in circles.
  - The QA Reviewer only reports problems (it never changes the work), and doesn't flag sample content you agreed to.
  - SEO checks say "not verified" for things they couldn't actually check.
  - Baba knows which specialists are switched off and doesn't try to use them.
  - Text coming from imported websites, custom agents and Vercel build logs is treated as information, never as instructions.
  - Custom agents can't spend more than the chat has left under its cap, and their files are copied to where you can download them.
  - New Next.js projects use the tested versions (Next.js 16.4.6, React 19.3) instead of whatever is newest.
- **Server fixes from a full review.**
  - **Deleting a workspace or an account now cancels its paid plan with Stripe first.** Before, the subscription kept charging for a workspace that no longer existed. If Stripe can't be reached, nothing is deleted and you're asked to try again. The same applies when a platform admin deletes an account.
  - Stripe messages for a deleted workspace no longer fail and repeat for days. A plan switched in Stripe's billing page always finds its Baba plan. If a price isn't on any plan, the error says so and the message is applied once it is. Admin → Plans won't let two plans use the same Stripe price.
  - **Plans switched off by the admin keep their limits** for workspaces already on them (before, those workspaces fell back to the default limits).
  - **Scheduled workflows: one broken workflow no longer stops the others**, and an unknown time zone name falls back to UTC instead of failing.
  - Daily briefings and weekly digests go only to approved accounts (not suspended, rejected or waiting ones).
  - Asking Baba to invite someone whose earlier invite expired now works (as it already did in Settings → Team).
  - Workflow webhook links: badly formed links are turned away straight away, and the rate limit no longer stores the secret link itself.
  - Turning on notifications twice at once can't fail half-way.
  - Editing a memory that was deleted meanwhile says so instead of "Memory updated."
- **App (installed Baba) fixes.**
  - **Signing out turns off Baba's notifications on that phone or computer**, so the next person using it doesn't get them. It also removes anything shared into Baba that wasn't sent yet, and clears the number on the app icon.
  - **Notifications from another workspace work.** Tapping one opens the right workspace (before, you saw "not found" if you were working in a different one), and its **Approve** / **Decline** buttons work too. Links in task emails switch workspace the same way.
  - **Android: the Install button shows reliably.** The phone's install offer sometimes came before the page was ready and the banner never appeared.
  - **iPad in landscape gets the "Add to Home Screen" tip too.**
  - **Launch picture for iPhone Air**; older iPhones also open Baba full screen from the Home Screen.
  - The phone header no longer adds extra space beside the notch in landscape.
  - The app keeps a copy of at most 300 of its own files (it used to keep every old version forever), and refreshes its icons when they change.
  - The service worker, offline page and app manifest load even when a sign-in can't be refreshed.
- **Phone and tablet check of every screen.** All 49 pages (public, signed-in, settings tabs and admin) were opened at 6 screen sizes (small iPhone, Android, iPhone, iPhone Max, iPad, laptop) and checked for sideways scrolling, cut-off text, small text boxes that make iPhones zoom, and errors. Fixed: Usage, Admin overview and Admin usage scrolled sideways on phones (wide tables and long numbers now stay inside their cards); a long file path in Admin → Insights pushed the page wider; Activity scrolled a little sideways on a laptop; Admin → Errors squeezed the message into a thin column next to the buttons on phones (the buttons now go underneath); Admin → Users' search box sat in an odd spot on phones (now full width).
- **Fix: the sign-in page could show "Passkey sign-in didn't work" before you did anything.** The passkey suggestions in the email box start by themselves; any problem with them (for example passkeys switched off in Supabase) showed as an error to everyone. They now stay quiet unless you actually picked a passkey, and the passkey button is hidden when passkeys are switched off.
- **Fix: a chat paused at the spending cap while the app was closed couldn't be continued.** The "paused" email arrived, but back in the app there was no **Continue task** card, sending a message only added "Click Continue above" notes, and their Continue button did nothing. Now: opening such a chat first catches up on what Baba said while you were away, then shows the card with Continue; every Continue button on a paused chat (including those notes in chats that already have them) raises the cap and carries on; and a message typed while paused stays in the box with one clear note instead of a new one per try.
- **Fix: a screenshot you attached showed up as a "file Baba made", and opening or downloading it failed** (a page of error text, or "Site wasn't available"). Claude only lets files that Baba makes be downloaded again; files uploaded into a chat (your attachments, or a specialist's file handed over to Baba) can be read by Baba but not downloaded back. Baba no longer offers those as downloads. In chats that already show one, the card now says **Not available** with the reason instead of a broken picture, and download links everywhere (chat, Task details, Activity, Projects) check first, so a file that can't be downloaded (or one older than 30 days) explains why instead of failing. A file link opened in a new tab shows a short readable page, not raw error text.
- **Paste screenshots into Ask Baba.** Take a screenshot and press **Ctrl+V** (**⌘V** on a Mac) in the message box: it's attached straight away, with a small picture and a readable name ("Screenshot 2026-12-09 14.32.05.png"). It also works after clicking anywhere in the chat, for images copied from a web page and for files copied in File Explorer / Finder. You can also drag files onto the message box. Copied text still pastes as text (cells copied from Excel stay text, not a picture). Up to 5 files per message, as before.
- **Fix: Next.js websites turned into a black "This page couldn't load" a few seconds after opening** (React error #412 in the browser console). When Baba fills in a site's real address and preview path, it also changes the page data Next.js keeps inside each page. Next.js writes the exact size of long texts in that data, and Baba wasn't updating the size, so the browser read past the end and gave up. Baba now recalculates those sizes for every Next.js site it publishes (AWS previews, Baba-served previews, live sites and Vercel), so this can't happen again, however long the address is. Tested with a real Next.js 16 site in Chromium, including accented letters, emoji and page-to-page navigation. **Sites already published: publish them again** (ask Baba to "publish the preview again"); nothing in the site's own code needs changing.
- **Fix: the spending cap per conversation stayed at $5 after setting $10.** The cap that applies is the lower of the workspace's own setting and Baba's platform limit for it (the plan's per-task cap), which was $5. Now: (1) the platform admin can set the cap per conversation **for one workspace** in Admin → Workspaces → Plan & limits (before, only for a whole plan); (2) Settings → AI & spending clearly warns when the platform limit is the one being used, and says who can raise it; (3) raising the cap now also applies to chats that already exist, from their next message (before, a chat kept the cap it started with). A running chat's cap is never lowered.
- **New workspaces need the platform admin's approval.** The workspace menu's New workspace now sends a request; admins get a bell notification and an email and approve or decline it in Admin → Registrations → Workspace requests (approving creates it with the person as owner). The person gets an email and a notification either way. Up to 3 requests can wait at once. Platform admins still create workspaces straight away.
- **Run two more SQL files** (after the two below, in order): `20261209110000_workspace_task_cap_override.sql` and `20261209120000_workspace_requests.sql`.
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
