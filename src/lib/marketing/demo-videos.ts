import type { ExampleSlug } from "@/lib/examples/examples";

/**
 * The demo videos that ship with the site (public/videos). They were recorded from Baba's real
 * screens with sample data for a made-up café (Larkspur Café & Bakery); the chats in them are
 * scripted, so they show what Baba does without running Claude.
 *
 * The home page plays the main one until an admin sets their own video (Admin → Settings → Home
 * page); each example page plays its own clip; the video guide (/videos) has all of them. They have no sound: captions are on screen.
 * No "server-only" import: the unit tests read this file.
 */

export type DemoVideoFile = {
  src: string;
  /** The still shown before it plays. */
  poster: string;
  /** Length in seconds, for the label ("1 min 19 s"). */
  seconds: number;
  /** What it shows, for people who can't watch it (screen readers, slow connections). */
  description: string;
};

export const BUILT_IN_DEMO: DemoVideoFile = {
  src: "/videos/baba-demo.mp4",
  poster: "/videos/baba-demo.jpg",
  seconds: 79,
  description:
    "A café owner asks Baba for a website. Baba's specialists plan, design, build and check it, and the owner gets a preview link and the files. The owner asks to put it live; Baba asks for approval first, then shows the deploy step by step and what each specialist cost. Then the finished website, the Websites page with its domain and roll back, a weekly sales report, and workflows that run on a schedule.",
};

export const EXAMPLE_VIDEOS: Record<ExampleSlug, DemoVideoFile> = {
  "cafe-website": {
    src: "/videos/example-cafe-website.mp4",
    poster: "/videos/example-cafe-website.jpg",
    seconds: 35,
    description: "The café owner's request is typed into Baba. The UI/UX Designer, Website Builder and QA Reviewer work through it step by step, Baba replies with a preview link and the files, and then the finished home and menu pages are shown.",
  },
  "weekly-sales-report": {
    src: "/videos/example-weekly-sales-report.mp4",
    poster: "/videos/example-weekly-sales-report.jpg",
    seconds: 32,
    description: "The till export is attached and the request typed. The Data Analyst reads the data and works out the figures, the QA Reviewer re-checks the totals, and then the finished one-page report is shown.",
  },
  "supplier-replies": {
    src: "/videos/example-supplier-replies.mp4",
    poster: "/videos/example-supplier-replies.jpg",
    seconds: 24,
    description: "Baba finds the week's supplier emails in Gmail and drafts three replies. Before sending one, it asks for approval; once approved it sends that reply and saves the other two as drafts.",
  },
  "social-posts": {
    src: "/videos/example-social-posts.mp4",
    poster: "/videos/example-social-posts.jpg",
    seconds: 22,
    description: "Marketing & SEO plans the week and the Writer writes seven posts with photo ideas and hashtags. Baba replies with the posts and a spreadsheet ready to schedule.",
  },
};

/**
 * "Meet the team": one video per specialist, keyed by its id in src/config/team.ts. The Data
 * Analyst and Website Builder use their example clips (they already show that specialist at work).
 * The Operations Agent is "coming soon", so it has none yet.
 */
export const AGENT_VIDEOS: Record<string, DemoVideoFile> = {
  research_analyst: {
    src: "/videos/agent-research-analyst.mp4",
    poster: "/videos/agent-research-analyst.jpg",
    seconds: 26,
    description:
      "The café owner asks for the five nearest cafés and bakeries to be compared on prices, opening times and ratings. The Research Analyst searches the web and reads each café's pages, and Baba replies with a comparison table, what customers like and dislike, and a source for every figure.",
  },
  writer: {
    src: "/videos/agent-writer.mp4",
    poster: "/videos/agent-writer.jpg",
    seconds: 31,
    description:
      "The owner asks for a Christmas lunch catering proposal for an office of 40 people. Baba finds the café's price list in its knowledge base, the Writer drafts and lays out the proposal, and Baba replies with Word and PDF files. Then the finished proposal is shown.",
  },
  data_analyst: EXAMPLE_VIDEOS["weekly-sales-report"],
  website_builder: EXAMPLE_VIDEOS["cafe-website"],
  mobile_app_builder: {
    src: "/videos/agent-mobile-app-builder.mp4",
    poster: "/videos/agent-mobile-app-builder.jpg",
    seconds: 23,
    description:
      "The owner asks for a loyalty-card app for iPhone and Android. The UI/UX Designer plans the screens and the Mobile App Builder builds and tests them. Baba replies with a preview link and the source code, and then the app's three screens are shown: the stamp card, rewards and a map of the shops.",
  },
  designer: {
    src: "/videos/agent-ui-ux-designer.mp4",
    poster: "/videos/agent-ui-ux-designer.jpg",
    seconds: 25,
    description:
      "The owner asks for the look of a Christmas menu page that still feels like the café. The UI/UX Designer reads the brand and plans the page, and Baba replies with the colours, fonts and layout, with colour contrast checked. Then the design spec is shown.",
  },
  qa_reviewer: {
    src: "/videos/agent-qa-reviewer.mp4",
    poster: "/videos/agent-qa-reviewer.jpg",
    seconds: 20,
    description:
      "The owner asks for the website to be checked on phones and laptops before a QR code goes on the menus. The QA Reviewer opens every page, clicks every link and measures speed, and Baba replies with what was checked, what was found and what was fixed.",
  },
  marketing: {
    src: "/videos/agent-marketing-seo.mp4",
    poster: "/videos/agent-marketing-seo.jpg",
    seconds: 23,
    description:
      "The owner asks for an SEO check of the café's website and what people in Leeds search for. Marketing & SEO reads the site and the searches, and Baba replies with quick fixes first and the searches worth using.",
  },
  finance: {
    src: "/videos/agent-finance-analyst.mp4",
    poster: "/videos/agent-finance-analyst.jpg",
    seconds: 24,
    description:
      "The owner asks for November's profit and loss against October from Xero, and how cash will look in January. The Finance Analyst reads Xero (read-only) and works out every figure with code, and Baba replies with the profit and loss, a cash warning and the spreadsheets.",
  },
};

/** Where a specialist's video is on the video guide page, e.g. "agent-writer" for /videos#agent-writer. */
export const agentAnchor = (id: string) => `agent-${id.replace(/_/g, "-")}`;

export type GuideVideo = DemoVideoFile & {
  /** Used for the anchor on the video guide page (/videos#approvals). */
  slug: string;
  title: string;
  summary: string;
};

/** "How to use Baba": one short video per part of the app, in the order a new user meets them. */
export const FEATURE_VIDEOS: GuideVideo[] = [
  {
    slug: "asking-baba",
    title: "Asking Baba",
    summary: "Start a chat, attach files, pick a model and follow the work.",
    src: "/videos/feature-asking-baba.mp4",
    poster: "/videos/feature-asking-baba.jpg",
    seconds: 30,
    description:
      "A new chat with its suggestions, the model picker (quicker and cheaper, or more careful), the microphone button for talking instead of typing, and a poster photo being attached. Baba reads the poster and points out two mistakes. Then Task details (the plan, the cost so far and the files) and the search for earlier chats.",
  },
  {
    slug: "approvals",
    title: "Approvals",
    summary: "Baba asks before anything is sent, posted, paid or put live.",
    src: "/videos/feature-approvals.mp4",
    poster: "/videos/feature-approvals.jpg",
    seconds: 31,
    description:
      "The owner asks Baba to email a proposal to a customer. Baba prepares the email and waits with an approval card showing who it goes to and what it says; the owner approves and Baba sends it. Then the Approvals page with everything waiting from every chat, and Settings, where sensitive actions always need approval and an owner can trust one safe step, like redeploying the website.",
  },
  {
    slug: "workflows",
    title: "Workflows",
    summary: "Put routine work on a schedule, and it runs by itself.",
    src: "/videos/feature-workflows.mp4",
    poster: "/videos/feature-workflows.jpg",
    seconds: 23,
    description:
      "The Workflows page with a weekly sales report, daily email drafts and weekly posts: when each runs next, how the last run went and what it costs. A workflow is opened to show its steps, including a check step that only carries on if the figures add up, and the Run now button.",
  },
  {
    slug: "integrations",
    title: "Integrations",
    summary: "Connect Gmail, Google Drive, Slack, Xero and more.",
    src: "/videos/feature-integrations.mp4",
    poster: "/videos/feature-integrations.jpg",
    seconds: 24,
    description:
      "The Integrations page with a connected Google account and the note that Baba asks before sending or changing anything. A search for “invoices” finds the right tools, then the business apps (Slack and Xero connected, QuickBooks, Shopify, HubSpot and Microsoft 365), and the Connect with Baba button.",
  },
  {
    slug: "memory-and-knowledge",
    title: "Memory and knowledge",
    summary: "Baba remembers your business and searches your own documents.",
    src: "/videos/feature-memory-and-knowledge.mp4",
    poster: "/videos/feature-memory-and-knowledge.jpg",
    seconds: 23,
    description:
      "Business memory: a fact Baba suggested is confirmed and a new one is added. The knowledge base with an allergen policy, a staff handbook and a price list. Then the owner asks whether the mince pies contain nuts, and Baba answers from the allergen policy and says which document it used.",
  },
  {
    slug: "files-and-websites",
    title: "Files and websites",
    summary: "Every file and website Baba makes, kept in one place.",
    src: "/videos/feature-files-and-websites.mp4",
    poster: "/videos/feature-files-and-websites.jpg",
    seconds: 21,
    description:
      "The Projects page with every file Baba has made, filtered to spreadsheets, with Open chat and Download. Then the Websites page and one website's own page: its live address, domains, the latest deploy, the deploy history with Roll back, and its files.",
  },
  {
    slug: "activity-and-costs",
    title: "Activity and costs",
    summary: "See what Baba did, and what everything cost.",
    src: "/videos/feature-activity-and-costs.mp4",
    poster: "/videos/feature-activity-and-costs.jpg",
    seconds: 20,
    description:
      "The dashboard for the week. The Activity page with every task, the specialists who worked on it, how long it took and what it cost, with filters and Download spreadsheet. Then Usage & billing: spending against the limits, day by day, by person and the most expensive tasks.",
  },
  {
    slug: "team-and-settings",
    title: "Team and settings",
    summary: "Invite your team, set spending limits and choose your notifications.",
    src: "/videos/feature-team-and-settings.mp4",
    poster: "/videos/feature-team-and-settings.jpg",
    seconds: 27,
    description:
      "Settings: the business details, the Team tab with Invite member and what each role can do, the spending cap per chat and the monthly limit, notification choices (email, phone, morning briefing, quiet hours) and Security with two-step verification and passkeys.",
  },
  {
    slug: "your-own-agents",
    title: "Your own agents",
    summary: "Add specialists for your business, with their own instructions.",
    src: "/videos/feature-your-own-agents.mp4",
    poster: "/videos/feature-your-own-agents.jpg",
    seconds: 20,
    description:
      "The AI Agents page with Baba and each specialist. A new agent is made from the Proposal Writer template: its instructions are edited, the knowledge base is ticked as a tool it may read, and it's created. Baba then hands it work whenever a task fits.",
  },
];

/** "1 min 19 s", "35 s" */
export function videoLength(seconds: number) {
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return m ? `${m} min${s ? ` ${s} s` : ""}` : `${s} s`;
}
