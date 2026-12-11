// Sample data for "Websites in one place", the plans, the waitlist and a fake Vercel API
// (VERCEL_API_URL=http://127.0.0.1:54399/vercel). Shapes follow Vercel's official SDK.
const crypto = require("crypto");

function encrypt(plain, secret) {
  const key = Buffer.from(crypto.hkdfSync("sha256", secret, "baba-integrations-salt", "baba-integrations:v2", 32));
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
  const d = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return ["v2", ...[iv, c.getAuthTag(), d].map((b) => b.toString("base64url"))].join(".");
}

module.exports = function setup(data, { USER, OTHER, WS, ago, uuid }) {
  // DEMO=1: the made-up Larkspur café from the example projects (for the demo videos)
  const DEMO = !!process.env.DEMO;
  const BEAN = DEMO ? "larkspur-cafe" : "bean-brew";
  const BEANDOM = DEMO ? "larkspur.example" : "beanandbrew.example";
  const hours = (h) => Date.now() - h * 3600_000;
  const SITE = uuid("sites", 1); // "Bean & Brew café website with online ordering"
  const chat = (i) => uuid("conversations", i);

  data.sites = data.sites.map((s, i) => ({
    ...s,
    workspace_id: WS,
    current_version: i === 1 ? 4 : 2,
    conversation_id: chat(i),
    expires_at: i === 2 ? ago(24) : new Date(Date.now() + 20 * 86400_000).toISOString(),
    production_url: i === 0 ? "https://wmet.babasites.example" : null,
    production_version: i === 0 ? 2 : null,
    custom_domain: null,
    domain_status: null,
    domain_records: [],
    updated_at: ago(i * 30 + 3),
  }));
  data.site_versions = [1, 2, 3, 4].map((v) => ({ id: uuid("site_versions", v), site_id: SITE, workspace_id: WS, version: v, note: ["First version", "New menu page", "Online ordering", "Christmas opening hours"][v - 1], file_count: 6 + v, total_bytes: 40000 * v, created_at: ago(100 - v * 20), created_by: USER, files: [] }));
  data.site_form_submissions = [];

  data.subscription_plans = [
    ["trial", "Free trial", "Try Baba with a small allowance.", "Free", 5, 0.5, ["Ask Baba chat", "Research, writing and data analysis", "2 connected tools"]],
    ["starter", "Starter", "Essential agents for a small business.", "£39 / month", 50, 1, ["Everything in the trial", "Scheduled workflows", "Gmail, Drive and Calendar"]],
    ["professional", "Professional", "More agents, websites and automation.", "£149 / month", 200, 3, ["Everything in Starter", "Website builder with previews", "Database connections", "Webhooks"]],
    ["business", "Business", "Teams with higher limits.", "", 1000, 10, ["Everything in Professional", "Team roles and approvals", "Higher limits"]],
  ].map(([key, name, description, price_label, monthly, cap, features], i) => ({
    id: uuid("subscription_plans", i), key, name, description, price_label, monthly_limit_usd: monthly, daily_limit_usd: null, task_cap_usd: cap, max_workflows: null, max_integrations: null, max_previews: null,
    features, allowed_agents: null, is_public: true, active: true, sort: i + 1, created_at: ago(900), updated_at: ago(10), stripe_price_id: null,
  }));

  data.platform_settings = [{ ...data.platform_settings[0], id: 1, require_approval: true, demo_video_url: process.env.DEMO_VIDEO || null }];

  data.waitlist_entries = [
    { email: "priya@larkspur.example", name: "Priya Shah", company: "Larkspur Café & Bakery", use_case: "A website with our menu, and a weekly sales report from the till exports.", plan_key: "starter", source: "linkedin", status: "waiting", created_at: ago(5) },
    { email: "tom@harbourbikes.example", name: "", company: "", use_case: "", plan_key: null, source: "home", status: "waiting", created_at: ago(30) },
    { email: "jo@northfieldvets.example", name: "Jo Okafor", company: "Northfield Vets", use_case: "Reply to appointment emails and keep our opening hours up to date on the website.", plan_key: "professional", source: "example-cafe-website", status: "invited", created_at: ago(60), invited_at: ago(20) },
    { email: "sam@quayside.example", name: "Sam Lee", company: "Quayside Books", use_case: "Social posts every week.", plan_key: null, source: "home", status: "joined", created_at: ago(200), invited_at: ago(150), joined_at: ago(140) },
  ].map((e, i) => ({ id: uuid("waitlist_entries", i), invited_at: null, joined_at: null, reviewed_at: null, reviewed_by: null, user_id: null, ...e }));

  // ---- Vercel: a Baba website (bean-brew) and an app from a zip (shop-app) ----
  const INTEGRATION = uuid("integrations", 7);
  data.integrations = [{ id: INTEGRATION, workspace_id: WS, provider: "vercel", name: "Vercel", status: "connected", config: { username: "alexm", email: "alex.morgan@example.com", teamId: null, teamName: null, teams: [], deployments: [] }, created_by: USER, created_at: ago(300), updated_at: ago(3) }];
  data.integration_credentials = [{ id: uuid("integration_credentials", 7), integration_id: INTEGRATION, workspace_id: WS, secret_enc: encrypt("vercel-mock-token", "sb_secret_mock"), created_at: ago(300) }];

  const row = (o) => ({ id: crypto.randomUUID(), workspace_id: WS, production: true, status: "ready", site_id: null, site_version: null, zip_name: null, conversation_id: null, created_by: USER, finished_at: null, error: null, ...o });
  data.vercel_deploys = DEMO ? [
    row({ project: BEAN, deployment_id: "dpl_bean3", url: `https://${BEAN}-c3.vercel.app`, source: "site", site_id: SITE, site_version: 3, conversation_id: chat(1), created_at: ago(26) }),
    row({ project: BEAN, deployment_id: "dpl_bean2", url: `https://${BEAN}-b2.vercel.app`, source: "site", site_id: SITE, site_version: 2, conversation_id: chat(1), created_by: OTHER, created_at: ago(70) }),
    row({ project: BEAN, deployment_id: "dpl_bean1", url: `https://${BEAN}-a1.vercel.app`, source: "site", site_id: SITE, site_version: 1, conversation_id: chat(1), created_at: ago(140) }),
  ] : [
    row({ project: BEAN, deployment_id: "dpl_bean3", url: `https://${BEAN}-c3.vercel.app`, source: "site", site_id: SITE, site_version: 3, conversation_id: chat(1), created_at: ago(26) }),
    row({ project: BEAN, deployment_id: "dpl_bean2", url: `https://${BEAN}-b2.vercel.app`, source: "site", site_id: SITE, site_version: 2, conversation_id: chat(1), created_by: OTHER, created_at: ago(70) }),
    row({ project: BEAN, deployment_id: "dpl_bean1", url: `https://${BEAN}-a1.vercel.app`, source: "site", site_id: SITE, site_version: 1, conversation_id: chat(1), status: "failed", error: "Build failed: Module not found 'react-icons'", created_at: ago(90) }),
    row({ project: "shop-app", deployment_id: "dpl_shop2", url: "https://shop-app-x2.vercel.app", source: "zip", zip_name: "wmet-site-source.zip", conversation_id: chat(0), created_at: ago(4) }),
    row({ project: "landing", deployment_id: "dpl_land1", url: "https://landing-l1.vercel.app", source: "rebuild", created_at: ago(8) }),
    row({ project: "shop-app", deployment_id: "dpl_shop1", url: "https://shop-app-x1.vercel.app", source: "zip", zip_name: "wmet-site-source.zip", conversation_id: chat(0), created_at: ago(50) }),
  ];

  const dep = (uid, name, h, state = "READY", extra = {}) => ({ uid, name, url: `${name}-${uid.slice(-2)}.vercel.app`, created: hours(h), createdAt: hours(h), readyState: state, state, target: "production", creator: { username: "alexm" }, inspectorUrl: `https://vercel.com/alexm/${name}/${uid}`, isRollbackCandidate: state === "READY", ...extra });
  const vercel = {
    projects: {
      [BEAN]: { id: "prj_bean", name: BEAN, framework: null, current: "dpl_bean3", lastAliasRequest: null, domains: [
        { name: `${BEAN}.vercel.app`, apexName: `${BEAN}.vercel.app`, verified: true },
        { name: BEANDOM, apexName: BEANDOM, verified: true },
        { name: `www.${BEANDOM}`, apexName: BEANDOM, verified: true, redirect: BEANDOM },
      ] },
      landing: { id: "prj_land", name: "landing", framework: "nextjs", current: "dpl_land1", lastAliasRequest: null, domains: [{ name: "landing.vercel.app", apexName: "landing.vercel.app", verified: true }] },
      "six-main": { id: "prj_six", name: "six-main", framework: "nextjs", current: "dpl_six1", lastAliasRequest: null, domains: [{ name: "six-main.vercel.app", apexName: "six-main.vercel.app", verified: true }, { name: "6wix.com", apexName: "6wix.com", verified: true }] },
      "shop-app": { id: "prj_shop", name: "shop-app", framework: "nextjs", current: "dpl_shop2", lastAliasRequest: null, domains: [{ name: "shop-app.vercel.app", apexName: "shop-app.vercel.app", verified: true }] },
    },
    deployments: [
      dep("dpl_bean3", BEAN, 26), dep("dpl_bean2", BEAN, 70), dep("dpl_bean1", BEAN, 90, "ERROR", { errorMessage: "Build failed", isRollbackCandidate: false }),
      dep("dpl_land1", "landing", 8),
      dep("dpl_shop2", "shop-app", 4), dep("dpl_shop1", "shop-app", 50), dep("dpl_shopP", "shop-app", 48, "READY", { target: null, isRollbackCandidate: false }),
    ],
    polls: {},
    // Project routing rules: live and staged versions per project
    rules: { prj_six: { live: [{ id: "rt_blog", name: "Blog", enabled: true, rawSrc: "/blog/:path*", rawDest: "https://blog.example.net/:path*", route: { src: "^/blog(?:/(.*))?$" } }], staged: null, version: 1 } },
    failRoutes: process.env.FAIL_ROUTES || "",
  };
  const rulesOf = (id) => (vercel.rules[id] ||= { live: [], staged: null, version: 1 });
  const stage = (r) => (r.staged ||= { id: `ver_${++r.version}`, routes: JSON.parse(JSON.stringify(r.live)) });
  if (DEMO) {
    delete vercel.projects.landing;
    delete vercel.projects["shop-app"];
    vercel.deployments = [dep("dpl_bean3", BEAN, 26), dep("dpl_bean2", BEAN, 70), dep("dpl_bean1", BEAN, 140)];
    data.integrations[0].config = { ...data.integrations[0].config, username: "larkspur", email: "priya@larkspur.example" };
  }
  const byName = (name) => vercel.projects[name] || Object.values(vercel.projects).find((p) => p.id === name);
  const projectOf = (d) => vercel.projects[d.name];

  return function handleVercel(req, res, p, url, body, json) {
    if (!p.startsWith("/vercel/")) return false;
    const path = p.slice("/vercel".length);
    console.log("VERCEL", req.method, path, url.search);
    if ((req.headers.authorization || "") !== "Bearer vercel-mock-token") return json(res, 403, { error: { code: "forbidden", message: "Not authorized", invalidToken: true } }), true;
    let m;
    if (path === "/v10/projects" && req.method === "GET") {
      return json(res, 200, { projects: Object.values(vercel.projects).map((p) => ({ id: p.id, name: p.name, framework: p.framework, updatedAt: hours(2), targets: { production: { alias: p.domains.filter((d) => !d.redirect).map((d) => d.name) } } })) }), true;
    }
    if ((m = path.match(/^\/v9\/projects\/([^/]+)\/domains$/))) {
      const proj = byName(decodeURIComponent(m[1]));
      return json(res, proj ? 200 : 404, proj ? { domains: proj.domains } : { error: { code: "not_found", message: "Project not found" } }), true;
    }
    if ((m = path.match(/^\/v9\/projects\/([^/]+)$/))) {
      const proj = byName(decodeURIComponent(m[1]));
      if (!proj) return json(res, 404, { error: { code: "not_found", message: "Project not found" } }), true;
      const cur = vercel.deployments.find((d) => d.uid === proj.current);
      return json(res, 200, { id: proj.id, name: proj.name, framework: proj.framework, targets: { production: cur ? { id: cur.uid, url: cur.url, alias: proj.domains.filter((d) => !d.redirect).map((d) => d.name), readyState: cur.readyState, createdAt: cur.createdAt } : null }, lastAliasRequest: proj.lastAliasRequest }), true;
    }
    if (path === "/v7/deployments") {
      const proj = byName(url.searchParams.get("projectId"));
      const list = vercel.deployments.filter((d) => proj && d.name === proj.name).sort((a, b) => b.createdAt - a.createdAt);
      // A redeploy that's building becomes ready after a few looks
      for (const d of list) if (d.readyState === "BUILDING" && (vercel.polls[d.uid] = (vercel.polls[d.uid] || 0) + 1) > 3) {
        Object.assign(d, { readyState: "READY", state: "READY", isRollbackCandidate: true, readySubstate: projectOf(d).lastAliasRequest?.type === "rollback" ? "STAGED" : "PROMOTED" });
        if (d.readySubstate === "PROMOTED") projectOf(d).current = d.uid; // Vercel moves the production domains by itself
      }
      return json(res, 200, { deployments: list }), true;
    }
    if ((m = path.match(/^\/v6\/domains\/([^/]+)\/config$/))) {
      const domain = decodeURIComponent(m[1]);
      return json(res, 200, !DEMO && domain === BEANDOM ? { misconfigured: true, recommendedIPv4: [{ rank: 1, value: ["76.76.21.21"] }] } : { misconfigured: false, recommendedCNAME: [{ rank: 1, value: "cname.vercel-dns.com." }] }), true;
    }
    if ((m = path.match(/^\/v10\/projects\/([^/]+)\/promote\/([^/]+)$/)) && req.method === "POST") {
      const proj = byName(m[1]);
      proj.current = m[2];
      proj.lastAliasRequest = { type: "promote", toDeploymentId: m[2], fromDeploymentId: null, jobStatus: "succeeded", requestedAt: Date.now() };
      const d = vercel.deployments.find((x) => x.uid === m[2]);
      if (d) d.readySubstate = "PROMOTED";
      return json(res, 201, {}), true;
    }
    if ((m = path.match(/^\/v1\/projects\/([^/]+)\/rollback\/([^/]+)$/)) && req.method === "POST") {
      const proj = byName(m[1]);
      proj.lastAliasRequest = { type: "rollback", toDeploymentId: m[2], fromDeploymentId: proj.current, jobStatus: "succeeded", requestedAt: Date.now() };
      proj.current = m[2];
      return json(res, 201, {}), true;
    }
    if (path === "/v2/files" && req.method === "POST") {
      (vercel.blobs ||= {})[req.headers["x-now-digest"]] = String(body || "");
      return json(res, 200, {}), true;
    }
    if ((m = path.match(/^\/v1\/projects\/([^/]+)\/routes\/versions$/)) && req.method === "POST") {
      const r = rulesOf(m[1]);
      const b = JSON.parse(body || "{}");
      if (!r.staged || r.staged.id !== b.id) return json(res, 404, { error: { code: "not_found", message: "Version not found" } }), true;
      if (b.action === "promote") r.live = r.staged.routes;
      const id = r.staged.id;
      r.staged = null;
      return json(res, 200, { version: { id, isLive: b.action === "promote", isStaging: false } }), true;
    }
    if ((m = path.match(/^\/v1\/projects\/([^/]+)\/routes$/))) {
      if (vercel.failRoutes === "read") return json(res, 403, { error: { code: "forbidden", message: "Routing rules aren't available on the Hobby plan" } }), true;
      const r = rulesOf(m[1]);
      const b = JSON.parse(body || "{}");
      if (req.method === "GET") {
        const v = r.staged ? { id: r.staged.id, isStaging: true, isLive: false } : { id: `ver_${r.version}`, isStaging: false, isLive: true };
        return json(res, 200, { routes: r.staged ? r.staged.routes : r.live, version: { ...v, createdBy: "u1", lastModified: Date.now(), s3Key: "x" } }), true;
      }
      if (req.method === "POST") {
        if (vercel.failRoutes === "add" && stage(r).routes.some((x) => x.name.startsWith("baba-path"))) return json(res, 500, { error: { code: "internal", message: "Something broke" } }), true;
        const st = stage(r);
        const route = { id: `rt_${crypto.randomBytes(3).toString("hex")}`, name: b.route.name, description: b.route.description, enabled: b.route.enabled !== false, rawSrc: b.route.route.src, rawDest: b.route.route.dest, route: b.route.route, srcSyntax: b.route.srcSyntax };
        if (b.position?.placement === "start") st.routes.unshift(route);
        else st.routes.push(route);
        return json(res, 200, { route, version: { id: st.id, isStaging: true, isLive: false } }), true;
      }
      if (req.method === "DELETE") {
        const st = stage(r);
        const before = st.routes.length;
        st.routes = st.routes.filter((x) => !b.routeIds.includes(x.id));
        return json(res, 200, { deletedCount: before - st.routes.length, version: { id: st.id, isStaging: true } }), true;
      }
    }
    if (path === "/__vercel_fail") return (vercel.failRoutes = url.searchParams.get("mode") || ""), json(res, 200, { mode: vercel.failRoutes }), true;
    if (path === "/__vercel_state") return json(res, 200, { rules: vercel.rules, lastFiles: vercel.lastFiles, html: Object.fromEntries((vercel.lastFiles || []).filter((f) => /index\.html$/.test(f.file)).map((f) => [f.file, (vercel.blobs || {})[f.sha] || ""])) }), true;
    if (path === "/v13/deployments" && req.method === "POST") {
      const b = JSON.parse(body || "{}");
      vercel.lastFiles = (b.files || []).map((f) => ({ file: f.file, sha: f.sha }));
      const proj = byName(b.project || b.name);
      const uid = `dpl_${crypto.randomBytes(4).toString("hex")}`;
      const d = dep(uid, proj.name, 0, "BUILDING", { isRollbackCandidate: false });
      vercel.deployments.push(d);
      return json(res, 200, { id: uid, url: d.url, name: proj.name, projectId: proj.id, readyState: "BUILDING", target: "production", inspectorUrl: d.inspectorUrl, createdAt: d.createdAt }), true;
    }
    if ((m = path.match(/^\/v13\/deployments\/([^/]+)$/))) {
      const d = vercel.deployments.find((x) => x.uid === m[1]);
      if (!d) return json(res, 404, { error: { code: "not_found", message: "Deployment not found" } }), true;
      if (d.readyState === "BUILDING" && (vercel.polls[d.uid] = (vercel.polls[d.uid] || 0) + 1) > 3) Object.assign(d, { readyState: "READY", state: "READY", isRollbackCandidate: true, readySubstate: projectOf(d).lastAliasRequest?.type === "rollback" ? "STAGED" : "PROMOTED" });
      const proj = projectOf(d);
      if (d.readyState === "READY" && d.readySubstate !== "STAGED" && d.target === "production" && proj.current !== d.uid && d.createdAt > Date.now() - 600_000) proj.current = d.uid;
      return json(res, 200, { id: d.uid, url: d.url, name: d.name, projectId: proj.id, readyState: d.readyState, readySubstate: d.readySubstate, target: d.target, aliasAssigned: d.readyState === "READY" && d.readySubstate !== "STAGED" ? Date.now() : null, inspectorUrl: d.inspectorUrl, createdAt: d.createdAt, alias: proj.domains.map((x) => x.name) }), true;
    }
    if (/^\/v3\/deployments\/[^/]+\/events$/.test(path)) return json(res, 200, [{ type: "stdout", payload: { text: "Running build in Washington, D.C., USA (East) – iad1" } }, { type: "stdout", payload: { text: "Build Completed in /vercel/output [14s]" } }]), true;
    if (path === "/v2/user") return json(res, 200, { user: { id: "u1", username: "alexm", email: "alex.morgan@example.com" } }), true;
    if (path === "/v2/teams") return json(res, 200, { teams: [] }), true;
    return json(res, 404, { error: { code: "not_found", message: "mock vercel: " + path } }), true;
  };
};
