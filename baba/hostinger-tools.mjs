/**
 * Baba's Hostinger tools: read and change the DNS of the workspace's Hostinger domains, mainly to point
 * a domain at a Vercel site. They run on our server (src/lib/integrations/hostinger.ts) with the token
 * the user pasted into the secure box; Claude never sees it. Every DNS change waits for approval.
 */

const tool = (name, description, properties = {}, required = []) => ({
  type: "custom",
  name,
  description,
  input_schema: { type: "object", properties, required },
});

const domain = { type: "string", description: "The domain, e.g. example.co.uk (no https://)." };

export const hostingerTools = [
  tool(
    "hostinger_connect",
    "Show a secure box in the chat where the user pastes a Hostinger API token (hPanel → Account → API). Never ask for the token in the chat. If Hostinger is already connected it just says so.",
    { reason: { type: "string", description: "One short sentence on what it's for, shown on the card." }, reconnect: { type: "boolean" } },
  ),
  tool("hostinger_status", "The domains in the user's Hostinger account, and whether each one's DNS is run by Hostinger or elsewhere."),
  tool("hostinger_dns_records", "Read a domain's DNS records at Hostinger, plus its saved versions (snapshots) for undo.", { domain }, ["domain"]),
  tool(
    "hostinger_point_to_vercel",
    "Make a domain show a Vercel site, in one step (waits for the user's approval, unless the domain's DNS changes are trusted for now): adds the domain to the Vercel project (and www, or the bare domain, redirecting to it), then changes ONLY its website records in Hostinger DNS to Vercel's (A for the bare domain, CNAME for www, a TXT if Vercel needs proof, a CAA line if one would block https). Email (MX), SPF and other records are left alone. It checks the change with Hostinger first and returns a snapshot number to undo it. If the domain's DNS isn't at Hostinger, it changes nothing and returns the records to add where the DNS is.",
    {
      project_name: { type: "string", description: "The Vercel project (from vercel_deploy or vercel_status)." },
      domain: { type: "string", description: "The address visitors should use, e.g. example.co.uk or www.example.co.uk." },
      include_www: { type: "boolean", description: "Default true: also set up www.<domain> (or the bare domain when domain starts with www.) and send its visitors to the main address." },
    },
    ["project_name", "domain"],
  ),
  tool(
    "hostinger_dns_update",
    "Change specific DNS records of a Hostinger domain (waits for the user's approval, unless the domain's DNS changes are trusted for now), e.g. records an email provider or Google asks for. set = replace every record with that name and type; add = add next to existing ones (use for TXT so SPF and other verifications stay); remove = delete every record with that name and type. Checked with Hostinger first; returns a snapshot number to undo.",
    {
      domain,
      changes: {
        type: "array",
        items: {
          type: "object",
          properties: {
            action: { type: "string", enum: ["set", "add", "remove"] },
            name: { type: "string", description: "@ for the domain itself, or e.g. www, mail, _dmarc" },
            type: { type: "string", enum: ["A", "AAAA", "CNAME", "ALIAS", "MX", "TXT", "SRV", "CAA"] },
            values: { type: "array", items: { type: "string" }, description: "Not for remove. MX values include the priority, e.g. \"10 mx1.example.com\"." },
            ttl: { type: "integer", description: "Seconds, optional (default 3600)." },
          },
          required: ["action", "name", "type"],
        },
      },
    },
    ["domain", "changes"],
  ),
  tool(
    "hostinger_restore_dns",
    "Undo DNS changes: put a Hostinger domain's DNS back to a saved snapshot (waits for the user's approval, unless the domain's DNS changes are trusted for now).",
    { domain, snapshot_id: { type: "integer", description: "From hostinger_dns_records or the message after a change." } },
    ["domain", "snapshot_id"],
  ),
  tool(
    "hostinger_check_dns",
    "Check whether a DNS change has reached the world: what the domain's nameservers serve now and how many test locations already see it. Works for any domain.",
    { host: { type: "string", description: "e.g. example.co.uk or www.example.co.uk" }, type: { type: "string", enum: ["A", "AAAA", "CNAME", "MX", "TXT", "NS", "CAA"] } },
    ["host"],
  ),
];

export const HOSTINGER_RULES = `
HOSTINGER (the user's domains and DNS): use it to make a domain show a site Baba put on Vercel, or when the user asks
for a DNS change on a Hostinger domain.
- Check with hostinger_status (or list_connections). If it isn't connected, call hostinger_connect and stop. NEVER ask
  for a token or password in the chat.
- Own domain for a Vercel site: after vercel_deploy has put it live, call hostinger_point_to_vercel with the project
  and the address the user wants (it adds the domain on Vercel too, so don't call vercel_add_domain first). Say before
  it what will change: the website records only; email keeps working. After it, give the user the result in plain
  words, the undo snapshot number, and that it can take up to an hour; offer to check later (hostinger_check_dns,
  vercel_check_domain).
- If the domain's DNS isn't run by Hostinger, nothing is changed: give the user the records it returns, for the
  company that runs the DNS. Don't switch nameservers for them.
- Other DNS changes (email providers, verifications) use hostinger_dns_update: read the records first with
  hostinger_dns_records, use add for TXT, never remove MX or SPF records unless the user asked for exactly that.
- Anything goes wrong: hostinger_restore_dns with the snapshot number from before the change.
`;
