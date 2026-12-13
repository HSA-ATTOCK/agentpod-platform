/**
 * Automation ideas for n8n (pure: no server or UI code, so the Ask screen and the
 * Integrations page share it).
 *
 * - automationIdeas(connected): ideas that join up the tools this workspace has
 *   connected to Baba (Shopify, HubSpot, QuickBooks…), sending alerts to Slack,
 *   Gmail or Outlook when those are connected too.
 * - AUTOMATION_STARTERS: ready-made workflows that need nothing but n8n.
 *
 * Every prompt asks Baba to plan first, so clicking one never builds anything
 * without the person seeing the plan and approving the save.
 */
export type AutomationIdea = {
  title: string;
  prompt: string;
  /** Connected Baba tools the idea uses (never "n8n" itself). */
  tools: string[];
};

const PLAN = "Plan it first and ask me anything you need.";

/** Where alerts go: Slack if connected, else the connected mailbox, else plain email. */
function alertTarget(have: Set<string>): { phrase: string; tool: string | null } {
  if (have.has("slack")) return { phrase: "post it in my Slack channel", tool: "slack" };
  if (have.has("google")) return { phrase: "send it to my Gmail", tool: "google" };
  if (have.has("microsoft")) return { phrase: "send it to my Outlook", tool: "microsoft" };
  return { phrase: "email me", tool: null };
}

type Recipe = { needs: string[]; title: string; text: (alert: string) => string; alerts: boolean };

const RECIPES: Recipe[] = [
  {
    needs: ["shopify"],
    title: "New order alert",
    alerts: true,
    text: (a) => `Build an n8n workflow: when a new Shopify order comes in, ${a} with the order number, customer name and total.`,
  },
  {
    needs: ["shopify"],
    title: "Low stock warning",
    alerts: true,
    text: (a) => `Build an n8n workflow that checks my Shopify stock every morning and, if any product has fewer than 5 left, ${a} with the list.`,
  },
  {
    needs: ["hubspot"],
    title: "New lead follow-up",
    alerts: true,
    text: (a) => `Build an n8n workflow: when a new contact is added in HubSpot, ${a} with their name, company and where they came from, so I can follow up the same day.`,
  },
  {
    needs: ["quickbooks", "xero"],
    title: "Overdue invoice list",
    alerts: true,
    text: (a) => `Build an n8n workflow that runs every Monday morning, finds invoices that are overdue in my accounting tool, and ${a} with each customer, amount and days overdue. Don't contact customers.`,
  },
  {
    needs: ["heyreach"],
    title: "LinkedIn reply alerts",
    alerts: true,
    text: (a) => `Build an n8n workflow: when a lead replies to one of my HeyReach LinkedIn campaigns, ${a} with who replied and what they said.`,
  },
  {
    needs: ["google"],
    title: "Save email attachments",
    alerts: false,
    text: () => "Build an n8n workflow: when an email with a PDF attachment arrives in my Gmail, save the PDF to a Google Drive folder called \"Inbox files\".",
  },
  {
    needs: ["microsoft"],
    title: "Save Outlook attachments",
    alerts: false,
    text: () => "Build an n8n workflow: when an email with a PDF attachment arrives in my Outlook, save the PDF to a OneDrive folder called \"Inbox files\".",
  },
  {
    needs: ["database"],
    title: "Weekly numbers report",
    alerts: true,
    text: (a) => `Build an n8n workflow that every Friday afternoon counts this week's new records in my database (for example new customers or orders) and ${a} with a short summary.`,
  },
  {
    needs: ["whatsapp"],
    title: "WhatsApp message alerts",
    alerts: true,
    text: (a) => `Build an n8n workflow: when a new WhatsApp Business message arrives outside working hours (6pm to 9am), ${a} so nothing is missed in the morning. Don't reply to the customer automatically.`,
  },
];

/** Ideas for the tools this workspace has connected (n8n itself is not needed to list them). */
export function automationIdeas(connected: string[]): AutomationIdea[] {
  const have = new Set(connected);
  const alert = alertTarget(have);
  return RECIPES.filter((r) => r.needs.some((n) => have.has(n))).map((r) => {
    const own = r.needs.filter((n) => have.has(n)).slice(0, 1);
    const tools = r.alerts && alert.tool ? [...own, alert.tool] : own;
    return { title: r.title, prompt: `${r.text(alert.phrase)} ${PLAN}`, tools: [...new Set(tools)] };
  });
}

/** Ready-made workflows that only need n8n. */
export const AUTOMATION_STARTERS: AutomationIdea[] = [
  {
    title: "Website lead catcher",
    prompt: `Build an n8n workflow with a web address (webhook) that receives a lead from a form (name, email, message), tidies the name and email, and emails the lead to me. ${PLAN}`,
    tools: [],
  },
  {
    title: "Website down alert",
    prompt: `Build an n8n workflow that checks my website every 15 minutes and emails me only if it doesn't load. Ask me for the website address. ${PLAN}`,
    tools: [],
  },
  {
    title: "Morning news digest",
    prompt: `Build an n8n workflow that every weekday at 8am collects the latest headlines from news feeds (RSS) I choose and emails me a short list. ${PLAN}`,
    tools: [],
  },
  {
    title: "Weekly reminder",
    prompt: `Build an n8n workflow that emails me a reminder every Monday at 9am with my weekly checklist. Ask me what goes on the checklist. ${PLAN}`,
    tools: [],
  },
  {
    title: "Price change watch",
    prompt: `Build an n8n workflow that checks a product page once a day and emails me if the price changes. Ask me which page. ${PLAN}`,
    tools: [],
  },
  {
    title: "Form to spreadsheet",
    prompt: `Build an n8n workflow with a web address (webhook) that adds each form submission as a new row in a spreadsheet. Ask me which spreadsheet tool I use. ${PLAN}`,
    tools: [],
  },
];
