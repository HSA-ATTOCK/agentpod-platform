/**
 * Baba's Cloudflare tools: put a finished website on the workspace's own Cloudflare account and connect
 * the user's domain to it. They run on our server (src/lib/integrations/cloudflare.ts) with the token the
 * user pasted into the secure box; Claude never sees it. Deploying and changing a domain wait for approval.
 */

const tool = (name, description, properties = {}, required = []) => ({
  type: "custom",
  name,
  description,
  input_schema: { type: "object", properties, required },
});

const siteName = {
  type: "string",
  description: "The site's name on Cloudflare (lowercase letters, numbers and dashes), e.g. acme-cafe. It becomes https://<name>.<account>.workers.dev. Use the same name for every update of one website.",
};
const domain = { type: "string", description: "The domain, e.g. example.co.uk or www.example.co.uk (no https://)." };

export const cloudflareTools = [
  tool(
    "cloudflare_connect",
    "Show a secure box in the chat where the user pastes a Cloudflare API token (made at dash.cloudflare.com/profile/api-tokens). Never ask for the token in the chat. If Cloudflare is already connected it just says so.",
    { reason: { type: "string", description: "One short sentence on what it's for, shown on the card." }, reconnect: { type: "boolean" } },
  ),
  tool("cloudflare_status", "The connected Cloudflare account: its workers.dev address, its domains (and whether each is active), its Workers, and the websites Baba put there."),
  tool(
    "cloudflare_deploy",
    "Put a website Baba published as a preview on the user's Cloudflare account (waits for the user's approval, unless the user trusted deploys of that site), at https://<site_name>.<account>.workers.dev. Updating the same site_name replaces the site with the newest version (or the version given, to roll back); a domain connected to it shows it too. Its forms keep sending messages to Baba. Only for finished static websites (site_id from site_publish_preview / site_list).",
    {
      site_id: { type: "string", description: "The website's id from site_publish_preview or site_list." },
      site_name: siteName,
      version: { type: "integer", description: "Only to roll back (or forward) to a saved version of the website, e.g. 3 (site_list shows the versions). Leave it out to put the newest version live." },
      replace_other_site: { type: "boolean", description: "Only when the user said to replace what's already on Cloudflare under that name (a different site, or a Worker Baba didn't make)." },
    },
    ["site_id", "site_name"],
  ),
  tool(
    "cloudflare_add_domain",
    "Connect the user's domain to a site Baba put on Cloudflare (waits for the user's approval). If the domain's DNS is run by this Cloudflare account, Cloudflare makes the DNS record and the https certificate. If old website records point the address elsewhere, nothing changes unless replace_existing is true (email records are never touched). If the domain isn't in the Cloudflare account, nothing changes unless add_to_cloudflare is true: then it's added, its existing records are copied, and the user must switch its nameservers at the registrar (the answer lists them).",
    {
      site_name: siteName,
      domain,
      include_www: { type: "boolean", description: "Default true: also connect www.<domain> (or the bare domain when domain starts with www.)." },
      replace_existing: { type: "boolean", description: "Only after the user agreed to replace the old website records shown by a previous call." },
      add_to_cloudflare: { type: "boolean", description: "Only after the user agreed to move the domain's DNS to Cloudflare." },
    },
    ["site_name", "domain"],
  ),
  tool(
    "cloudflare_add_path",
    "Show a site Baba put on Cloudflare under a path of a domain in the user's Cloudflare account, e.g. 6wix.com/bb, without changing the rest of that domain (waits for the user's approval). Uses Cloudflare Worker routes; the site's links are adjusted for the path. The domain's DNS must be run by this Cloudflare account. If the domain has no website records, Cloudflare's placeholder record is added. If its records don't go through Cloudflare (grey cloud) or another Worker already has that path, nothing changes unless proxy_existing / replace_existing is true.",
    {
      site_name: siteName,
      domain: { type: "string", description: "The domain, with or without the path: 6wix.com or 6wix.com/bb (no https://)." },
      path: { type: "string", description: "The path, e.g. /bb (optional if it's in domain)." },
      proxy_existing: { type: "boolean", description: "Only after the user agreed to send the domain's current website through Cloudflare (orange cloud), as shown by a previous call." },
      replace_existing: { type: "boolean", description: "Only after the user agreed to replace the Worker route that's on that path now, as shown by a previous call." },
    },
    ["site_name", "domain"],
  ),
  tool(
    "cloudflare_remove_path",
    "Stop showing a Cloudflare site under a path of a domain (removes the Worker routes Baba added; waits for the user's approval). The site's other addresses stay.",
    {
      site_name: siteName,
      domain: { type: "string", description: "The domain, with or without the path: 6wix.com or 6wix.com/bb." },
      path: { type: "string", description: "The path, e.g. /bb (optional if it's in domain)." },
    },
    ["site_name", "domain"],
  ),
  tool(
    "cloudflare_check_domain",
    "Whether a domain is active on Cloudflare, which site it's connected to, and whether https://<domain> answers yet. Give a path too (6wix.com/ab) to check a site shown under a path: its Worker routes and whether that address answers. The address is opened from Baba's server, so use this (not web_fetch) to check a site Baba put on Cloudflare.",
    { domain: { type: "string", description: "e.g. 6wix.com, or 6wix.com/ab for a path (no https://)." } },
    ["domain"],
  ),
  tool("cloudflare_dns_records", "Read a Cloudflare domain's DNS records (e.g. to check email records were copied before the nameservers are switched).", { domain }, ["domain"]),
];

export const CLOUDFLARE_RULES = `
CLOUDFLARE (hosting websites, custom domains and paths like example.com/shop on the user's own Cloudflare account): use it when the user asks
for Cloudflare. If they just say "put my site live with my domain" and nothing is connected, offer Vercel or
Cloudflare and let them pick.
- Check with cloudflare_status (or list_connections). If it isn't connected, call cloudflare_connect and stop. NEVER
  ask for a token, password or account ID in the chat: the secure box has a place for the account ID too.
- Hosting: publish the preview first (site_publish_preview), then cloudflare_deploy with its site_id and a short
  site_name. Give the user the workers.dev address it returns. Later updates: the same site_name.
- Own domain: cloudflare_add_domain after the deploy. Read its answer and say it plainly:
  - connected: it can take a few minutes for https to work; offer to check (cloudflare_check_domain);
  - old website records in the way: show the user what they are, and only after they agree call again with
    replace_existing: true;
  - domain not on Cloudflare: explain that its DNS has to move to Cloudflare (email keeps working if its
    records are copied, which Cloudflare does), and only after they agree call again with add_to_cloudflare: true.
    Then give them the two nameservers to set at their registrar, and ask them to compare the copied records
    (cloudflare_dns_records) with what they have now, especially email (MX). If Hostinger is connected and the
    domain is there, compare with hostinger_dns_records yourself. Don't change nameservers for them.
- Path of a domain (the user wants the site at example.com/shop, not shop.example.com): cloudflare_add_path with
  the site_name, the domain and the path, after the site is on Cloudflare. The rest of the domain keeps working.
  Read its answer and say it plainly:
  - done: give the address; it works straight away. To check it, call cloudflare_check_domain with the domain and
    path (e.g. 6wix.com/ab), never web_fetch;
  - the domain's website records don't go through Cloudflare (grey cloud): explain what turning the proxy on
    means (shown in the answer) and only after they agree call again with proxy_existing: true; offer a
    subdomain (cloudflare_add_domain) as the simpler choice;
  - another Worker already has that path: say which, and only after they agree call again with replace_existing: true;
  - the domain isn't in the Cloudflare account: it has to be added there first.
  Undo with cloudflare_remove_path. Never say this can't be done because it's a path: these tools do it.
- Roll back: when the user wants an earlier version back, call cloudflare_deploy with the same site_id, site_name
  and that version. Going back to the newest: call it again without version.
- Each website's page (Websites, then the site) also has Redeploy, the deploy history and Roll back buttons for
  Cloudflare, so the user can do this themselves.
- Never use replace_other_site unless the user said to replace that exact site.
`;
