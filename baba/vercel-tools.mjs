/**
 * Baba's Vercel tools: put websites and apps on the workspace's own Vercel account.
 * They run on our server (src/lib/integrations/vercel.ts) with the token the user pasted into the
 * secure box; Claude never sees it. Deploying and adding a domain wait for the user's approval.
 */

const tool = (name, description, properties = {}, required = []) => ({
  type: "custom",
  name,
  description,
  input_schema: { type: "object", properties, required },
});

const project_name = {
  type: "string",
  description: "The Vercel project name: lowercase letters, numbers and dashes (e.g. acme-bakery). The same name updates the same project; its address is <name>.vercel.app when that's free.",
};

export const vercelTools = [
  tool(
    "vercel_connect",
    "Show a secure box in the chat where the user pastes a Vercel access token (made at vercel.com/account/tokens). Never ask for the token in the chat. If Vercel is already connected it just says so.",
    {
      reason: { type: "string", description: "One short sentence on what it's for, shown on the card." },
      reconnect: { type: "boolean", description: "true only to replace a token that stopped working or to use another account." },
    },
  ),
  tool("vercel_status", "Which Vercel account and team Baba deploys to, the projects there with their addresses, and Baba's recent deploys."),
  tool(
    "vercel_deploy",
    "Put a website or app on the user's Vercel account (waits for the user's approval, unless an owner or admin has trusted deploys of this project for a while; then takes 1 to 10 minutes and returns the address, or the build error). Give EITHER site_id (a website already published with site_publish_preview: its exact files go up, forms keep arriving in Baba) OR zip_file_name (a full-stack app's <name>-app-source.zip in /mnt/session/outputs/: Vercel installs and builds it). Deploying again with the same project_name updates it.",
    {
      project_name,
      site_id: { type: "string", description: "A website Baba published (from site_publish_preview or site_list)." },
      zip_file_name: { type: "string", description: "An app's source zip in /mnt/session/outputs/ with package.json and a build script, e.g. acme-app-source.zip." },
      production: { type: "boolean", description: "Default true: the live address. false = a separate test address (Vercel asks visitors to log in to Vercel unless Deployment Protection is off)." },
    },
    ["project_name"],
  ),
  tool(
    "vercel_deployment_status",
    "Check a deployment that was still building (deployment_id from vercel_deploy): ready, still building, or the build error with the end of the log.",
    { deployment_id: { type: "string" } },
    ["deployment_id"],
  ),
  tool(
    "vercel_request_env",
    "Show a secure settings box in the chat for an app's environment variables on Vercel (API keys, database address, Stripe keys…). The user types the values; they go straight to Vercel encrypted and you never see them. Ask for every variable in the app's .env.example that it needs to run. After the user saves them, redeploy with vercel_deploy.",
    {
      project_name,
      variables: {
        type: "array",
        description: "The settings to ask for.",
        items: {
          type: "object",
          properties: {
            key: { type: "string", description: "e.g. NEXT_PUBLIC_SUPABASE_URL" },
            description: { type: "string", description: "Where the user finds it, in plain words (e.g. 'Supabase → Project Settings → API → Project URL')." },
            secret: { type: "boolean", description: "false only for values that are public anyway (NEXT_PUBLIC_*, a site URL). Default true: shown as a hidden box." },
            value: { type: "string", description: "Only for non-secret values you know for sure (e.g. the site's own address). Never put a key or password here." },
          },
          required: ["key", "description"],
        },
      },
      reason: { type: "string" },
    },
    ["project_name", "variables"],
  ),
  tool(
    "vercel_add_domain",
    "Connect the user's own domain (e.g. www.example.co.uk) to a Vercel project (waits for approval). Returns the exact DNS records the user adds where they bought the domain.",
    { project_name, domain: { type: "string" } },
    ["project_name", "domain"],
  ),
  tool(
    "vercel_add_path",
    "Show a website Baba put on Vercel under a path of a domain, e.g. 6wix.com/bb, without changing the rest of that domain (waits for the user's approval; takes a few minutes). The website's project is deployed again with a copy of the site built for that path, and the Vercel project that serves the domain gets routing rules sending the path there. The domain must be the address of a project in the same Vercel account. Only Baba websites (deployed with site_id), not apps. If that project already has routing rules for the path, nothing changes unless replace_existing is true.",
    {
      project_name: { ...project_name, description: "The Vercel project the website is on (the project_name used with vercel_deploy), not the domain's project." },
      domain: { type: "string", description: "The domain, with or without the path: 6wix.com or 6wix.com/bb (no https://)." },
      path: { type: "string", description: "The path, e.g. /bb (optional if it's in domain)." },
      replace_existing: { type: "boolean", description: "Only after the user agreed to replace the routing rules that decide that path now, as shown by a previous call." },
    },
    ["project_name", "domain"],
  ),
  tool(
    "vercel_remove_path",
    "Stop showing a Vercel website under a path of a domain (removes the routing rules Baba added; waits for the user's approval). The website's other addresses stay.",
    {
      project_name: { ...project_name, description: "The Vercel project the website is on." },
      domain: { type: "string", description: "The domain, with or without the path: 6wix.com or 6wix.com/bb." },
      path: { type: "string", description: "The path, e.g. /bb (optional if it's in domain)." },
    },
    ["project_name", "domain"],
  ),
  tool(
    "vercel_check_domain",
    "Check whether a domain added with vercel_add_domain works yet (DNS and https), and which records are still missing.",
    { project_name, domain: { type: "string" } },
    ["project_name", "domain"],
  ),
];

export const VERCEL_RULES = `
VERCEL (the user's own hosting): use it when the user asks to put a website or app on Vercel, or wants an app
package (logins, admin area, database, payments) to run for real. Baba's own previews and site_publish_production
stay the default for plain websites; don't push Vercel on people who didn't ask.
- Check first with vercel_status (or list_connections). If Vercel isn't connected, call vercel_connect and stop: the
  user pastes a token into the secure box. NEVER ask for a token, key or password in the chat; if someone pastes one,
  tell them to delete it there, revoke it, and use the secure box instead.
- A WEBSITE (static, from the Website Builder): publish it with site_publish_preview first, then vercel_deploy with
  that site_id. Its forms keep arriving in Baba (Websites page) and by email. Changes later: update the preview (same
  site_id) and call vercel_deploy again with the same project_name.
- AN APP (<name>-app-source.zip with package.json): before deploying, read its .env.example and call
  vercel_request_env for the settings it needs to start (database URL and keys, Stripe keys, the site URL); explain
  where each one comes from. Then vercel_deploy with zip_file_name. .env files in the zip are never uploaded.
  If the build fails, send the error and log to the Website Builder to fix (it can run npm run build in the
  sandbox), make the zip again with the same name and deploy again. Never claim an app works with real data until
  the user has added their real settings.
- Every vercel_deploy and vercel_add_domain waits for the user's approval; say what you're about to put live first. (An owner or
  admin can trust deploys of one project for a while: then vercel_deploy runs straight away. Don't mention approval then.)
  The result arrives after a few minutes: give the user the address and what to check. While it runs the chat shows a
  live deploy card (stages, timer, build log, then the link), so don't narrate the progress; after a failed build, say
  in plain words what went wrong and what you'll change.
- Own domain: if the domain is at Hostinger and Hostinger is connected (or the user can connect it), use
  hostinger_point_to_vercel: it does Vercel's side and the DNS in one approved step. Otherwise vercel_add_domain, then
  give the DNS records exactly as returned, in plain steps for their domain provider; vercel_check_domain later.
  Apex domains (example.com) also want www added, and the reverse.
- Path of a domain (the user wants the website at example.com/shop, not shop.example.com): vercel_add_path with the
  website's project_name, the domain and the path, after the website is on Vercel. The rest of the domain keeps
  working. Read its answer and say it plainly:
  - done: give the address (it can take a minute); later deploys keep it working; mention that an Instant Rollback
    to an older deployment would break that path until the next deploy;
  - the domain's project already has routing rules for that path: say what they are, and only after the user agrees
    call again with replace_existing: true;
  - the domain isn't a project in this Vercel account: say so and offer the choices from the answer (Cloudflare's
    cloudflare_add_path if the domain's DNS is on Cloudflare, or a subdomain with vercel_add_domain);
  - routing rules aren't allowed (plan or token): offer a subdomain instead.
  It works for Baba websites only; an app from a source zip would have to be built for the path itself.
  Undo with vercel_remove_path. Never say this can't be done because it's a path: these tools do it.
`;
