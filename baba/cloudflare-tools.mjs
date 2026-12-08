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
  tool("cloudflare_check_domain", "Whether a domain is active on Cloudflare, which site it's connected to, and whether https://<domain> answers yet.", { domain }, ["domain"]),
  tool("cloudflare_dns_records", "Read a Cloudflare domain's DNS records (e.g. to check email records were copied before the nameservers are switched).", { domain }, ["domain"]),
];

export const CLOUDFLARE_RULES = `
CLOUDFLARE (hosting websites and custom domains on the user's own Cloudflare account): use it when the user asks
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
- Roll back: when the user wants an earlier version back, call cloudflare_deploy with the same site_id, site_name
  and that version. Going back to the newest: call it again without version.
- Each website's page (Websites, then the site) also has Redeploy, the deploy history and Roll back buttons for
  Cloudflare, so the user can do this themselves.
- Never use replace_other_site unless the user said to replace that exact site.
`;
