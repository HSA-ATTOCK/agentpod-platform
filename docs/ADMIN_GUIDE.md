# Platform admin guide

For the platform owner. Open **/admin** (a "Platform admin" link appears in the sidebar once you're an admin).

## First time

```bash
npm run admin:bootstrap -- you@example.com
```

Run it on the server (it needs `SUPABASE_SECRET_KEY`), after signing up with that email. Use `--remove` to take admin rights away.

## Daily work

| Page | What you do there |
|---|---|
| **Overview** | Users by status, active users, tasks and success rate, AI spend (today, month, 30-day chart), agent use, most expensive tasks, connections in use. |
| **Registrations** | Approve or reject new sign-ups; the **waitlist** from the home page (bottom): **Invite** emails a sign-up link and the account is approved as soon as they confirm their email (no second review), **Decline** sends nothing, and you get a bell notification and an email for each new entry. Add `?ref=<name>` to links you share (e.g. `?ref=linkedin`) to see where people came from. Also **workspace requests** (below new sign-ups): people can't create extra workspaces on their own any more; New workspace sends you a request, and approving creates it with them as owner. They get an email and a bell notification either way (you can add a reason when declining). You get a bell notification and an email for each new sign-up and request. Platform admins create workspaces straight away. Someone who signs up through a workspace invite joins that workspace and gets no workspace of their own. If they're later removed, or the invite is cancelled before they join, they get a workspace request here instead of a workspace nobody approved; people you approved yourself, and people invited from the waitlist, still get their own workspace. |
| **Users** | Search and filter all accounts. Approve, reject, suspend, reactivate, make admin, send a password reset, delete. Suspending blocks all data access at once. |
| **System health → Weekly admin report** | One email every Monday at 08:00 (your time zone) with last week's errors (how many kinds, how many new, the five most frequent), stuck chats, AI spending with the five biggest workspaces, and new accounts, workspaces and waitlist sign-ups waiting for you, each with a link. On for every platform admin; the switch turns yours off. **Send me this week's report now** emails it straight away (it doesn't change Monday's). Needs `20270120090000_admin_weekly_reports.sql`. |
| **System health → Stuck chats** | **Check for stuck chats** asks Claude about each chat that looks active (last 30 days, up to 60) and lists those where Baba and Claude disagree, with why and both sides. **Fix: catch up with Claude** re-reads the session and puts the chat right (paused, done or failed); **Mark as failed** closes a task whose Claude session has ended. The admin view of a chat has **Check with Claude** for that one chat. Fixes are recorded in the Audit log. |
| **Workspaces** | Each customer organisation: owner, members, spend this month, connections, workflows. Search by name or owner email. **Click a workspace's name** to open it, read-only: its chats (search them, open any one to read the whole conversation, every step, approval and error, with the tasks and what they cost, and download the files Baba made), people and invitations, connections (never their keys or tokens), websites, workflows and custom agents, knowledge documents and memory, files, and activity (tasks, approvals, the workspace's audit log). Every workspace, chat and file you open is recorded in **Audit log** (`admin.workspace_viewed`, `admin.chat_viewed`, `admin.file_downloaded`); the workspace's own audit log doesn't show these. The Users page links each person's workspaces here too. **Use their chats (Baba support)**: on a workspace or one of its chats, **Join to use its chats** (or **Join to send messages in this chat**) adds you to that workspace as an ordinary **member** for 24 hours and opens the chat in the normal chat screen. You can send messages, answer Baba and approve its steps like anyone there; you can't change their team, billing or settings. Its owners get a notice and an email, `admin.support_joined` and `admin.support_left` are in **their** audit log, and every message you send there is marked **Baba support** by the database (nobody can fake or hide the mark). What Baba does for your messages is paid from their workspace, like any member's. A blue banner shows while you're inside it, with **Leave**; access ends by itself after 24 hours (**24 more hours** renews it), and owners can remove you sooner in Settings → Team. If you're already a real member of a workspace, this leaves your membership alone. Needs `20270115090000_support_access.sql`. **Plan & limits**: choose a plan, override the monthly/daily AI spend caps and the **spending cap per conversation** (for this workspace only, e.g. $10 while their plan says $5), restrict which specialists they may use, add a note. |
| **Agents** | Turn specialists on or off for everyone (changes Baba's team on Claude for new conversations). Choose each agent's model (Opus, Sonnet, Haiku) and effort. "Re-apply team to Claude" points Baba at each specialist's latest version (it doesn't send new instructions: that's `npm run baba:setup`). |
| **Plans** | Create and edit plans (the public, active ones are shown on the home and pricing pages, in their order): price label, Stripe Price ID, monthly/daily caps, per-task cap, quotas (workflows, connections, website previews), allowed agents, features. Prices are never in code. |
| **Usage & costs** | Spend by user, workspace and agent. |
| **Audit log** | Every important action (append-only). Filter by action prefix, e.g. `account.`, `tool.`, `billing.`. |
| **Errors** | Every problem anywhere in Baba, grouped by kind with a count: server and browser errors, errors and warnings the app logged and worked around, a page's database write that was refused, failed tasks, and **problems inside a task that carried on** ("Baba task" with the agent's name): a website or tool the agent couldn't use, a specialist's failed step, an error Claude reported (and whether it retried). They are not emailed: check this page. Under **Latest details**, the **Full address** link opens the chat, to see what the agent did next. Mark a row resolved once it's fixed (it comes back if it happens again). Each row shows the Baba version it last happened on. When open errors come from an older version than the one running, **Resolve all from older versions** marks them all resolved in one go; any that still happen on the new version come back. |
| **Feedback** | Every 👍 and 👎 people gave Baba's messages, with their note, the workspace, the chat, what they asked and what Baba replied. Start with **Dislikes to look at** (the red count in the menu). **Mark fixed** with a note on what you changed, and tick **Tell … it's fixed** to send them a notification that opens the message. Likes have **Mark seen**. **Reopen** and **Delete** are there too. If they change their rating or note, it shows up again. **Teach Baba** turns a like or dislike into a lesson. Baba suggests one, you edit it, then choose **Only {their workspace}** (saved in their Memory) or **Every workspace** (how Baba behaves for everyone), and optionally tell them. The **Lessons** tab lists every lesson: turn Baba-wide ones off or on, or delete any. **Undo lesson** takes one back. Keep Baba-wide lessons general (for example "Answer in the language the person writes in"); anything about one business belongs in its workspace. Needs `20261226090000_message_feedback.sql` and `20261227090000_feedback_lessons.sql`. |
| **System health** | Database, database updates not run yet, Claude, email, encryption key, Google, scheduler, public access, recent failed tasks. **Run self-test** checks everything for real (see below). |
| **Settings** | Approval on/off (while it's on, the public pages send people to the waitlist instead of sign-up), the **home page demo video** (empty = the built-in demo, recorded with sample data; it only changes the home page, not the video guide at `/videos`), maintenance mode (only admins can use the app; signed-in people who try to use Baba meanwhile see "We'll email you as soon as Baba is back", and when you turn maintenance off only they get one "Baba is back" email, and the switch shows how many are waiting. While it's on, scheduled workflows, webhook runs, daily briefings, weekly digests and monthly reports wait, and start once it's off (a scheduled run that waited too long is marked missed); tasks already running finish. Customers' website forms, payments and the public pages keep working), announcement banner, default limits, and **Other AI models**: allow OpenAI/Gemini (or Claude via the Messages API) models for custom agents with their prices per million tokens and an optional fallback. Prices drive spending limits, so keep them current. |

## After a deploy

- **Reminder.** If a deploy still needs something (a database update not run yet, or `npm run baba:setup`), you get a note (bell, phone and email) within an hour: "After the deploy: N step(s) left", with the exact steps in order. It repeats once a day until done, then you get one "Deploy all set" note.
- **Self-test.** Admin → System health → **Run self-test** takes about a minute. Each line is green (works), red (broken, with what to do) or grey (not set up on this server). It really:
  - sends you a test email and a phone notification (check they arrive);
  - asks Claude, and checks the agents have this version's instructions;
  - asks Stripe if it answers (reads only, nothing is charged);
  - publishes a tiny test website in your current workspace, opens it like a visitor, sends one test message through its form, and deletes it all again;
  - checks the database and its updates, the server's browser, and lists connections in any workspace that need reconnecting.
- **Websites are checked daily.** Every website address (preview, live link, own domain, Vercel, Cloudflare) is opened like a visitor about once a day. If one stops working, the workspace's owners and admins are told; the website's page shows the last check. Each check also sends one test message through up to 3 of the site's forms. These are deleted straight away and nobody is notified, so they never show up in form replies.

## How limits work

The stricter of the workspace's own settings and your limits always applies, checked on the server before every task:

- per-conversation cap (this workspace's override from Workspaces → Plan & limits, else the plan's per-task cap, else the default in Settings). Raising it also raises chats that already exist, from their next message; it never lowers a running chat,
- monthly and daily AI spend,
- plan quotas (workflows and connections are enforced by the database; previews on publish),
- allowed specialists (Baba is told, and a disallowed specialist stops the task).

Owners and admins get a warning at 80% and 100% of the monthly limit.

## Payments (when Stripe is set up)

Put each plan's Stripe Price ID in Plans. Customers pick a plan on **Usage & billing**; the Stripe webhook sets their plan automatically, and failed payments notify their owners. Without Stripe, assign plans by hand in Workspaces.

## Custom domains for live websites

Automatic once the AWS setup is in place (Terraform passes `SITES_OAC_ID` and the permissions): the customer adds a domain, Baba requests the certificate and shows the DNS record; when the certificate is issued, **Check domain** creates a CloudFront distribution for that domain and shows the final CNAME. Each step is in the audit log (`site.custom_domain_*`). Each domain is a separate CloudFront distribution (AWS's default limit is 200 per account; ask AWS to raise it if needed).

## Exact copies of websites

Baba's `website_replicate` tool copies a public website exactly: a real browser on Baba's server opens each page (same address checks as website import: public addresses only, every request the browser makes is checked, robots.txt respected), saves it as it looked after its scripts ran, without the scripts, and downloads every style, font, picture, icon and linked document. Limits per copy: 60 pages, 900 files, 15 MB a file, 120 MB in all, about 6 minutes; 5 copies an hour per workspace; one browser at a time on the server. Sign-in and payment forms are switched off in the copy (no address, no field names), other forms post to Baba's form inbox, and the form inbox drops any field named like a password, PIN or card detail on every website. Each copy is recorded in the workspace's audit log as `site.copied` with the original's address and page count. Customers choose what to copy and are responsible for having the right to publish it; you can see who copied what in the audit log.

## Shared connections between workspaces

Owners and admins can share a connection with another workspace by its owner's email (Integrations → **Shared connections**); only that workspace's owner can accept. The other workspace gets a link (an `integrations` row with `shared_from`, `share_id` and `share_access`) but no login: the server always reads the login from the original workspace, so the key is never copied, and an OAuth refresh uses the original workspace's app. **Read only** is enforced on the server: any tool that would need an approval is refused before it reaches the provider; the daily briefing and custom agents only read. Stopping, removing, or deleting the original ends the share straight away. Audit log actions: `integration.shared`, `integration.share_accepted`, `integration.share_declined`, `integration.share_stopped`, `integration.share_access_changed`, in both workspaces. Shares are in `integration_shares` (server only). Setup apps (`*_app`) and WhatsApp can't be shared; providers that allow one connection per workspace (Vercel, Cloudflare, Hostinger, HeyReach) can't be accepted if that workspace already has one.

## Replay links and "Baba noticed"

- **Replay links** (chat menu → **Share replay link**) let anyone with the link watch a chat played back, without signing in. Members can share only chats they started; owners and admins can share any chat in their workspace; viewers can't share. Each chat has at most one working link. **New link** stops the old one; **Stop sharing** turns it off. The replay leaves out file and download links, file paths, secure forms, approval details and errors, but **does show the words of the messages**, so don't share a chat with private details in it. Audit log actions: `conversation.shared`, `conversation.share_stopped`. Links are stored in `conversation_shares` (needs `20261229090000_conversation_shares.sql` and `SUPABASE_SECRET_KEY`); the page counts views.
- **Baba noticed** on the new chat screen is worked out from what's already saved: failed Vercel deploys (last 3 days, only while the newest deploy of that site failed), form messages not yet marked done (last 14 days), steps waiting for approval, the person's own failed tasks (last 2 days), and unread HeyReach replies (when HeyReach is connected; checked at most every 5 minutes). Nothing new is stored on the server; hidden items are remembered in that browser.

## Agent changes

Instructions, tools and default models are in `baba/team.mjs` (versioned in git). After changing it run `npm run baba:setup`: it publishes new versions, keeps your on/off and model choices, and registers the agents here.

**Which model an agent uses** (Admin → Agents):
- Each specialist (Website Builder, Researcher…) uses the model you pick on its row. **Default (from team.mjs)** puts it back on the model in `baba/team.mjs`.
- The change applies to chats started after you press **Apply**. Chats already running keep the model they started with.
- Baba itself also uses the model on its row. These models are the **default**. If someone picks a model under the message box, Baba **and every specialist** use that model in that chat. They can also pick a model for one agent in **Each agent in this chat** (only that chat). Order: the agent's pick in the chat, then the chat's model, then the model set here.
- How: Claude can't change a specialist's model for one chat, so Baba makes copies of the agents on the picked models (same name, instructions, tools and skills), once per combination, and reuses them. They're listed in the database table `agent_team_copies` and are refreshed automatically when you change an agent or run `npm run baba:setup`. You may see them in the Claude Console with the same names; leave them there. Needs `20270116090000_chat_agent_models.sql`.
- Behind the scenes, Baba's team points at a fixed version of each specialist. Changing a specialist's model saves the team again, so Baba uses the new version. If a chat ever still shows a specialist's old model, press **Re-apply team to Claude**.
- **New instructions and tools** (after an update to `baba/`) live on Claude, not in the app, so deploying doesn't send them. Run `npm run baba:setup` in the Codespace after deploying. Admin → System health shows **"Agents' instructions on Claude"** in red until you do.

**The Baba toolkit** (checking tools the specialists run before they report, in `baba/toolkit/`):
- `npm run baba:setup` uploads it to Claude as the skill "baba-toolkit" first, and attaches it to every specialist. It uploads a new version only when the files changed. If the upload fails, nothing else is changed: see TROUBLESHOOTING.
- To check the agents can use it, run `npm run baba:check-toolkit`. It runs one short session with the Writer (capped at $0.20) and prints PASS, or FAIL with what to do next.
- To test the tools themselves without Claude: `python3 tests/toolkit/selftest.py`.
