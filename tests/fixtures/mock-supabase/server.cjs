// A stand-in Supabase (auth + PostgREST) with made-up sample data, so every signed-in screen can be
// opened in a browser without a real database (used by npm run test:website-live). Not a real
// database: filters are approximate (MOCK_EXACT_FILTERS=1 makes gt/gte/lt/lte real; col->>key reads
// inside a JSON column). Writes are echoed, or kept in memory with STORE=1.
//   node tests/fixtures/mock-supabase/server.cjs     (MOCK_PORT, default 54399)
// It also answers a few Claude API calls for screens that read costs (point ANTHROPIC_BASE_URL at it
// only when testing without real Claude).
const http = require("http");
const crypto = require("crypto");
const { tables, enums } = require("./schema.json");
global.choiceFiles = process.env.CHOICES ? require("./choice-files.cjs") : null;
const checks = require("./checks.json");

const PORT = Number(process.env.MOCK_PORT || 54399);
const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const WS2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const now = Date.now();
const ago = (h) => new Date(now - h * 3600_000).toISOString();
const uuid = (table, i) => {
  const h = crypto.createHash("md5").update(`${table}:${i}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

const LONG = "PROJECT: Premium Website Redesign – West Midlands Educational Trust with donations, events and a full admin area";
const data = {};

function value(table, col, type, i) {
  const nullable = type.includes("| null");
  const t = type.replace(" | null", "").trim();
  if (col === "id") return uuid(table, i);
  const allowed = checks[table]?.[col];
  if (allowed) return allowed[i % allowed.length];
  if (["user_id", "created_by", "reviewed_by", "decided_by", "invited_by", "owner_id", "actor_id", "uploaded_by", "updated_by", "resolved_by"].includes(col)) return i % 3 === 2 ? OTHER : USER;
  if (col === "workspace_id") return WS;
  if (col.endsWith("_id")) {
    const ref = `${col.slice(0, -3)}s`;
    if (tables[ref]) return uuid(ref, i % 3);
    return nullable ? null : `${col}-${i}`;
  }
  if (/_at$|_on$/.test(col)) return col === "finished_at" || col === "expires_at" ? (nullable && i === 0 ? null : ago(i * 5)) : ago(i * 7 + 1);
  if (t.startsWith('Database["public"]["Enums"]')) {
    const name = t.match(/\["(\w+)"\]$/)[1];
    const list = enums[name];
    return list[i % list.length];
  }
  if (t === "boolean") return col === "enabled" || col === "is_active" || col.startsWith("allow") ? true : false;
  if (t === "number") return /cents/.test(col) ? 1234 + i * 501 : /usd/.test(col) ? 25 : /bytes/.test(col) ? 53_000 * (i + 1) : i + 1;
  if (t === "Json") return /steps|items|tools|agents|columns|rows|variables|fields|data/.test(col) ? [] : {};
  if (t.endsWith("[]")) return [];
  if (col === "timezone") return "Europe/London";
  if (col === "email") return i === 0 ? "alex.morgan@example.com" : `sam.taylor${i}@example.com`;
  if (/name|title/.test(col)) return `${table.replace(/_/g, " ")} sample ${i + 1}`;
  if (/url/.test(col)) return nullable ? null : "https://example.com";
  return nullable ? null : `sample ${col} ${i + 1}`;
}

for (const [name, { columns }] of Object.entries(tables)) {
  data[name] = Array.from({ length: 3 }, (_, i) => Object.fromEntries(Object.entries(columns).map(([col, type]) => [col, value(name, col, type, i)])));
}

// ---- Realistic rows where the screens care ----
data.profiles = [
  { id: USER, email: "alex.morgan@example.com", full_name: "Alex Morgan", avatar_url: null, created_at: ago(900), updated_at: ago(2) },
  { id: OTHER, email: "sam.taylor@example.com", full_name: "Samantha Taylor-Richardson", avatar_url: null, created_at: ago(500), updated_at: ago(5) },
].map((p, i) => ({ ...data.profiles[i], language: "en", timezone: "Europe/London", job_title: null, phone: null, quiet_hours: null, ...p }));
const wsBase = data.workspaces[0];
data.workspaces = [
  { ...wsBase, id: WS, name: "HSA workspace", slug: "hsa", task_cap_usd: 10, monthly_limit_usd: 50, logo_url: null },
  { ...wsBase, id: WS2, name: "West Midlands Educational Trust (WMET) charity projects", slug: "wmet", task_cap_usd: 5, monthly_limit_usd: 100, logo_url: null },
];
data.workspace_members = [
  { workspace_id: WS, user_id: USER, role: "owner", created_at: ago(900) },
  { workspace_id: WS2, user_id: USER, role: "admin", created_at: ago(300) },
  { workspace_id: WS, user_id: OTHER, role: "member", created_at: ago(200) },
];
data.platform_accounts = data.platform_accounts.map((a, i) => ({ ...a, user_id: i === 0 ? USER : i === 1 ? OTHER : "33333333-3333-4333-8333-333333333333", status: i === 2 ? "pending_approval" : "approved", is_admin: i === 0 }));
data.platform_settings = [{ ...data.platform_settings[0], maintenance_mode: process.env.MOCK_MAINTENANCE === "1", maintenance_message: "Back by 3pm." }];
// MOCK_NOT_ADMIN=1: the signed-in person is an ordinary member (to see what maintenance mode does to them)
if (process.env.MOCK_NOT_ADMIN === "1") data.platform_accounts[0].is_admin = false;
const titles = [LONG, "Write a polite reply to the supplier about the late delivery", "Weekly sales summary", "Make a logo for the bakery", "Plan the charity fun run"];
data.conversations = titles.map((title, i) => ({ id: uuid("conversations", i), workspace_id: WS, title, created_by: USER, created_at: ago(i * 20 + 1), updated_at: ago(i * 3 + 0.2), claude_session_id: `sesn_${i}`, cost_cents: 3274 - i * 600, cap_cents: 3016, paused: i === 0 }));
const statuses = ["running", "succeeded", "failed", "paused", "needs_approval", "succeeded"];
data.tasks = statuses.map((status, i) => ({
  id: uuid("tasks", i), workspace_id: WS, conversation_id: uuid("conversations", i % 5), workflow_id: null, created_by: USER, request: i === 0 ? LONG : titles[i % titles.length], status,
  agents: ["Website Builder", "Designer", "QA"].slice(0, (i % 3) + 1), steps: [{ id: "s1", label: "Planning the pages", status: "done", at: ago(i + 1) }, { id: "s2", label: "Building the website", status: status === "running" ? "running" : "done", at: ago(i + 0.5) }],
  cost_cents: 2500 - i * 300, cap_cents: 3000, error: status === "failed" ? "Claude was overloaded and the task stopped after several retries." : null, started_at: ago(i * 6 + 1), finished_at: status === "running" ? null : ago(i * 6),
}));
const fileNames = ["wmet-site.zip", "Quarterly report with a very long descriptive file name for the trustees.docx", "sales.xlsx", "home-page.png", "pitch.pptx"];
data.files = fileNames.map((name, i) => ({ ...data.files[0], id: uuid("files", i), workspace_id: WS, conversation_id: uuid("conversations", i % 5), task_id: uuid("tasks", i % 5), claude_file_id: `file_${i}`, name, kind: ["website", "document", "spreadsheet", "other", "presentation"][i], size_bytes: 53_000 * (i + 1) * 40, created_at: ago(i * 9 + 1) }));
data.notifications = data.notifications.map((n, i) => ({ ...n, user_id: USER, workspace_id: WS, title: ["Baba needs your OK", "Paused at the spending cap", "Task finished: Weekly sales summary"][i], body: "PROJECT: Premium Website Redesign – WMET", read_at: i === 2 ? ago(1) : null, link: "/ask" }));
data.memory_entries = data.memory_entries.map((m, i) => ({ ...m, workspace_id: WS, content: ["Our brand colours are deep green and gold.", "Invoices go to accounts@example.com; always cc the treasurer on anything over £500, and keep the tone friendly but formal.", "Opening hours: Mon–Sat 8am–6pm"][i] }));
data.workspace_requests = data.workspace_requests.map((r, i) => ({ ...r, user_id: OTHER, status: "pending", name: ["Charity shop", "Fun run 2027 – organising committee and volunteers", "Bakery"][i], reason: null, workspace_id: null, decided_by: null, decided_at: null }));
data.workspace_invites = data.workspace_invites.map((r, i) => ({ ...r, email: `new.person${i}@example.com`, role: "member", accepted_at: null }));
data.tool_approvals = data.tool_approvals.map((a) => ({ ...a, status: "pending" }));
data.integrations = [];
data.integration_credentials = [];
// One row per person at most (user_id is the real table's primary key): start with none, as a new account does
data.user_chat_settings = [];
// ---- Feedback check: a chat with a Done block and a reply, plus some likes and dislikes ----
{
  const conv = uuid("conversations", 1);
  const items = [
    { id: "fb-u1", type: "user", text: "Write a polite reply to the supplier about the late delivery", attachments: [] },
    { id: "fb-p1", type: "progress", title: "Done", steps: [{ id: "s1", label: "Read the supplier email", status: "done" }, { id: "s2", label: "Drafted the reply", status: "done" }] },
    { id: "fb-t1", type: "text", text: "Here's a draft:\n\nDear Sam, thanks for letting us know about the delay. Could you confirm the new delivery date by Friday?" },
    { id: "fb-u2", type: "user", text: "Make it shorter", attachments: [] },
    { id: "fb-t2", type: "markdown", text: "**Shorter:** Thanks for the heads-up, Sam. Please confirm the new date by Friday." },
  ];
  data.conversation_items = items.map((item, i) => ({ id: uuid("conversation_items", i), workspace_id: WS, conversation_id: conv, client_id: item.id, type: item.type, data: item, position: i, created_at: ago(30 - i), updated_at: ago(30 - i) }));
  const fb = (i, o) => ({ id: uuid("message_feedback", i), workspace_id: WS, conversation_id: conv, user_id: OTHER, note: "", message: "", request: "", status: "open", admin_note: "", resolved_by: null, resolved_at: null, notified_at: null, created_at: ago(i * 30 + 2), updated_at: ago(i * 30 + 2), ...o });
  data.message_feedback = [
    fb(0, { item_id: "fb-t1", rating: "down", note: "Too formal, and it forgot to mention the order number 4471.", message: items[2].text, request: items[0].text }),
    fb(1, { item_id: "fb-t2", rating: "up", note: "Perfect length, thanks!", message: items[4].text, request: items[3].text }),
    fb(2, { item_id: "fb-p1", rating: "down", note: "", status: "resolved", admin_note: "Baba now always includes the order number from the email.", resolved_by: USER, resolved_at: ago(10), notified_at: ago(10), message: "Done\n- Read the supplier email\n- Drafted the reply", request: items[0].text }),
  ];
}
data.sites = data.sites.map((s, i) => ({ ...s, name: ["WMET charity", "Bean & Brew café website with online ordering", "Fun run"][i], slug: `site-${i}`, status: "published" }));

const handleVercel = require("./websites.cjs")(data, { USER, OTHER, WS, ago, uuid });

// ---- PostgREST-ish querying ----
function splitTop(s) {
  const out = [];
  let depth = 0, cur = "";
  for (const ch of s) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      out.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function embed(table, row, select) {
  if (!select || select === "*") return row;
  const out = { ...row };
  for (const part of splitTop(select)) {
    const m = part.match(/^(?:(\w+):)?(\w+)(?:!\w+)?\s*\((.*)\)$/s);
    if (!m) continue;
    const [, alias, rel, inner] = m;
    const key = alias || rel;
    const own = tables[table]?.relationships.find((r) => r.ref === rel);
    if (own) {
      const target = (data[rel] || []).find((r) => r[own.refColumns[0]] === row[own.columns[0]]);
      out[key] = target ? embed(rel, target, inner) : null;
      continue;
    }
    const back = tables[rel]?.relationships.find((r) => r.ref === table);
    if (back) {
      const rows = (data[rel] || []).filter((r) => r[back.columns[0]] === row[back.refColumns[0]]).map((r) => embed(rel, r, inner));
      out[key] = back.oneToOne ? (rows[0] ?? null) : rows;
      continue;
    }
    if (rel === "profiles" && row.user_id) {
      const p = data.profiles.find((x) => x.id === row.user_id);
      out[key] = p ? embed("profiles", p, inner) : null;
      continue;
    }
    const fk = `${rel.replace(/s$/, "")}_id`;
    const target = row[fk] && (data[rel] || []).find((r) => r.id === row[fk]);
    out[key] = target ? embed(rel, target, inner) : null;
  }
  return out;
}

const EXACT = process.env.MOCK_EXACT_FILTERS === "1";
const RESERVED = new Set(["select", "order", "limit", "offset", "or", "and", "on_conflict", "columns"]);
function applyFilters(rows, params) {
  let out = rows;
  for (const [key, raw] of params) {
    if (RESERVED.has(key) || key.includes(".")) continue;
    const m = raw.match(/^(not\.)?(eq|neq|in|is|gte|lte|gt|lt|ilike|like)\.(.*)$/s);
    if (!m) continue;
    const [, not, op, val] = m;
    const test = (v) => {
      if (op === "eq") return String(v) === val;
      if (op === "neq") return String(v) !== val;
      if (op === "in") return val.replace(/^\(|\)$/g, "").split(",").map((x) => x.replace(/^"|"$/g, "")).includes(String(v));
      if (op === "is") return val === "null" ? v === null || v === undefined : String(v) === val;
      // MOCK_EXACT_FILTERS=1 (tests): ranges compare for real (numbers, then dates, then text)
      if (EXACT && (op === "gte" || op === "lte" || op === "gt" || op === "lt")) {
        if (v === null || v === undefined) return false;
        const num = (x) => (typeof x === "number" || /^-?\d+(\.\d+)?$/.test(String(x)) ? Number(x) : NaN);
        const day = (x) => (/^\d{4}-\d{2}-\d{2}/.test(String(x)) ? Date.parse(String(x)) : NaN);
        let a = num(v);
        let b = num(val);
        if (Number.isNaN(a) || Number.isNaN(b)) [a, b] = [day(v), day(val)];
        const cmp = Number.isNaN(a) || Number.isNaN(b) ? (String(v) < val ? -1 : String(v) > val ? 1 : 0) : a - b;
        return op === "gte" ? cmp >= 0 : op === "lte" ? cmp <= 0 : op === "gt" ? cmp > 0 : cmp < 0;
      }
      // ...and like/ilike match for real (% and _ as wildcards, \ before one of them for the character itself)
      if (EXACT && (op === "like" || op === "ilike")) {
        const special = /[.*+?^${}()|[\]\\]/g;
        const pattern = val.replace(/\\(.)|([%_])|([^\\%_]+)/gs, (_m, escaped, wild, text) =>
          escaped !== undefined ? escaped.replace(special, "\\$&") : wild ? (wild === "%" ? ".*" : ".") : text.replace(special, "\\$&"),
        );
        return new RegExp(`^${pattern}$`, op === "ilike" ? "is" : "s").test(String(v ?? ""));
      }
      return true;
    };
    // config->>hookId: a value inside a JSON column (like the real database)
    const arrow = key.indexOf("->>");
    const col = arrow > 0 ? key.slice(0, arrow) : key;
    const read = (r) => (arrow > 0 ? (r[col] && typeof r[col] === "object" ? r[col][key.slice(arrow + 3)] ?? null : null) : r[col]);
    out = out.filter((r) => (col in r ? (not ? !test(read(r)) : test(read(r))) : true));
  }
  return out;
}

const json = (res, status, body, headers = {}) => {
  res.writeHead(status, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "*", "Access-Control-Expose-Headers": "Content-Range", ...headers });
  res.end(body === undefined ? "" : JSON.stringify(body));
};

const b64url = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
function token() {
  const payload = { sub: USER, aud: "authenticated", role: "authenticated", email: "alex.morgan@example.com", aal: "aal1", session_id: "s1", iat: Math.floor(now / 1000), exp: Math.floor(now / 1000) + 30 * 86400 };
  const head = b64url({ alg: "HS256", typ: "JWT" });
  const body = b64url(payload);
  const sig = crypto.createHmac("sha256", "mock").update(`${head}.${body}`).digest("base64url");
  return `${head}.${body}.${sig}`;
}
const authUser = { id: USER, aud: "authenticated", role: "authenticated", email: "alex.morgan@example.com", email_confirmed_at: ago(900), app_metadata: { provider: "email" }, user_metadata: { full_name: "Alex Morgan" }, factors: [], identities: [], created_at: ago(900), updated_at: ago(1) };
const session = () => ({ access_token: token(), token_type: "bearer", expires_in: 30 * 86400, expires_at: Math.floor(now / 1000) + 30 * 86400, refresh_token: "mock-refresh", user: authUser });

const insights = {
  days: 30, since: ago(720),
  daily: Array.from({ length: 30 }, (_, i) => ({ day: ago((29 - i) * 24).slice(0, 10), active: (i * 7) % 13 + 2, signups: i % 4, tasks: (i * 5) % 17 + 1, succeeded: (i * 5) % 17, failed: i % 3 })),
  active_users: 42, active_last_7: 19, active_today: 6,
  features: [{ label: "Ask Baba", n: 340 }, { label: "Website Builder previews published", n: 51 }, { label: "Workflows", n: 22 }],
  pages: [{ page: "/ask", views: 1200, people: 40 }, { page: "/settings?tab=notifications-and-other-long-addresses", views: 90, people: 12 }],
  events: [{ name: "pwa_installed_from_the_install_banner_on_android", n: 14, people: 14 }, { name: "push_enabled", n: 30, people: 28 }],
  funnel: { signed_up: 60, first_task: 41, came_back: 30 },
  app_usage: { installed_app_users: 17, phone_users: 25, tracked_users: 42 },
};
data.error_events = [0, 1, 2].map((i) => ({ id: uuid("err", i), source: ["server", "browser", "baba-task"][i], name: ["TypeError", "Task failed", "ChunkLoadError"][i], message: "Cannot read properties of undefined (reading 'map') at https://d2boik4dr2ej1o.cloudfront.net/_next/static/chunks/0_oiai4j0uoif.js:1:14776", fingerprint: `fp${i}`, count: 3 + i * 10, first_seen: ago(48), last_seen: ago(i + 1), resolved_at: null, url: "https://d2boik4dr2ej1o.cloudfront.net/ask?c=c41824b1-2f4f-40b8-821d-967b560c4ce3", route: "/ask", user_id: USER, workspace_id: WS, extra: {}, stack: "TypeError: x\n at y" }));
data.audit_logs = [0, 1, 2].map((i) => ({ ...data.audit_logs[i], action: ["workspace.request", "limits.update", "account.approve"][i], details: { reason: "Long reason text " + "x".repeat(80) } }));
const RPC = {
  insights, my_invites: [], my_account_has_password: true, rate_limit_hit: false, ensure_workspace: null, claim_baba_follower: true, release_baba_follower: null, record_error: null, prune_app_events: null };

// With real Claude behind the app (npm run test:website-live): every chat's spending cap is set
// here, and the made-up past tasks cost nothing, so only the run's own chats count against the
// workspace's monthly and daily limits
if (process.env.MOCK_TASK_CAP_USD) {
  for (const ws of data.workspaces) ws.task_cap_usd = Number(process.env.MOCK_TASK_CAP_USD);
  for (const task of data.tasks) task.cost_cents = 0;
}

/** Website files uploaded while STORE=1 (path in the "sites" bucket → contents). */
const storedFiles = new Map();

http
  .createServer((req, res) => {
    const url = new URL(req.url, `http://localhost:${PORT}`);
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      if (req.method === "OPTIONS") return json(res, 204);
      const p = url.pathname;
      if (handleVercel(req, res, p, url, body, json)) return;
      if (p === "/auth/v1/user") return json(res, 200, authUser);
      if (p.startsWith("/auth/v1/admin/users")) {
        const users = data.profiles.concat([{ id: "33333333-3333-4333-8333-333333333333", email: "waiting.person@example.com", full_name: "Waiting Person" }]).map((u, i) => ({ ...authUser, id: u.id, email: u.email, user_metadata: { full_name: u.full_name }, created_at: ago(i * 50 + 2), last_sign_in_at: ago(i + 1) }));
        if (/\/admin\/users\/[\w-]+/.test(p)) return json(res, 200, users[0]);
        return json(res, 200, { users, aud: "authenticated", total: users.length });
      }
      if (p === "/auth/v1/token") return json(res, 200, session());
      if (p === "/auth/v1/logout") return json(res, 204);
      if (p.startsWith("/auth/v1/factors")) return json(res, 200, { totp: [], all: [] });
      if (p.includes("passkey")) return json(res, 200, []);
      if (p.startsWith("/auth/v1/")) return json(res, 200, {});
      // STORE=1: websites' files are kept in memory (upload, read, remove), so publishing works end to end
      if (process.env.STORE === "1" && (p === "/storage/v1/object/sites" || p.startsWith("/storage/v1/object/sites/"))) {
        const key = decodeURIComponent(p.slice("/storage/v1/object/sites/".length));
        if (req.method === "POST" || req.method === "PUT") {
          storedFiles.set(key, { body, type: req.headers["content-type"] || "application/octet-stream" });
          return json(res, 200, { Key: `sites/${key}`, Id: key });
        }
        if (req.method === "DELETE") {
          const prefixes = (JSON.parse(body || "{}").prefixes || []).filter((k) => storedFiles.delete(k));
          return json(res, 200, prefixes.map((name) => ({ name })));
        }
        if (req.method === "GET" && storedFiles.has(key)) {
          const file = storedFiles.get(key);
          res.writeHead(200, { "content-type": file.type });
          return res.end(file.body);
        }
      }
      // A published site's files (for host deploys): a small page per path
      if (req.method === "GET" && p.startsWith("/storage/v1/object/sites/")) {
        const file = p.split("/").slice(-1)[0];
        res.writeHead(200, { "content-type": "application/octet-stream" });
        return res.end(file.endsWith(".html") ? `<!doctype html><title>${file}</title><a href="https://__baba_site__/">home</a><a href="/__baba_base__">start</a><a href="/__baba_base__/menu">menu</a><script src="/__baba_base__/_next/static/app.js"></script><form action="__BABA_FORM_ENDPOINT__"></form>` : `/* ${file} */`);
      }
      // Listing the "sites" bucket (Admin → System health → Backups only checks that it can be read)
      if (req.method === "POST" && p === "/storage/v1/object/list/sites") {
        return json(res, 200, [...storedFiles.keys()].slice(0, 1).map((name) => ({ name, id: name, metadata: {} })));
      }
      if (p.startsWith("/storage/v1/")) return json(res, 404, { error: "not found" });
      if (p.startsWith("/rest/v1/rpc/")) {
        const fn = p.slice("/rest/v1/rpc/".length);
        // A stand-in copy of the bookings migration's book_slot (same overlap rule), for app tests with
        // STORE=1. The real function, with its lock, is tested on PostgreSQL in tests/unit/bookings-sql.test.ts.
        if (fn === "book_slot" && process.env.STORE === "1") {
          const a = body ? JSON.parse(body) : {};
          const page = (data.booking_pages || []).find((r) => r.id === a.p_page_id);
          if (!page || page.enabled === false) return json(res, 200, null);
          const gap = (page.buffer_minutes || 0) * 60000;
          const start = Date.parse(a.p_starts_at);
          const end = Date.parse(a.p_ends_at);
          // The most bookings at any one moment (as the migration and slots.ts peakBookings count)
          const points = [];
          for (const b of data.bookings || []) {
            if (b.page_id !== page.id || b.status !== "confirmed") continue;
            const s = Math.max(Date.parse(b.starts_at), start);
            const e = Math.min(Date.parse(b.ends_at), end) + gap;
            if (s < e) points.push([s, 1], [e, -1]);
          }
          points.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
          let running = 0;
          let taken = 0;
          for (const [, change] of points) taken = Math.max(taken, (running += change));
          if (taken >= (page.capacity || 1)) return json(res, 200, null);
          const d = a.p_details || {};
          const now = new Date().toISOString();
          const row = {
            id: crypto.randomUUID(), workspace_id: page.workspace_id, site_id: page.site_id, page_id: page.id, reference: d.reference,
            service_name: d.service_name, service_minutes: Number(d.service_minutes), starts_at: new Date(start).toISOString(), ends_at: new Date(end).toISOString(),
            customer_name: d.customer_name, customer_email: d.customer_email, customer_phone: d.customer_phone ?? null, note: d.note ?? null,
            status: "confirmed", cancelled_by: null, cancelled_at: null, cancel_token_hash: d.cancel_token_hash,
            calendar_provider: null, calendar_event_id: null, calendar_error: null, created_at: now, updated_at: now,
          };
          (data.bookings = data.bookings || []).push(row);
          return json(res, 200, row.id);
        }
        // A stand-in copy of the sharing migration's accept_integration_share (same checks, no locks or
        // triggers; the real function is tested on PostgreSQL in tests/unit/integration-shares-sql.test.ts)
        if (fn === "accept_integration_share" && process.env.STORE === "1") {
          const a = JSON.parse(body || "{}");
          const fail = (message) => json(res, 400, { code: "P0001", message, details: null, hint: null });
          const share = (data.integration_shares || []).find((r) => r.id === a.p_share);
          if (!share || share.status !== "pending") return fail("This share is no longer waiting for an answer.");
          const person = (data.profiles || []).find((r) => r.id === a.p_user);
          if (!person || String(person.email).toLowerCase() !== share.to_email) return fail("This share was sent to a different email address.");
          if (!(data.workspace_members || []).some((m) => m.workspace_id === a.p_workspace && m.user_id === a.p_user && m.role === "owner")) return fail("Only the owner of a workspace can accept a shared connection for it.");
          if (a.p_workspace === share.from_workspace_id) return fail("This connection is already in that workspace.");
          const src = (data.integrations || []).find((r) => r.id === share.integration_id);
          if (!src || src.shared_from) return fail("This connection was removed by the workspace that shared it.");
          const mine = (data.integrations || []).filter((r) => r.workspace_id === a.p_workspace && r.provider === src.provider);
          if (["vercel", "cloudflare", "hostinger", "heyreach", "heyreach_org"].includes(src.provider) && mine.length) return fail(`That workspace already has its own ${src.provider} connection. Remove it first, then accept again.`);
          const row = { ...src, id: crypto.randomUUID(), workspace_id: a.p_workspace, connected_by: a.p_user, is_default: !mine.length, shared_from: src.id, share_id: share.id, share_access: share.access, created_at: new Date().toISOString() };
          (data.integrations = data.integrations || []).push(row);
          Object.assign(share, { status: "accepted", to_workspace_id: a.p_workspace, decided_by: a.p_user, decided_at: new Date().toISOString() });
          return json(res, 200, row.id);
        }
        // A stand-in copy of the visitor counts migration's record_site_visit (same rules; the real one is
        // tested on PostgreSQL in tests/unit/site-visits-sql.test.ts)
        if (fn === "record_site_visit" && process.env.STORE === "1") {
          const a = JSON.parse(body || "{}");
          const seen = (data.site_visitors = data.site_visitors || []);
          const fresh = (key) => {
            if (seen.some((v) => v.site_id === a.p_site && v.day === a.p_day && v.visitor === a.p_visitor && v.key === key)) return 0;
            seen.push({ site_id: a.p_site, day: a.p_day, visitor: a.p_visitor, key });
            return 1;
          };
          const site = fresh("");
          const page = fresh(a.p_path);
          const days = (data.site_visit_days = data.site_visit_days || []);
          const add = (kind, key, visitors) => {
            let row = days.find((r) => r.site_id === a.p_site && r.day === a.p_day && r.kind === kind && r.key === key);
            if (!row) days.push((row = { site_id: a.p_site, workspace_id: a.p_workspace, day: a.p_day, kind, key, views: 0, visitors: 0 }));
            row.views += 1;
            row.visitors += visitors;
          };
          add("total", "", site);
          add("page", a.p_path, page);
          if (a.p_source) add("source", a.p_source, site);
          return json(res, 200, null);
        }
        if (fn in RPC) return json(res, 200, RPC[fn]);
        return json(res, 404, { code: "PGRST202", message: `Could not find the function public.${fn}` });
      }
      if (p.startsWith("/rest/v1/")) {
        const table = p.slice("/rest/v1/".length);
        const rows = data[table] || [];
        if (req.method === "GET" || req.method === "HEAD") {
          let out = applyFilters(rows, url.searchParams);
          const order = url.searchParams.get("order");
          if (order) {
            const [col, dir] = order.split(",")[0].split(".");
            // Numbers as numbers (like the real database): position 10 comes after 9
            const before = (x, y) => (typeof x === "number" && typeof y === "number" ? x < y : String(x) < String(y));
            out = [...out].sort((a, b) => (before(a[col], b[col]) ? -1 : 1) * (dir === "desc" ? -1 : 1));
          }
          const total = out.length;
          const offset = Number(url.searchParams.get("offset") || 0);
          const limit = url.searchParams.get("limit");
          out = out.slice(offset, limit ? offset + Number(limit) : undefined).map((r) => embed(table, r, url.searchParams.get("select")));
          const headers = { "Content-Range": `${offset}-${offset + Math.max(out.length - 1, 0)}/${total}` };
          if (req.method === "HEAD") return json(res, 200, undefined, headers);
          if ((req.headers.accept || "").includes("vnd.pgrst.object")) {
            return out[0] ? json(res, 200, out[0], headers) : json(res, 406, { code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned" });
          }
          return json(res, 200, out, headers);
        }
        if (req.method === "DELETE") {
          const gone = applyFilters(rows, url.searchParams);
          data[table] = rows.filter((r) => !gone.includes(r));
          return json(res, 200, (req.headers.prefer || "").includes("return=representation") ? gone : undefined);
        }
        // Writes: echoed back
        let sent = [];
        try {
          sent = body ? JSON.parse(body) : [];
        } catch {}
        const list = Array.isArray(sent) ? sent : [sent];
        if (req.method === "POST") console.log("WRITE", table, JSON.stringify(list).slice(0, 400));
        if (process.env.STORE === "1") {
          // Keep what's written, so a reload shows it
          data[table] = data[table] || [];
          const store = data[table];
          if (req.method === "PATCH") {
            const hit = applyFilters(store, url.searchParams);
            hit.forEach((r) => Object.assign(r, list[0] || {}));
            const out = (req.headers.prefer || "").includes("return=representation") ? hit : undefined;
            if ((req.headers.accept || "").includes("vnd.pgrst.object")) return json(res, 200, hit[0] ?? {});
            return json(res, 200, out);
          }
          const conflict = (url.searchParams.get("on_conflict") || "").split(",").filter(Boolean);
          // Like PostgREST: with resolution=ignore-duplicates an existing row is left alone and not returned
          const ignore = (req.headers.prefer || "").includes("resolution=ignore-duplicates");
          const saved = list.flatMap((r) => {
            const match = store.find((x) => (conflict.length ? conflict.every((c) => String(x[c]) === String(r[c])) : r.id && x.id === r.id));
            if (match) return ignore ? [] : [Object.assign(match, r)];
            const row = { id: r.id ?? crypto.randomUUID(), created_at: new Date().toISOString(), updated_at: new Date().toISOString(), position: store.length + 1, ...r };
            store.push(row);
            return [row];
          });
          if ((req.headers.accept || "").includes("vnd.pgrst.object")) return json(res, 200, saved[0] ?? {});
          return json(res, 201, (req.headers.prefer || "").includes("return=representation") ? saved : undefined);
        }
        const echoed = list.map((r) => ({ ...(rows[0] || {}), ...r }));
        if ((req.headers.accept || "").includes("vnd.pgrst.object")) return json(res, 200, echoed[0] ?? rows[0] ?? {});
        return json(res, req.method === "POST" ? 201 : 200, (req.headers.prefer || "").includes("return=representation") ? echoed : undefined);
      }
      // ---- A stand-in for the few Claude API calls the cost screens use ----
      if (p.startsWith("/v1/")) {
        console.log("CLAUDE", req.method, p, url.search, body.slice(0, 1500));
        const list = (items) => json(res, 200, { data: items, has_more: false, first_id: items[0]?.id ?? null, last_id: items.at(-1)?.id ?? null });
        let m;
        // Saved agents: versions go up on every update; metadata is a patch
        if ((m = p.match(/^\/v1\/agents\/([\w-]+)$/))) {
          global.agents = global.agents || {};
          const a = (global.agents[m[1]] = global.agents[m[1]] || { id: m[1], type: "agent", version: 1, model: { id: "claude-sonnet-5-5", effort: "medium" }, metadata: { baba_default_model: "claude-sonnet-5-5", baba_default_effort: "high" } });
          if (req.method === "POST") {
            const patch = body ? JSON.parse(body) : {};
            a.version += 1;
            if (patch.model) a.model = patch.model;
            if (patch.multiagent) a.multiagent = patch.multiagent;
            (global.agentCalls = global.agentCalls || []).push({ id: m[1], patch, version: a.version });
          }
          return json(res, 200, a);
        }
        if (p === "/v1/mock-agent-calls") return json(res, 200, global.agentCalls || []);
        if ((m = p.match(/^\/v1\/sessions\/([\w-]+)\/threads$/))) {
          const demoThreads = data.__demo?.threads?.[m[1]];
          if (demoThreads) {
            return list(demoThreads.map(([name, model, cents], i) => ({ id: `th_${i}`, type: "session_thread", parent_thread_id: i === 0 ? null : "th_0", created_at: ago(0.1), status: "idle", agent: { type: "agent", name, model: { id: model, effort: "medium" } }, usage: { list_cost: { amount: String(cents), currency: "USD" } } })));
          }
          const t = (id, parent, name, model, cents, at, status = "idle") => ({ id, type: "session_thread", parent_thread_id: parent, created_at: ago(at), status, agent: { type: "agent", name, model: { id: model, effort: "medium" } }, usage: { list_cost: { amount: String(cents), currency: "USD" } } });
          return list([
            t("th_baba", null, "Baba", "claude-opus-5-5", 1200, 5),
            t("th_w1", "th_baba", "Website Builder", "claude-sonnet-5-5", 1900, 4.5),
            t("th_w2", "th_baba", "Website Builder", "claude-sonnet-5-5", 1200, 3),
            t("th_qa", "th_baba", "QA Reviewer", "claude-sonnet-5-5", 900, 2),
            t("th_r", "th_baba", "Research Analyst", "claude-haiku-5-5", 4, 1, "running"),
          ]);
        }
        if ((m = p.match(/^\/v1\/sessions\/([\w-]+)\/events$/))) {
          const sent = (to, text) => ({ id: `ev_${to}`, type: "agent.thread_message_sent", to_session_thread_id: to, to_agent_name: "x", content: [{ type: "text", text }] });
          const demoTasks = data.__demo?.tasks?.[m[1]];
          if (demoTasks) return list(demoTasks.map((text, i) => sent(`th_${i + 1}`, text)));
          return list([
            sent("th_w1", "Build the West Midlands Educational Trust home page with a hero, donations and events\nDetails follow…"),
            sent("th_w2", "Fix the contact form and the mobile menu on the WMET site"),
            sent("th_qa", "Check every page of the WMET site on phone and laptop"),
          ]);
        }
        if (/\/events\/stream$/.test(p)) {
          res.writeHead(200, { "Content-Type": "text/event-stream" });
          res.write(": open\n\n");
          return setTimeout(() => res.end(), 4000);
        }
        if (req.method === "POST" && p === "/v1/sessions") return json(res, 200, { id: "sesn_fresh1", type: "session", status: "idle", metadata: {} });
        if (req.method === "POST" && /^\/v1\/sessions\/[\w-]+\/events$/.test(p)) {
          console.log("CLAUDE-SENT", body.slice(0, 3000));
          return json(res, 200, { data: [] });
        }
        if ((m = p.match(/^\/v1\/sessions\/([\w-]+)$/))) {
          return json(res, 200, { id: m[1], type: "session", status: "idle", metadata: {}, usage: { list_cost: { amount: "5200", currency: "USD" } } });
        }
        // Creating or updating a custom agent (AI Agents page)
        if (req.method === "POST" && /^\/v1\/agents(\/[\w-]+)?$/.test(p)) {
          let sent = {}; try { sent = JSON.parse(body || "{}"); } catch {}
          const id = p.split("/")[3] || `agent_demo_${Date.now().toString(36)}`;
          return json(res, 200, { id, type: "agent", version: 1, name: sent.name, description: sent.description, model: sent.model, created_at: new Date().toISOString(), updated_at: new Date().toISOString() });
        }
        // "Pick from versions" check: three versions Baba saved (two logos and a homepage)
        if (p === "/v1/files" && global.choiceFiles) return list(Object.entries(global.choiceFiles).map(([id, f]) => ({ id, type: "file", filename: f.name, created_at: ago(1), size_bytes: f.body.length, mime_type: f.mime, downloadable: true })));
        if ((m = p.match(/^\/v1\/files\/([\w-]+)\/content$/)) && global.choiceFiles?.[m[1]]) {
          res.writeHead(200, { "content-type": global.choiceFiles[m[1]].mime });
          return res.end(global.choiceFiles[m[1]].body);
        }
        if (p === "/v1/files" && data.__demo) return list([{ id: "file_demo_site", type: "file", filename: "cafe-website.zip", created_at: ago(30), size_bytes: 14304, mime_type: "application/zip", downloadable: true }]);
        if (p === "/v1/files") return list([{ id: "file_mock1", type: "file", filename: "wmet-site-source.zip", created_at: ago(2), size_bytes: 120000, mime_type: "application/zip", downloadable: true }]);
        if (p === "/v1/messages") {
          let asked = {}; try { asked = JSON.parse(body || "{}"); } catch {}
          if (String(asked.system || "").includes("learn from its users' feedback")) {
            global.lessonRequests = (global.lessonRequests || []).concat([asked.messages?.[0]?.content || ""]);
            return json(res, 200, {
              id: "msg_lesson", type: "message", role: "assistant", model: asked.model, stop_reason: "end_turn",
              content: [{ type: "text", text: "LESSON: Always include the order number from the supplier's email when replying to suppliers.\nSCOPE: workspace\nCATEGORY: policy" }],
              usage: { input_tokens: 600, output_tokens: 40 },
            });
          }
          return json(res, 200, {
            id: "msg_mock", type: "message", role: "assistant", model: "claude-haiku-5-5", stop_reason: "end_turn",
            content: [{ type: "text", text: "Goal: a new website for West Midlands Educational Trust.\nDone so far: home page and events page built; preview at https://preview.example/wmet.\nOpen items: fix the contact form on phones.\nNext step: Wait for ME's next message." }],
            usage: { input_tokens: 9400, output_tokens: 620 },
          });
        }
        return json(res, 404, { type: "error", error: { type: "not_found_error", message: "mock: " + p } });
      }
      json(res, 404, { error: "unknown" });
    });
  })
  .listen(PORT, () => console.log(`mock supabase on ${PORT}`));

module.exports = { session, USER };
