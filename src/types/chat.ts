import type { ChatModelChoice } from "@/lib/baba/chat-models";
import type { ChoiceOption } from "@/lib/chat/choices";

/**
 * Ask Baba chat types.
 * A conversation is a list of "items". Each item is one thing shown in the chat:
 * a user message, Baba's progress, an answer, a file, an approval request, etc.
 * When Claude is connected, its streamed events are turned into these items.
 */

export type ChatAttachment = {
  id: string;
  name: string;
  /** e.g. "1.2 MB" */
  sizeLabel?: string;
  /** While in the message box: uploading, ready to send, or failed. */
  status?: "uploading" | "ready" | "failed";
  error?: string;
  /** Set once uploaded (see /api/baba/uploads). */
  upload?: { fileId: string; token: string; mimeType: string };
};

export type TaskStepStatus = "done" | "running" | "pending" | "failed";

export type TaskStep = {
  id: string;
  label: string;
  /** Short line shown when "Show details" is expanded. */
  detail?: string;
  status: TaskStepStatus;
  /** Which agent is doing this step, e.g. "Research Analyst". */
  agent?: string;
};

export type ChatSource = {
  id: string;
  title: string;
  domain: string;
  url: string;
};

export type ChatFileKind = "spreadsheet" | "document" | "presentation" | "image" | "other";

export type ChatFile = {
  id: string;
  name: string;
  kind: ChatFileKind;
  sizeLabel: string;
  /** Set for real files Baba created; sample files have none. */
  downloadUrl?: string;
};

/** Formatted pieces of a written answer. */
export type AnswerBlock =
  | { type: "paragraph"; text: string }
  | { type: "heading"; text: string }
  | { type: "list"; items: { lead?: string; text: string }[] }
  | { type: "table"; columns: string[]; rows: string[][]; highlightRowIndex?: number };

/** A secure HeyReach form for a LinkedIn sender: log in (password or cookies), LinkedIn's code, or the sender's own proxy. */
export type HeyReachLinkedIn = { mode: "login" | "pin" | "own_proxy"; accountId?: number };

export type ApprovalStatus = "pending" | "approved" | "rejected";

export type ToolId = "web_search" | "code" | "gmail" | "slack" | "files";

export type ChatItem =
  | {
      id: string;
      type: "user";
      text: string;
      attachments: ChatAttachment[];
      /** When it was sent (ms since 1970). Missing on messages from before task times were added. */
      sentAt?: number;
      /**
       * The model picked for the chat (null: Baba's usual setting), on the message that started it or
       * switched it to another model. The last message that has one says what the chat runs on.
       */
      model?: ChatModelChoice | null;
      /** Sent by Baba support (a platform administrator who joined the workspace). Set only from the database. */
      bySupport?: boolean;
    }
  | { id: string; type: "progress"; title: string; steps: TaskStep[] }
  | { id: string; type: "sources"; sources: ChatSource[]; totalCount: number }
  | { id: string; type: "answer"; blocks: AnswerBlock[] }
  | { id: string; type: "file"; file: ChatFile }
  | {
      id: string;
      type: "approval";
      action: "send_email";
      to: string;
      subject: string;
      body: string;
      status: ApprovalStatus;
      /** Shown once the approval is approved or rejected. */
      resultText?: string;
    }
  | {
      id: string;
      type: "tool_approval";
      /** Claude's id for the paused tool call. */
      toolUseId: string;
      toolName: string;
      /** What the tool would be called with (shortened JSON). */
      summary: string;
      status: ApprovalStatus;
      /** Set when this kind of step can be trusted (owners and admins can approve it for a while). */
      trust?: ApprovalTrust;
      /** Set when another owner or admin (not the person who asked) has to approve it (two-person approval). */
      secondPerson?: { reason: string };
      /** Set once approved with a trust: until when (ISO 8601; null = until removed). */
      trustedUntil?: string | null;
      /** Set once approved and done, when it can be undone (lib/baba/undo.ts): the undo's id and what it does. */
      undo?: { id: string; label: string; done?: boolean };
      /** Not answered: a new message was sent instead, so Baba skipped this step (lib/baba/waiting-steps). */
      skipped?: boolean;
    }
  /** A Vercel deploy in progress (updated live), then its result. */
  | { id: string; type: "deploy_progress"; toolUseId: string; progress: DeployProgress }
  /** An exact website copy in progress (updated live), then its result. */
  | { id: string; type: "copy_progress"; toolUseId: string; progress: CopyProgress }
  | { id: string; type: "error"; text: string; action?: { label: string; href: string } }
  | { id: string; type: "text"; text: string }
  /** A reply from Baba written in Markdown. */
  | { id: string; type: "markdown"; text: string }
  /** A "Connect Google" button Baba put in the chat. */
  | {
      id: string;
      type: "connect_request";
      service: "google" | "slack" | "hubspot" | "microsoft" | "quickbooks" | "xero" | "shopify" | "meta" | "linkedin";
      reason: string;
      status: "pending" | "connected";
      account?: string;
      /** Extra permissions asked for: Google (Search Console and Analytics, Business Profile), LinkedIn (company pages). */
      access?: ("seo" | "business" | "pages")[];
    }
  /** Secure setup card for the workspace's own Google app, then its Connect button. */
  | {
      id: string;
      type: "google_app_request";
      redirectUri: string;
      reason: string;
      access?: ("seo" | "business")[];
      status: "pending" | "saved";
      connectStatus?: "pending" | "connected";
      account?: string;
    }
  /** A secure box for pasting an API key (the key is sent to the server only, never into the chat). */
  | {
      id: string;
      type: "key_request";
      serviceName: string;
      apiHost: string;
      headerName: string;
      headerPrefix: string;
      queryParam: string | null;
      instructions: string;
      status: "pending" | "saved";
    }
  /** Secure one-time setup card for a workspace's own Slack / HubSpot / Microsoft app, then its Connect button. */
  | {
      id: string;
      type: "oauth_app_request";
      service: "slack" | "hubspot" | "microsoft" | "quickbooks" | "xero" | "shopify" | "meta" | "linkedin";
      serviceName: string;
      redirectUri: string;
      consoleUrl: string;
      steps: string[];
      reason: string;
      /** LinkedIn: also ask for company pages once the app is saved. */
      access?: "pages"[];
      status: "pending" | "saved";
      connectStatus?: "pending" | "connected";
      account?: string;
    }
  /** A secure form for connecting a database (read-only; the password goes to the server only). */
  | { id: string; type: "db_request"; engine: "postgres" | "mysql"; reason: string; status: "pending" | "saved"; name?: string }
  /** A secure box for a Hostinger API token. */
  | { id: string; type: "hostinger_request"; reason: string; status: "pending" | "saved"; domains?: string[] }
  | { id: string; type: "github_request"; reason: string; status: "pending" | "saved"; login?: string }
  /** A secure box for the business's WhatsApp number (Meta's IDs, access token and app secret). */
  | { id: string; type: "whatsapp_request"; reason: string; status: "pending" | "saved"; number?: string }
  /** A secure box for a Cloudflare API token (and, optionally, the account ID). */
  | { id: string; type: "cloudflare_request"; reason: string; status: "pending" | "saved"; account?: string }
  /** A secure box for the n8n address and API key, or (credential) for an app login saved in the workspace's n8n. */
  | { id: string; type: "n8n_request"; reason: string; status: "pending" | "saved"; credential?: { type: string; name: string }; saved?: string }
  /** A secure box for a HeyReach API key. */
  | { id: string; type: "heyreach_request"; reason: string; status: "pending" | "saved"; accounts?: string[]; org?: boolean; linkedin?: HeyReachLinkedIn }
  /** A secure box for a Vercel token (mode "connect") or an app's settings on Vercel (mode "env"). */
  | {
      id: string;
      type: "vercel_request";
      mode: "connect" | "env";
      reason: string;
      project?: string;
      variables?: { key: string; description: string; secret: boolean; value?: string }[];
      status: "pending" | "saved";
      /** After saving: the Vercel account (connect) or the saved setting names (env). */
      account?: string;
      saved?: string[];
    }
  /** 2–4 versions side by side (logos, homepage designs, taglines); chosen = the index the user picked. */
  | { id: string; type: "choices"; question: string; options: ChoiceOption[]; chosen?: number }
  /** Shown when the conversation hits its spending cap; "Continue" resumes the same task. */
  | { id: string; type: "budget_paused"; status: "paused" | "resumed" }
  /**
   * "Continue in a fresh chat": at the top of the new chat ("in", with the summary Baba starts from)
   * and at the end of the old one ("out"), each linking to the other.
   */
  | {
      id: string;
      type: "handover";
      direction: "in" | "out";
      otherId: string;
      otherTitle: string;
      /** When it was made (ms since 1970). */
      at: number;
      /** "in" only: what the new chat starts from, and the names of the files it can use. */
      summary?: string;
      files?: string[];
      /** "in" only: false when Claude couldn't summarise, so the latest messages are carried instead. */
      summarised?: boolean;
    }
  /** The line under a finished task: how long it took and when it ended (times in ms since 1970). */
  | { id: string; type: "task_time"; startedAt: number; finishedAt: number; outcome: TaskOutcome };

/** What an approval card offers to trust, e.g. 'deploys of the Vercel project "wmet-site"'. */
export type ApprovalTrust = { label: string; durations: ("hour" | "day" | "always")[] };

export type TaskOutcome = "done" | "failed" | "stopped" | "paused";

export type Conversation = {
  id: string;
  title: string;
  /** ISO 8601 */
  updatedAt: string;
  /** True for the built-in example conversations. */
  isSample?: boolean;
  /** The Claude session behind this conversation (real conversations only). */
  sessionId?: string;
  /** Spend so far on this conversation, from Claude's usage reports (US cents). */
  cost?: { cents: number; capCents: number | null };
  /** True while the conversation is paused at its spending cap. */
  paused?: boolean;
  /**
   * From the server: Baba is still working on this chat's latest task, or waiting for your OK,
   * even if nobody has it open (so the chat list can show it straight away).
   */
  liveStatus?: "running" | "needs_approval";
  /** Who started it (only they, owners and admins can rename or delete it). */
  createdBy?: string;
  tools: ToolId[];
  items: ChatItem[];
  /** False until the conversation's saved messages have been fetched. */
  loaded?: boolean;
};

/** Where an exact website copy (website_replicate) has got to, as its card shows it. */
export type CopyProgress = {
  /** pages: opening and saving pages; files: downloading styles, fonts and pictures; packing: zipping. */
  phase: "pages" | "files" | "packing" | "done" | "failed";
  /** The website being copied (its host name). */
  site: string;
  pages: number;
  maxPages: number;
  files: number;
  filesTotal: number;
  /** Files that couldn't be copied (they keep their real address). */
  missing?: number;
  /** The page being copied now (its path). */
  current?: string;
  /** When the copy started and when this update was made (ms since 1970). */
  startedAt: number;
  updatedAt: number;
  /** Why it failed. */
  message?: string;
};

/** Where a Vercel deploy has got to, as the deploy card shows it. */
export type DeployProgress = {
  /** preparing: reading the files; uploading; queued/building at Vercel; finishing: assigning the address. */
  phase: "preparing" | "uploading" | "queued" | "building" | "finishing" | "ready" | "failed" | "canceled" | "timeout";
  project: string;
  production: boolean;
  /** When the deploy started and when this update was made (ms since 1970). */
  startedAt: number;
  updatedAt: number;
  files?: number;
  /** The site's address (live once ready). */
  url?: string;
  /** Vercel's page for this deployment (build details and logs). */
  inspectorUrl?: string;
  /** The latest lines of the build log. */
  lines: string[];
  /** Why it failed, in Vercel's words. */
  message?: string;
};
