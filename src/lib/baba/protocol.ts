import type { ApprovalTrust, CopyProgress, DeployProgress, HeyReachLinkedIn } from "@/types/chat";
import type { ChoiceOption } from "@/lib/chat/choices";
import type { ChatModelChoice } from "./chat-models";

/**
 * The small, stable event format our server streams to the browser
 * (one JSON object per line). It hides the details of the Claude API
 * so the chat UI only deals with what it needs to show.
 */
export type BabaStreamEvent =
  | { type: "session"; sessionId: string }
  | {
      type: "step";
      id: string;
      label: string;
      detail?: string;
      agent?: string;
      status: "running" | "done" | "failed";
    }
  | { type: "message"; id: string; text: string }
  /** `fresh`: false when this approval was asked for earlier and is only being shown again (no new notification). */
  /** `trust`: an owner or admin may approve this and let Baba do the same again without asking (see lib/baba/trusted-actions). */
  /** `secondPerson`: the workspace needs another owner or admin (not the person who asked) to approve it. */
  | { type: "approval"; toolUseId: string; toolName: string; summary: string; fresh?: boolean; trust?: ApprovalTrust; secondPerson?: { reason: string } }
  /** A Vercel deploy's progress (`id`: the tool call), sent again with each change. */
  | { type: "deploy_progress"; id: string; progress: DeployProgress }
  /** An exact website copy's progress (`id`: the tool call), sent again as it goes. */
  | { type: "copy_progress"; id: string; progress: CopyProgress }
  /**
   * A website file Baba or a specialist just wrote (`content`) or edited (`edit`), for the live
   * preview beside the chat. Only web files (html, css, js, svg); never saved anywhere.
   */
  | { type: "site_file"; path: string; content?: string; edit?: { old: string; new: string; all: boolean }; agent?: string }
  /** What a specialist (a thread: `thread`) is doing right now, for the team board, e.g. "Writing index.html". */
  | { type: "team_activity"; thread: string; agent: string; label: string }
  | { type: "files"; files: { id: string; name: string; sizeBytes: number }[] }
  | { type: "usage"; costCents: number; capCents: number | null }
  /** Baba asks the user to connect a service: show a Connect button in the chat. */
  | { type: "connect_request"; id: string; service: "google" | "slack" | "hubspot" | "microsoft" | "quickbooks" | "xero" | "shopify" | "meta" | "linkedin"; reason: string; access?: ("seo" | "business" | "pages")[] }
  /** The workspace has no app for this service yet: secure setup card (Client ID + secret), then Connect. */
  | {
      type: "oauth_app_request";
      id: string;
      service: "slack" | "hubspot" | "microsoft" | "quickbooks" | "xero" | "shopify" | "meta" | "linkedin";
      serviceName: string;
      redirectUri: string;
      consoleUrl: string;
      steps: string[];
      reason: string;
      /** LinkedIn: also ask for company pages once the app is saved. */
      access?: "pages"[];
    }
  /** The workspace has no Google app yet: show the secure setup card (Client ID + secret). */
  | { type: "google_app_request"; id: string; redirectUri: string; reason: string; access?: ("seo" | "business")[] }
  /** Baba asks for an API key: show a secure box in the chat (the key never goes to Claude). */
  | {
      type: "key_request";
      id: string;
      serviceName: string;
      apiHost: string;
      headerName: string;
      headerPrefix: string;
      queryParam: string | null;
      instructions: string;
    }
  /** Baba asks for a database connection: show the secure form (the password never goes to Claude). */
  | { type: "db_request"; id: string; engine: "postgres" | "mysql"; reason: string }
  /** Baba asks for a Hostinger API token: a secure box (the token never goes to Claude). */
  | { type: "hostinger_request"; id: string; reason: string }
  | { type: "github_request"; id: string; reason: string }
  /** Baba asks for the business's WhatsApp number details: a secure box (the token and app secret never go to Claude). */
  | { type: "whatsapp_request"; id: string; reason: string }
  /** Baba asks for a Cloudflare API token: a secure box (the token never goes to Claude). */
  | { type: "cloudflare_request"; id: string; reason: string }
  /** Baba asks for the n8n address and API key, or (credential) an app login for n8n: a secure box (values never go to Claude). */
  | { type: "n8n_request"; id: string; reason: string; credential?: { type: string; name: string } }
  /** Baba asks for a HeyReach API key (org: the organisation key): a secure box (the key never goes to Claude). */
  | { type: "heyreach_request"; id: string; reason: string; org?: boolean; linkedin?: HeyReachLinkedIn }
  /** Baba asks for a Vercel token, or for an app's settings on Vercel: a secure box (values never go to Claude). */
  | {
      type: "vercel_request";
      id: string;
      mode: "connect" | "env";
      reason: string;
      project?: string;
      variables?: { key: string; description: string; secret: boolean; value?: string }[];
    }
  /** Baba shows 2–4 versions side by side for the user to pick one (show_choices). */
  | { type: "choices"; id: string; question: string; options: ChoiceOption[] }
  | { type: "error"; message: string }
  /** Keep-alive sent every few seconds; the UI ignores it. */
  | { type: "ping" }
  | {
      type: "done";
      reason: "end_turn" | "budget_reached" | "refusal" | "failed" | "terminated" | "needs_approval";
      /** When the task really ended (ms since 1970), from Claude's record: a catch-up hours later keeps the true time. */
      at?: number;
      /**
       * When the task started, by the server's clock (the message's time in Claude's record when catching up).
       * Start and end both come from servers, so a computer whose clock is off can't make the duration wrong.
       */
      startedAt?: number;
    };

/**
 * Body of POST /api/baba/chat. The browser creates the conversation row first
 * (so its messages can be saved); the server looks up its Claude session itself.
 */
/** A file uploaded through /api/baba/uploads, as sent along with a message. */
export type BabaAttachment = { fileId: string; token: string; name: string; mimeType: string };

export type BabaChatRequest = {
  conversationId: string;
  text: string;
  workflowId?: string;
  attachments?: BabaAttachment[];
  /** The model and effort picked for a new chat. Only used when the chat's first message starts its session. */
  model?: ChatModelChoice | null;
  /** The model was changed in a chat that has started: carry on in a new session on `model` (null: Baba's usual setting). */
  switchModel?: boolean;
  /** The model the chat runs on now, as the browser shows it (for chats started before models per agent were saved). */
  currentModel?: ChatModelChoice | null;
  /** Said out loud in talk mode: Baba is asked to answer in a few short spoken sentences. */
  voice?: boolean;
};
