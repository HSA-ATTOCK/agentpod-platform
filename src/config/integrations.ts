/**
 * The tool cards on the Integrations page (besides the business apps and hosting, which have their
 * own cards). Google (Gmail, Drive, Sheets, Calendar) connects with a Google sign-in; Stripe, GitHub
 * and Notion connect with an API key; the rest are coming soon. Slack, HubSpot, Microsoft 365
 * (Outlook), QuickBooks, Xero and Shopify are NOT listed here: they have their own working cards.
 */

import type { IntegrationCategory } from "@/lib/integrations/search";

export type { IntegrationCategory };

export type Integration = {
  id: string;
  name: string;
  category: IntegrationCategory;
  description: string;
  /** Other words people might search for. */
  keywords: string[];
  comingSoon?: boolean;
  /** Which connection powers it (one Google sign-in covers Gmail, Drive, Sheets and Calendar). */
  provider?: "google";
  /** Connects with an API key saved for this address (the "Add key" form is filled in for you). */
  apiKey?: { host: string; header?: string; prefix?: string; keysUrl: string };
  canDo: string[];
  needsApproval: string[];
};

const chatPerms = {
  canDo: ["Read channels you choose", "Summarise conversations", "Draft messages"],
  needsApproval: ["Posting any message", "Changing channels or members"],
};

export const integrationCatalog: Integration[] = [
  { id: "gmail", name: "Gmail", category: "email", provider: "google", keywords: ["email", "mail", "inbox", "google", "gsuite", "workspace"], description: "Read and search email, summarise threads, prepare drafts, and send with your approval.", canDo: ["Read and search your emails", "Summarise threads", "Save reply drafts in Gmail"], needsApproval: ["Sending any email"] },
  { id: "gcal", name: "Google Calendar", category: "email", provider: "google", keywords: ["calendar", "meetings", "events", "schedule", "availability", "google"], description: "Check availability, propose meeting times and create events with your approval.", canDo: ["See your calendar", "Find free slots"], needsApproval: ["Creating events", "Inviting people"] },
  { id: "gdrive", name: "Google Drive", category: "files", provider: "google", keywords: ["files", "documents", "docs", "slides", "storage", "google"], description: "Search and read your files, and save reports Baba makes.", canDo: ["Search and read Docs, Sheets, Slides and text files", "Save new files Baba creates"], needsApproval: ["Editing or deleting existing files (Baba can't do this)"] },
  { id: "gsheets", name: "Google Sheets", category: "files", provider: "google", keywords: ["spreadsheet", "spreadsheets", "excel", "sheets", "data", "google"], description: "Read spreadsheets for analysis and reports.", canDo: ["Read your spreadsheets (via Drive)", "Analyse them and build reports"], needsApproval: ["Changing your sheets (Baba can't do this)"] },
  { id: "stripe", name: "Stripe", category: "finance", keywords: ["payments", "billing", "subscriptions", "revenue", "invoices", "mrr", "churn"], apiKey: { host: "api.stripe.com", keysUrl: "https://dashboard.stripe.com/apikeys" }, description: "Read payments and subscriptions for finance reports. Connects with a restricted (read-only) API key.", canDo: ["Read payments and invoices", "Calculate revenue and churn", "Build finance reports"], needsApproval: ["Refunds or charges", "Changing subscriptions"] },
  { id: "github", name: "GitHub", category: "developer", keywords: ["code", "repositories", "repo", "pull requests", "issues", "git", "releases"], apiKey: { host: "api.github.com", keysUrl: "https://github.com/settings/personal-access-tokens" }, description: "Read repositories, issues and pull requests and draft release notes. Connects with a personal access token.", canDo: ["Read code, issues and pull requests", "Summarise changes", "Draft release notes"], needsApproval: ["Pushing code", "Merging or closing pull requests"] },
  { id: "notion", name: "Notion", category: "productivity", keywords: ["notes", "wiki", "knowledge base", "docs", "pages", "databases"], apiKey: { host: "api.notion.com", keysUrl: "https://www.notion.so/profile/integrations" }, description: "Read your knowledge base and draft pages. Connects with an internal integration key.", canDo: ["Search and read pages you share with the integration", "Summarise and build briefs"], needsApproval: ["Creating or changing pages"] },
  { id: "teams", name: "Microsoft Teams", category: "communication", comingSoon: true, keywords: ["chat", "microsoft", "messages", "channels", "meetings"], description: "Summarise chats and draft team updates.", ...chatPerms },
  { id: "salesforce", name: "Salesforce", category: "crm", comingSoon: true, keywords: ["crm", "pipeline", "accounts", "leads", "opportunities", "sales"], description: "Review pipeline and enrich accounts.", canDo: ["Read accounts, leads and opportunities", "Summarise your pipeline"], needsApproval: ["Changing any record"] },
  { id: "webhooks", name: "Webhooks", category: "developer", comingSoon: true, keywords: ["webhook", "zapier", "make", "trigger", "automation", "api"], description: "Start Baba tasks from other apps and send results back.", canDo: ["Receive events from your apps", "Start a task from an event", "Send results to a URL you choose"], needsApproval: ["Calling a new URL for the first time"] },
];
