import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { babaNoticeEmail } from "@/lib/email/templates";
import { sendEmail as realSendEmail, type Email } from "@/lib/email/mailer";
import { serverOrigin } from "@/lib/origin";
import { audit, notifyInApp } from "@/lib/platform/account";
import { isMissingTable, warnMissingUpdateOnce } from "@/lib/platform/db-updates";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { likeExact } from "@/lib/utils";
import { accessLabel, connectionName, isShareable, mayUse, type ConnectionUse, type ShareAccess } from "./sharing-core";

/**
 * Sharing a connection with another workspace, by its owner's email (see sharing-core.ts and the
 * migration 20270117090000_integration_shares.sql).
 *
 * The other workspace gets a link (a row in `integrations` with `shared_from`) and never a key of its
 * own. Every place that reads a connection's key asks `credentialSource` first: for a link it returns
 * the original (so tokens are refreshed in one place, with the original workspace's app) and refuses
 * anything but reading when the share is read only. What counts as a change comes from the tool being
 * run (`withConnectionUse`); anything run without saying so counts as a change.
 */

const use = new AsyncLocalStorage<ConnectionUse>();

/** Runs `fn` as reading (a tool that changes nothing) or changing (a tool that needed approval). */
export function withConnectionUse<T>(how: ConnectionUse, fn: () => Promise<T>): Promise<T> {
  return use.run(how, fn);
}

/** How connections are being used right now: a change, unless something said it only reads. */
export const currentConnectionUse = (): ConnectionUse => use.getStore() ?? "write";

export class ReadOnlyShareError extends Error {}

const missingColumn = (error: unknown) => {
  const e = error as { code?: string; message?: string } | null;
  return !!e && (e.code === "42703" || /column .*shared_from.* does not exist|Could not find the 'shared_from' column/i.test(e.message ?? ""));
};

/**
 * Where a connection's key is kept: the connection itself, or for a connection another workspace shared
 * with this one, the original (with that workspace's id, for its sign-in app). Throws for a change
 * through a read-only share.
 */
export async function credentialSource(integrationId: string, workspaceId: string): Promise<{ id: string; workspaceId: string }> {
  const db = getSupabaseAdmin();
  const { data: row, error } = await db.from("integrations").select("shared_from, share_access, provider, label, account_email").eq("id", integrationId).maybeSingle();
  if (error) {
    // Before the database update: nothing can be shared yet
    if (missingColumn(error)) return { id: integrationId, workspaceId };
    throw new Error(`Couldn't read the connection: ${error.message}`);
  }
  if (!row?.shared_from) return { id: integrationId, workspaceId };
  if (!mayUse((row.share_access ?? "read") as ShareAccess, currentConnectionUse())) {
    throw new ReadOnlyShareError(
      `${connectionName(row)} was shared with this workspace as read only, so Baba can't make changes with it. Ask the workspace that shared it to allow changes, or connect your own.`,
    );
  }
  const { data: source } = await db.from("integrations").select("id, workspace_id").eq("id", row.shared_from).maybeSingle();
  if (!source) throw new Error(`${connectionName(row)} was removed by the workspace that shared it.`);
  return { id: source.id, workspaceId: source.workspace_id };
}

// ---------------------------------------------------------------------------
// Sharing, accepting, stopping (owners and admins share; the invited owner accepts)
// ---------------------------------------------------------------------------

export type ShareScope = { workspaceId: string; workspaceName: string; userId: string; userEmail: string; role: string };
export type ShareDeps = { sendEmail: (email: Email) => Promise<boolean> };
const defaults: ShareDeps = { sendEmail: realSendEmail };
const canManage = (role: string) => role === "owner" || role === "admin";
const MAX_OPEN = 50;

type ShareRow = {
  id: string;
  integration_id: string;
  from_workspace_id: string;
  to_email: string;
  access: ShareAccess;
  status: "pending" | "accepted" | "declined" | "stopped";
  to_workspace_id: string | null;
  shared_by: string | null;
  created_at: string;
};
const SHARE_COLUMNS = "id, integration_id, from_workspace_id, to_email, access, status, to_workspace_id, shared_by, created_at";

function unavailable(error: unknown): never {
  if (isMissingTable(error) || missingColumn(error)) {
    warnMissingUpdateOnce("Sharing connections with other workspaces", "integration_shares");
    throw new Error("Sharing connections needs a database update (20270117090000_integration_shares.sql). Ask the platform admin to run it.");
  }
  throw new Error(`Something went wrong: ${(error as { message?: string })?.message ?? "unknown error"}`);
}

async function workspaceNames(ids: string[]) {
  if (!ids.length) return new Map<string, string>();
  const { data } = await getSupabaseAdmin().from("workspaces").select("id, name").in("id", [...new Set(ids)]);
  return new Map((data ?? []).map((w) => [w.id, w.name]));
}

async function managers(workspaceId: string) {
  const { data } = await getSupabaseAdmin().from("workspace_members").select("user_id, role").eq("workspace_id", workspaceId).in("role", ["owner", "admin"]);
  return (data ?? []).map((m) => m.user_id);
}

/** Shares a connection of this workspace with another workspace's owner (by email). */
export async function createShare(scope: ShareScope, input: { integrationId: string; email: string; access: ShareAccess }, deps: ShareDeps = defaults) {
  if (!canManage(scope.role)) throw new Error("Only owners and admins can share connections.");
  const db = getSupabaseAdmin();
  const { data: row, error } = await db
    .from("integrations")
    .select("id, provider, label, account_email, shared_from")
    .eq("id", input.integrationId)
    .eq("workspace_id", scope.workspaceId)
    .maybeSingle();
  if (error) unavailable(error);
  if (!row) throw new Error("That connection wasn't found in this workspace.");
  if (!isShareable(row)) throw new Error(row.shared_from ? "A connection shared with you can't be shared on." : "This kind of connection can't be shared.");

  const { count } = await db.from("integration_shares").select("id", { count: "exact", head: true }).eq("from_workspace_id", scope.workspaceId).in("status", ["pending", "accepted"]);
  if ((count ?? 0) >= MAX_OPEN) throw new Error(`This workspace already has ${MAX_OPEN} open shares. Stop some before sharing more.`);

  const { data: open } = await db.from("integration_shares").select("id").eq("integration_id", row.id).eq("to_email", input.email).in("status", ["pending", "accepted"]).limit(1);
  if (open?.length) throw new Error(`${connectionName(row)} is already shared with ${input.email}.`);
  const { data: share, error: insertError } = await db
    .from("integration_shares")
    .insert({ integration_id: row.id, from_workspace_id: scope.workspaceId, to_email: input.email, access: input.access, status: "pending", shared_by: scope.userId })
    .select("id")
    .single();
  if (insertError?.code === "23505") throw new Error(`${connectionName(row)} is already shared with ${input.email}.`);
  if (insertError || !share) unavailable(insertError);

  const name = connectionName(row);
  await audit({
    actorId: scope.userId,
    actorEmail: scope.userEmail,
    workspaceId: scope.workspaceId,
    action: "integration.shared",
    targetType: "integration",
    targetId: row.id,
    details: { to: input.email, access: input.access, connection: name },
  });

  const url = `${serverOrigin()}/integrations#shared-connections`;
  const title = `${scope.workspaceName} shared ${name} with you`;
  const message =
    `${scope.workspaceName} wants to share their ${name} connection with a workspace you own on Baba (${accessLabel(input.access).toLowerCase()}). ` +
    `Their login stays with them and is never shown to you. Open Integrations → Shared connections to accept or decline.`;
  const { data: people } = await db.from("profiles").select("id").ilike("email", likeExact(input.email)).limit(1);
  const person = people?.[0];
  if (person) await notifyInApp([{ userId: person.id, title, body: message, link: "/integrations#shared-connections" }]);
  const emailSent = await deps.sendEmail(babaNoticeEmail({ to: input.email, title, message, url })).catch(() => false);
  return { id: share.id, emailSent };
}

export type SharingView = {
  /** This workspace's connections that can be shared (owners and admins only). */
  shareable: { id: string; name: string }[];
  /** Shares this workspace made. */
  outgoing: { id: string; name: string; email: string; workspace: string | null; access: ShareAccess; status: ShareRow["status"]; createdAt: string }[];
  /** Shares waiting for this person (sent to their email). */
  invites: { id: string; name: string; from: string; access: ShareAccess; createdAt: string }[];
  /** Workspaces this person owns (where an invite can be accepted). */
  ownedWorkspaces: { id: string; name: string }[];
  /** Connections other workspaces shared with this workspace. */
  incoming: { id: string; name: string; from: string; access: ShareAccess }[];
  available: boolean;
};

const EMPTY: SharingView = { shareable: [], outgoing: [], invites: [], ownedWorkspaces: [], incoming: [], available: false };

export async function sharingView(scope: ShareScope): Promise<SharingView> {
  const db = getSupabaseAdmin();
  const manager = canManage(scope.role);
  const [own, outgoing, invites, incoming, owned] = await Promise.all([
    manager ? db.from("integrations").select("id, provider, label, account_email, shared_from").eq("workspace_id", scope.workspaceId).order("created_at") : Promise.resolve({ data: [], error: null }),
    manager ? db.from("integration_shares").select(SHARE_COLUMNS).eq("from_workspace_id", scope.workspaceId).in("status", ["pending", "accepted"]).order("created_at", { ascending: false }) : Promise.resolve({ data: [], error: null }),
    db.from("integration_shares").select(SHARE_COLUMNS).eq("to_email", scope.userEmail.toLowerCase()).eq("status", "pending").order("created_at", { ascending: false }),
    db.from("integrations").select("id, provider, label, account_email, share_id, share_access").eq("workspace_id", scope.workspaceId).not("share_id", "is", null),
    db.from("workspace_members").select("workspace_id").eq("user_id", scope.userId).eq("role", "owner"),
  ]);
  const failed = [own, outgoing, invites, incoming].find((r) => r.error)?.error;
  if (failed) {
    if (isMissingTable(failed) || missingColumn(failed)) {
      warnMissingUpdateOnce("Sharing connections with other workspaces", "integration_shares");
      return EMPTY;
    }
    throw new Error(`Couldn't read shared connections: ${failed.message}`);
  }
  const outRows = (outgoing.data ?? []) as ShareRow[];
  const inviteRows = (invites.data ?? []) as ShareRow[];
  const incomingRows = (incoming.data ?? []) as { id: string; provider: string; label: string; account_email: string | null; share_id: string; share_access: ShareAccess }[];
  const ownRows = (own.data ?? []) as { id: string; provider: string; label: string; account_email: string | null; shared_from: string | null }[];

  // Names of the connections and workspaces involved (shares point at connections in other workspaces)
  const incomingShares = incomingRows.length
    ? (((await db.from("integration_shares").select(SHARE_COLUMNS).in("id", incomingRows.map((r) => r.share_id))).data ?? []) as ShareRow[])
    : [];
  const connectionIds = [...outRows, ...inviteRows].map((s) => s.integration_id);
  const { data: connections } = connectionIds.length
    ? await db.from("integrations").select("id, provider, label, account_email").in("id", [...new Set(connectionIds)])
    : { data: [] as { id: string; provider: string; label: string; account_email: string | null }[] };
  const nameOf = new Map((connections ?? []).map((c) => [c.id, connectionName(c)]));
  const ownedIds = (owned.data ?? []).map((m) => m.workspace_id);
  const names = await workspaceNames([...outRows.map((s) => s.to_workspace_id ?? ""), ...inviteRows.map((s) => s.from_workspace_id), ...incomingShares.map((s) => s.from_workspace_id), ...ownedIds].filter(Boolean));
  const fromOf = new Map(incomingShares.map((s) => [s.id, names.get(s.from_workspace_id) ?? "Another workspace"]));

  return {
    available: true,
    shareable: ownRows.filter(isShareable).map((r) => ({ id: r.id, name: connectionName(r) })),
    outgoing: outRows.map((s) => ({
      id: s.id,
      name: nameOf.get(s.integration_id) ?? "A connection",
      email: s.to_email,
      workspace: s.to_workspace_id ? (names.get(s.to_workspace_id) ?? null) : null,
      access: s.access,
      status: s.status,
      createdAt: s.created_at,
    })),
    invites: inviteRows.map((s) => ({ id: s.id, name: nameOf.get(s.integration_id) ?? "A connection", from: names.get(s.from_workspace_id) ?? "Another workspace", access: s.access, createdAt: s.created_at })),
    ownedWorkspaces: ownedIds.map((id) => ({ id, name: names.get(id) ?? "Workspace" })),
    incoming: incomingRows.map((r) => ({ id: r.share_id, name: connectionName(r), from: fromOf.get(r.share_id) ?? "Another workspace", access: r.share_access })),
  };
}

async function loadShare(id: string) {
  const { data, error } = await getSupabaseAdmin().from("integration_shares").select(SHARE_COLUMNS).eq("id", id).maybeSingle();
  if (error) unavailable(error);
  if (!data) throw new Error("That share wasn't found.");
  return data as ShareRow;
}

async function shareName(share: ShareRow) {
  const { data } = await getSupabaseAdmin().from("integrations").select("provider, label, account_email").eq("id", share.integration_id).maybeSingle();
  return data ? connectionName(data) : "A connection";
}

/** The invited owner accepts a share into one of the workspaces they own. */
export async function acceptShare(scope: ShareScope, shareId: string, workspaceId: string) {
  const share = await loadShare(shareId);
  if (share.to_email !== scope.userEmail.toLowerCase()) throw new Error("This share was sent to a different email address.");
  const { data: linkId, error } = await getSupabaseAdmin().rpc("accept_integration_share", { p_share: shareId, p_workspace: workspaceId, p_user: scope.userId });
  if (error) {
    if (error.code === "P0001") throw new Error(error.message);
    unavailable(error);
  }
  const name = await shareName(share);
  const names = await workspaceNames([workspaceId, share.from_workspace_id]);
  const to = names.get(workspaceId) ?? "their workspace";
  await audit({ actorId: scope.userId, actorEmail: scope.userEmail, workspaceId, action: "integration.share_accepted", targetType: "integration", targetId: String(linkId), details: { from: names.get(share.from_workspace_id) ?? null, connection: name, access: share.access } });
  await audit({ actorId: scope.userId, actorEmail: scope.userEmail, workspaceId: share.from_workspace_id, action: "integration.share_accepted", targetType: "integration", targetId: share.integration_id, details: { to, email: share.to_email, connection: name, access: share.access } });
  if (share.shared_by) {
    await notifyInApp([{ userId: share.shared_by, workspaceId: share.from_workspace_id, kind: "success", title: `${to} accepted ${name}`, body: `Baba in ${to} can now use it (${accessLabel(share.access).toLowerCase()}). Stop sharing any time on the Integrations page.`, link: "/integrations#shared-connections" }]);
  }
  return { integrationId: String(linkId) };
}

export async function declineShare(scope: ShareScope, shareId: string) {
  const share = await loadShare(shareId);
  if (share.to_email !== scope.userEmail.toLowerCase()) throw new Error("This share was sent to a different email address.");
  if (share.status !== "pending") throw new Error("This share is no longer waiting for an answer.");
  await getSupabaseAdmin().from("integration_shares").update({ status: "declined", decided_by: scope.userId, decided_at: new Date().toISOString() }).eq("id", shareId).eq("status", "pending");
  const name = await shareName(share);
  await audit({ actorId: scope.userId, actorEmail: scope.userEmail, workspaceId: share.from_workspace_id, action: "integration.share_declined", targetType: "integration", targetId: share.integration_id, details: { email: share.to_email, connection: name } });
  if (share.shared_by) await notifyInApp([{ userId: share.shared_by, workspaceId: share.from_workspace_id, title: `${share.to_email} declined ${name}`, link: "/integrations#shared-connections" }]);
}

/** Ends a share at once: by the workspace that shared it, or by owners and admins of the one it was shared with. */
export async function stopShare(scope: ShareScope, shareId: string) {
  const share = await loadShare(shareId);
  const sender = share.from_workspace_id === scope.workspaceId;
  const receiver = share.to_workspace_id === scope.workspaceId;
  if ((!sender && !receiver) || !canManage(scope.role)) throw new Error("Only owners and admins of either workspace can stop this share.");
  if (share.status !== "pending" && share.status !== "accepted") throw new Error("This share has already ended.");
  const db = getSupabaseAdmin();
  await db.from("integration_shares").update({ status: "stopped", decided_at: new Date().toISOString() }).eq("id", shareId);
  // The link goes at once, so the other workspace's Baba can't use it any more
  await db.from("integrations").delete().eq("share_id", shareId);
  const name = await shareName(share);
  const details = { connection: name, email: share.to_email, by: sender ? "sharer" : "receiver" };
  await audit({ actorId: scope.userId, actorEmail: scope.userEmail, workspaceId: share.from_workspace_id, action: "integration.share_stopped", targetType: "integration", targetId: share.integration_id, details });
  if (share.to_workspace_id) await audit({ actorId: scope.userId, actorEmail: scope.userEmail, workspaceId: share.to_workspace_id, action: "integration.share_stopped", targetType: "integration", targetId: share.integration_id, details });
  // Tell the other side
  const other = sender ? share.to_workspace_id : share.from_workspace_id;
  if (other && share.status === "accepted") {
    const people = await managers(other);
    await notifyInApp(people.map((userId) => ({ userId, workspaceId: other, kind: "warning" as const, title: `${name} is no longer shared`, body: sender ? `${scope.workspaceName} stopped sharing it, so Baba can't use it here any more.` : `${scope.workspaceName} removed it.`, link: "/integrations#shared-connections" })));
  }
}

/** The workspace that shared a connection changes what the other workspace may do with it. */
export async function setShareAccess(scope: ShareScope, shareId: string, access: ShareAccess) {
  const share = await loadShare(shareId);
  if (share.from_workspace_id !== scope.workspaceId || !canManage(scope.role)) throw new Error("Only owners and admins of the workspace that shared it can change this.");
  if (share.status !== "pending" && share.status !== "accepted") throw new Error("This share has already ended.");
  const db = getSupabaseAdmin();
  await db.from("integration_shares").update({ access }).eq("id", shareId);
  await db.from("integrations").update({ share_access: access }).eq("share_id", shareId);
  await audit({ actorId: scope.userId, actorEmail: scope.userEmail, workspaceId: scope.workspaceId, action: "integration.share_access_changed", targetType: "integration", targetId: share.integration_id, details: { email: share.to_email, access } });
}

/** For Baba's list of connections: the ones other workspaces shared with this one, and what they allow. */
export async function sharedConnectionsText(workspaceId: string) {
  const db = getSupabaseAdmin();
  const { data, error } = await db.from("integrations").select("provider, label, account_email, share_id, share_access").eq("workspace_id", workspaceId).not("share_id", "is", null);
  if (error || !data?.length) return "";
  const { data: shares } = await db.from("integration_shares").select("id, from_workspace_id").in("id", data.map((r) => r.share_id as string));
  const names = await workspaceNames((shares ?? []).map((s) => s.from_workspace_id));
  const from = new Map((shares ?? []).map((s) => [s.id, names.get(s.from_workspace_id) ?? "another workspace"]));
  return (
    "Shared with this workspace by other workspaces (listed above too; their login stays with them):\n" +
    data
      .map((r) =>
        `- ${connectionName(r)}, from ${from.get(r.share_id as string) ?? "another workspace"}: ${
          r.share_access === "write" ? "read and change" : "READ ONLY (reading works; anything that sends, posts or changes something is refused, so don't try: say it's read only)"
        }`,
      )
      .join("\n")
  );
}
