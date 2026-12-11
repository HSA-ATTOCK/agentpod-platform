import "server-only";
import { maintenanceOn } from "@/lib/platform/maintenance";
import { notifyInApp } from "@/lib/platform/account";
import { getSupabaseAdmin, isAdminConfigured } from "@/lib/supabase/admin";
import type { Json } from "@/types/database";
import { listOAuthAccounts, oauthAccessToken } from "./oauth-apps";
import {
  NETWORK_NAMES,
  SocialError,
  createLinkedInApi,
  parsePost,
  publishPost,
  whenText,
  type Network,
  type SocialDeps,
  type SocialPost,
  type SocialTarget,
} from "./social-api";

/**
 * Baba's social media tools on the server (definitions in baba/social-tools.mjs; the calls
 * themselves in social-api.ts). Posting needs the person's approval in the chat first; a
 * scheduled post is saved in social_posts and the scheduler posts it at its time.
 */

type Input = Record<string, unknown>;
type Result = { text: string; isError: boolean };
export type SocialScope = { workspaceId: string; userId: string; role?: string; now?: Date; deps?: SocialDeps };
type Payload = { text: string; link?: string; linkTitle?: string; photoUrl?: string; company?: string };

/** A post approved for a time that has just passed goes out straight away; much later, it's refused. */
const LATE_MS = 15 * 60_000;
/** A post still "publishing" after this was interrupted (a restart): marked failed, never re-sent. */
const STUCK_MS = 15 * 60_000;
const PHOTO_BYTES = 8 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const clip = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

/** Photos for LinkedIn are downloaded from public addresses only (the same checks as reading a web page). */
async function downloadPhoto(url: string) {
  const { get } = await import("@/lib/site-import/import");
  const got = await get(url, PHOTO_BYTES, Date.now() + 20_000);
  if (got.status >= 400) throw new Error(`the address answered with error ${got.status}`);
  return { type: got.type, body: got.body };
}

function depsFor(scope: { deps?: SocialDeps }): SocialDeps {
  return { download: downloadPhoto, linkedInVersion: process.env.LINKEDIN_API_VERSION?.trim() || undefined, ...scope.deps };
}

const notConnected = (service: "meta" | "linkedin", name: string) =>
  new SocialError(`${name} isn't connected (or needs reconnecting). Call request_connection with service "${service}" so the user gets a Connect button, then stop and wait.`);

/** Which connected account a post goes out as, with a working key. Nothing is sent here. */
async function resolve(workspaceId: string, post: SocialPost): Promise<{ target: SocialTarget; account: string }> {
  if (post.network === "linkedin") {
    const auth = await oauthAccessToken(workspaceId, "linkedin", post.account);
    if (!auth) {
      const people = (await listOAuthAccounts(workspaceId, "linkedin")).map((a) => a.label);
      if (post.account && people.length) throw new SocialError(`"${post.account}" isn't a connected LinkedIn account. Connected: ${people.join(", ")}.`);
      throw notConnected("linkedin", "LinkedIn");
    }
    if (!auth.config.personUrn) throw new SocialError("This LinkedIn connection doesn't say who signed in. Reconnect LinkedIn in Integrations.");
    if (post.company && auth.config.companyPages !== "true") {
      throw new SocialError('Posting as a company page needs LinkedIn connected with company pages. Call request_connection with service "linkedin" and access ["pages"], then stop and wait.');
    }
    return { target: { network: "linkedin", token: auth.token, personUrn: auth.config.personUrn }, account: auth.label };
  }

  const pages = await listOAuthAccounts(workspaceId, "meta");
  if (!pages.length) throw notConnected("meta", "Facebook");
  const wanted = post.account?.replace(/^@/, "").toLowerCase();
  const byDefault = <T extends { isDefault: boolean }>(list: T[]) => list.find((p) => p.isDefault) ?? list[0];
  let page: (typeof pages)[number] | undefined;
  if (post.network === "facebook") {
    page = wanted ? pages.find((p) => p.label.toLowerCase() === wanted || p.config.pageId === wanted) : byDefault(pages);
    if (!page) throw new SocialError(`"${post.account}" isn't a connected Facebook Page. Connected: ${pages.map((p) => p.label).join(", ")}.`);
  } else {
    const linked = pages.filter((p) => p.config.igUserId);
    if (!linked.length) {
      throw new SocialError(
        "None of the connected Facebook Pages has an Instagram account linked. Link the Instagram professional (business or creator) account to the Facebook Page, then reconnect Facebook in Integrations.",
      );
    }
    page = wanted ? linked.find((p) => (p.config.igUsername ?? "").toLowerCase() === wanted || p.label.toLowerCase() === wanted) : byDefault(linked);
    if (!page) throw new SocialError(`"${post.account}" isn't a connected Instagram account. Connected: ${linked.map((p) => `@${p.config.igUsername}`).join(", ")}.`);
  }
  const auth = await oauthAccessToken(workspaceId, "meta", page.label);
  if (!auth) throw notConnected("meta", "Facebook");
  return post.network === "facebook"
    ? { target: { network: "facebook", pageId: page.config.pageId, token: auth.token }, account: page.label }
    : { target: { network: "instagram", igUserId: page.config.igUserId, token: auth.token }, account: `@${page.config.igUsername}` };
}

const payloadOf = (post: SocialPost): Payload => ({ text: post.text, link: post.link, linkTitle: post.linkTitle, photoUrl: post.photoUrl, company: post.company });

async function postNow(input: Input, scope: SocialScope) {
  const now = scope.now ?? new Date();
  const post = parsePost(input, now, { lateByMs: LATE_MS });
  // The account is checked now, also for a scheduled post, so a wrong name is caught in the chat
  const { target, account } = await resolve(scope.workspaceId, post);
  const name = NETWORK_NAMES[post.network];
  const db = getSupabaseAdmin();
  const row = {
    workspace_id: scope.workspaceId,
    network: post.network,
    account,
    payload: payloadOf(post) as unknown as Json,
    created_by: scope.userId,
  };
  if (post.publishAt) {
    const { data, error } = await db
      .from("social_posts")
      .insert({ ...row, publish_at: post.publishAt, status: "scheduled" })
      .select("id")
      .single();
    if (error || !data) throw new SocialError(`Couldn't save the scheduled post: ${error?.message ?? "unknown error"}`);
    return `Scheduled on ${name} (${account}) for ${whenText(String(input.publish_at).trim())}. It goes out then without asking again. Post id ${data.id}: cancel it with social_cancel_post if plans change.`;
  }
  const result = await publishPost(post, target, depsFor(scope));
  // Kept as a record; the post is already out, so a failure here isn't the person's problem
  const { error } = await db.from("social_posts").insert({ ...row, publish_at: now.toISOString(), published_at: now.toISOString(), status: "published", result: result.url });
  if (error) console.error("[social] couldn't record a post:", error.message);
  return `Posted on ${name} (${account}): ${result.url}`;
}

async function accountsText(scope: SocialScope) {
  const [pages, linkedIn] = await Promise.all([listOAuthAccounts(scope.workspaceId, "meta"), listOAuthAccounts(scope.workspaceId, "linkedin")]);
  const out: string[] = [];
  if (pages.length) {
    out.push('Facebook Pages (network "facebook", account = the Page name):');
    for (const p of pages) out.push(`- ${p.label}${p.isDefault ? " (default)" : ""}${p.status === "error" ? " (needs reconnecting)" : ""}`);
    const linked = pages.filter((p) => p.config.igUserId);
    out.push(
      linked.length
        ? `Instagram (network "instagram", account = the @name):\n${linked.map((p) => `- @${p.config.igUsername} (linked to ${p.label})`).join("\n")}`
        : "Instagram: no Instagram account is linked to these Pages.",
    );
  } else out.push('Facebook and Instagram: not connected (request_connection with service "meta").');
  if (linkedIn.length) {
    out.push('LinkedIn (network "linkedin", account = the name):');
    for (const a of linkedIn) {
      let companies = "";
      if (a.config.companyPages === "true") {
        const auth = await oauthAccessToken(scope.workspaceId, "linkedin", a.label);
        const orgs = auth ? await createLinkedInApi(auth.token, depsFor(scope)).organizations().catch(() => null) : null;
        companies = orgs ? `; company pages (use company): ${orgs.map((o) => o.name).join(", ") || "none"}` : "; company pages couldn't be listed";
      }
      out.push(`- ${a.label}${a.isDefault ? " (default)" : ""}${a.status === "error" ? " (needs reconnecting)" : ""}${companies}`);
    }
  } else out.push('LinkedIn: not connected (request_connection with service "linkedin").');
  return out.join("\n");
}

type Row = { id: string; network: Network; account: string; payload: Json; publish_at: string; status: string; result: string | null };

const rowLine = (r: Row) =>
  `- [${r.id}] ${r.publish_at.slice(0, 16).replace("T", " ")} UTC · ${NETWORK_NAMES[r.network] ?? r.network} · ${r.account}: "${clip((r.payload as Payload | null)?.text ?? "", 120)}"${
    r.status === "published" ? ` → ${r.result}` : r.status === "failed" ? ` → failed: ${clip(r.result ?? "", 200)}` : ""
  }`;

async function scheduledText(scope: SocialScope) {
  const db = getSupabaseAdmin();
  const columns = "id, network, account, payload, publish_at, status, result";
  const [waiting, recent] = await Promise.all([
    db.from("social_posts").select(columns).eq("workspace_id", scope.workspaceId).in("status", ["scheduled", "publishing"]).order("publish_at", { ascending: true }).limit(50),
    db.from("social_posts").select(columns).eq("workspace_id", scope.workspaceId).in("status", ["published", "failed"]).order("publish_at", { ascending: false }).limit(10),
  ]);
  const scheduled = (waiting.data ?? []) as Row[];
  const done = (recent.data ?? []) as Row[];
  return [
    scheduled.length ? `Scheduled (${scheduled.length}):\n${scheduled.map(rowLine).join("\n")}` : "Nothing scheduled.",
    done.length ? `Recently posted or failed:\n${done.map(rowLine).join("\n")}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

async function cancel(input: Input, scope: SocialScope) {
  const id = typeof input.post_id === "string" ? input.post_id.trim() : "";
  if (!UUID.test(id)) throw new SocialError("Give post_id as social_scheduled_posts shows it (in [square brackets]).");
  const db = getSupabaseAdmin();
  const { data } = await db
    .from("social_posts")
    .update({ status: "cancelled", updated_at: new Date().toISOString() })
    .eq("id", id)
    .eq("workspace_id", scope.workspaceId)
    .eq("status", "scheduled")
    .select("id");
  if (!data?.length) throw new SocialError("That post isn't waiting any more (it may have gone out already, or been cancelled). Check with social_scheduled_posts.");
  return "Cancelled: it won't be posted.";
}

/** Runs one social media tool as the person in the chat. */
export async function runSocialTool(name: string, input: Input, scope: SocialScope): Promise<Result> {
  if ((name === "social_post" || name === "social_cancel_post") && scope.role === "viewer") {
    return { text: "Viewers can't post or cancel posts. Ask an owner, admin or member.", isError: true };
  }
  try {
    if (name === "social_accounts") return { text: await accountsText(scope), isError: false };
    if (name === "social_post") return { text: await postNow(input, scope), isError: false };
    if (name === "social_scheduled_posts") return { text: await scheduledText(scope), isError: false };
    if (name === "social_cancel_post") return { text: await cancel(input, scope), isError: false };
    return { text: `Unknown tool "${name}".`, isError: true };
  } catch (error) {
    return { text: error instanceof Error ? error.message : String(error), isError: true };
  }
}

/** Posts scheduled posts whose time has come. Run by the scheduler every few minutes. */
export async function runDueSocialPosts(options: { now?: Date; deps?: SocialDeps } = {}) {
  if (!isAdminConfigured() || (await maintenanceOn())) return { posted: 0, failed: 0 };
  const db = getSupabaseAdmin();
  const now = options.now ?? new Date();
  const stamp = () => now.toISOString();
  // Interrupted while posting (a restart): it may or may not have gone out, so it's never sent again
  await db
    .from("social_posts")
    .update({ status: "failed", result: "Baba was interrupted while posting this. Check the page before posting it again.", updated_at: stamp() })
    .eq("status", "publishing")
    .lt("updated_at", new Date(now.getTime() - STUCK_MS).toISOString());

  const { data: due } = await db
    .from("social_posts")
    .select("id, workspace_id, network, account, payload, created_by")
    .eq("status", "scheduled")
    .lte("publish_at", stamp())
    .order("publish_at", { ascending: true })
    .limit(20);
  let posted = 0;
  let failed = 0;
  for (const row of due ?? []) {
    // Claimed first, so two servers never post it twice
    const { data: claimed } = await db.from("social_posts").update({ status: "publishing", updated_at: stamp() }).eq("id", row.id).eq("status", "scheduled").select("id");
    if (!claimed?.length) continue;
    const network = row.network as Network;
    try {
      const p = row.payload as unknown as Payload;
      const post: SocialPost = { network, account: row.account, company: p.company, text: p.text, link: p.link, linkTitle: p.linkTitle, photoUrl: p.photoUrl, publishAt: null };
      const { target } = await resolve(row.workspace_id, post);
      const result = await publishPost(post, target, depsFor(options));
      await db.from("social_posts").update({ status: "published", result: result.url, published_at: stamp(), updated_at: stamp() }).eq("id", row.id);
      posted++;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await db.from("social_posts").update({ status: "failed", result: message.slice(0, 1000), updated_at: stamp() }).eq("id", row.id);
      failed++;
      if (row.created_by) {
        await notifyInApp([
          {
            userId: row.created_by,
            workspaceId: row.workspace_id,
            kind: "danger",
            title: `A scheduled ${NETWORK_NAMES[network] ?? "social media"} post didn't go out`,
            body: `${row.account}: ${message}`,
          },
        ]);
      }
    }
  }
  return { posted, failed };
}
