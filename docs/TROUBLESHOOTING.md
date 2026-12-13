# Troubleshooting

| Problem | Likely cause | Fix |
|---|---|---|
| The "Paused at the spending cap" card keeps coming back after **Continue**, and the cost doesn't change | Fixed on 2027-01-06: Baba's work had already finished when the cap was reached, so Continue had nothing to resume and the chat waited forever | Update the server. A chat already stuck like this ends as done the next time it's opened (or a few seconds after Continue). If it still comes back, Activity → the task shows its real cost and cap. |
| "Baba isn't set up yet" | Missing `ANTHROPIC_API_KEY`, `BABA_AGENT_ID` or `BABA_ENVIRONMENT_ID` | Add the key to `.env.local`, run `npm run baba:setup`, restart. |
| Baba doesn't know about a new tool or agent | Agents not republished | `npm run baba:setup`, then restart. Older chats get the new tools automatically. |
| "Baba is switched off on this deployment" | Production without `BABA_ALLOW_PUBLIC=true` | Set it once accounts need approval (they do by default). |
| A user only sees "waiting for approval" | Account is pending | Admin → Registrations → Approve. |
| No /admin link | Not a platform admin | `npm run admin:bootstrap -- your@email`, then sign out and in. |
| Admin pages are 404 | `SUPABASE_SECRET_KEY` missing on the server, or not an admin | Add the key; check Admin rights. |
| "Connected tools aren't set up on this server" | `SUPABASE_SECRET_KEY` missing | Add it to the server settings. |
| Emails don't arrive | Gmail settings missing or wrong | `npm run email:test -- you@example.com`; use a Google *App password*. |
| Sign-in or logout goes to localhost | Wrong public address | Set `NEXT_PUBLIC_SITE_URL`; in Supabase add `<site>/auth/callback` to redirect URLs. |
| Google / Slack / HubSpot / Microsoft sign-in fails with "redirect mismatch" | The app's redirect address doesn't match | Copy the exact address from the setup card into the provider's app settings. |
| A connection shows "reconnect" | Token revoked or expired | Integrations → Connect again (or ask Baba). |
| Workflow didn't run | App wasn't running at that time, workflow off, or limit reached | Check Activity for "Missed" or limit messages; keep the app running or set `BABA_SCHEDULER=off` with an external cron calling `/api/cron/workflows`. |
| "Your plan allows N workflows/connections" | Plan quota | Remove one or change plan (Admin → Workspaces, or Usage & billing). |
| Task stopped: specialist "isn't available on this workspace's plan" | Admin restricted agents | Admin → Workspaces → Plan & limits. |
| Database connection fails | Host not public, firewall, wrong SSL setting | Allow the server's IP, use the public host name, try with/without SSL. Private addresses are refused by design. |
| Website "Publish live" button missing | AWS settings not configured | See DEPLOYMENT_GUIDE part C. Preview links work without it. |
| Upgrade buttons missing | Stripe not configured, or plan has no Price ID | Add Stripe keys; put Price IDs in Admin → Plans. |
| A PDF upload says it has no text | Scanned PDF | Attach it in Ask Baba instead (Baba reads scanned pages), or run it through OCR first. |
| Custom domain stuck on "waiting for the DNS record" | Record missing or wrong | Copy the CNAME exactly as shown (some providers add your domain to the name automatically: then enter only the first part). Click Check domain again after a few minutes. |
| Microphone button missing | Browser without speech recognition (e.g. Firefox) | Use Chrome, Edge or Safari. |
| A custom agent's OpenAI/Gemini model disappeared | Its API key was removed or the admin removed the model | Admin → Settings → Other AI models, and the server's API keys. |
| Knowledge search misses obvious matches | Keyword search only | Add `OPENAI_API_KEY` or `VOYAGE_API_KEY` for search by meaning. |
| Long document cut off | Older chat before part-reading | Ask again; Baba reads Google Docs in parts until the end. |
| `npm run baba:setup` says "Couldn't upload the Baba toolkit" | Wrong or missing `ANTHROPIC_API_KEY`, no network, or the account can't create skills | Check the key in `.env.local` and run setup again. Nothing else was changed, so it's safe to retry. If it still fails, run `python3 tests/toolkit/selftest.py` to rule out a broken file, and send the error. |
| `npm run baba:check-toolkit` says FAIL | The toolkit isn't uploaded or attached yet, or the agent didn't use it | Run `npm run baba:setup`, then the check again. If it still fails, send its output (it shows the agent's reply). |
| An agent's report lists a toolkit PROBLEM it says doesn't apply | The tool can't know every context | That's allowed: the agent must say why. If the same false alarm keeps coming back, send the file and the line. |
| A preview link shows the website for a second, then a black page "This page couldn't load" | A script on the page is blocked by the preview's security rules (for example `eval`/`new Function`, or data or scripts from another site) or crashes | Ask Baba to "publish the preview again": it now opens the real link and reports exactly what's wrong, then gets it fixed. Run `npm run baba:setup` after deploying so the Website Builder and QA Reviewer follow the preview's rules. |
| Admin → Errors repeats "Could not find the table 'public.…' in the schema cache" | A database update hasn't been run | Admin → System health → **Database updates** lists which ones. Run them in Supabase → SQL Editor in that order, then mark the old errors resolved. |
| "<website>: the website isn't working for visitors" notification | The daily check opened that link and found a page that crashes, is missing, or a form that doesn't send | Open the website's page in Baba: **Daily link checks** lists the problems. Ask Baba in the website's chat: "The daily check says it isn't working. Please fix it and publish it again." |
| Visitors card says "No visitors counted yet" for a while | The website wasn't published again since the update, `20270114090000_site_visits.sql` not run, or only robots visited | Ask Baba to publish it again; check Admin → System health → **Database updates**. Visitors who block scripts are still counted by the `<noscript>` image. |
| A chat uses a different model than the one picked under the message box | `20270116090000_chat_agent_models.sql` not run (then only Baba follows the pick), or the pick was made after the last message | Run the update; the next message in that chat uses the pick. Admin → Errors shows why if copying the agents failed. |
| Agents with the same names appear twice in the Claude Console | Copies Baba made for chats on other models | Expected; leave them. They're listed in `agent_team_copies`. |
| "Exact website copies need the browser on Baba's server" | Chromium isn't installed on the server | Use the Docker image (it installs Chromium) or set `CHROMIUM_PATH`. |
| An exact copy is missing a menu, slider or pop-up that works on the original | The copy is saved as the page first appeared; the original's scripts aren't copied | Ask Baba: "the menu on the copy doesn't open, make it work like the original". |
| A copied page shows an empty box where a video or map was | Videos and maps embedded from other websites are blocked on the preview link | The preview's safety rules block them. Ask Baba to replace it with a picture of the video or map that links to it. |
| A copied sign-in or payment form does nothing | Switched off on purpose: a copy must never collect passwords or card details | Ask Baba to replace it with a contact form. |
| Shared connections says to run a database update | `20270117090000_integration_shares.sql` not run | Run it in the Supabase SQL editor, then reload Integrations. |
| "This share was sent to a different email address." when accepting | The share was sent to a different email from the one you sign in with | Ask the sender to share again to the email on your Profile. |
| "That workspace already has its own … connection" when accepting | Vercel, Cloudflare, Hostinger and HeyReach allow one per workspace | Disconnect the existing one first, or accept into another workspace you own. |
| Baba says a shared connection is read only | It was shared as **Read only** | Ask the sender to change it to **Read and change** in their **Shared by this workspace** list. |
| "Join to use its chats" says to run a database update | `20270115090000_support_access.sql` not run | Run it in the Supabase SQL editor, then try again. |
| A platform admin is still in a customer's workspace | Support access lasts 24 hours | They can press **Leave** on the banner; the server removes it within an hour of running out; owners can remove them in Settings → Team. |
| Daily link checks never appear on a website's page | `20270113090000_site_link_checks.sql` not run, or no browser on the server | Admin → System health → **Database updates** and **Run self-test** ("Browser on the server"). |
| "After the deploy: N step(s) left" keeps coming | A database update or `npm run baba:setup` is still to do | Do the steps in the note in order. It stops once Admin → System health is green for both. |
| Self-test: "Publish a test website and open it" is red | Storage, the preview address (AWS), the browser or the form address | The line says which. "couldn't be opened in a browser": install Chromium (Docker image) or set `CHROMIUM_PATH`. "Couldn't store": check Supabase storage and `SUPABASE_SECRET_KEY`. A page or form problem: check `SITES_PREVIEW_URL` and `NEXT_PUBLIC_SITE_URL`. |
| "[sites] ... broken for visitors" lists `__next._tree.txt` or `about.txt?_rsc=` 404s | The site was zipped without Next.js's page data (`.txt` files). Links still work, but reload the whole page | Ask Baba in that chat to publish the site again: new publishes refuse a zip without those files. The lines under the error are now the reasons it counts as broken. |
| A form's check says its action is "https://.../api/forms/<id>" and must be `__BABA_FORM_ENDPOINT__` | The form had this site's own form address written out in full | Since 2027-01-06 Baba fixes that address when the site is served; publish the site again. A different site's address is still reported. |
| Self-test: "Email" is green but no email came | Gmail took it but it went to spam, or a wrong address | Check spam; check your profile email. |

Logs: server errors are one JSON line each (`"level":"error"`). Admin → System health shows dependencies and recent failed tasks.
