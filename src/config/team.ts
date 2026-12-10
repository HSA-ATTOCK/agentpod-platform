import {
  Bot,
  Calculator,
  ChartColumn,
  CircleCheck,
  Globe,
  Handshake,
  Headset,
  LayoutTemplate,
  PenLine,
  Scale,
  Search,
  Share2,
  Smartphone,
  Target,
  UserPlus,
  Workflow,
  type LucideIcon,
} from "lucide-react";

/**
 * Baba's agent team as shown in the app. The live definitions (prompts, tools,
 * models) are in baba/team.mjs and are synced to Claude with `npm run baba:setup`.
 * Keep the names here identical to the names there: task records store them.
 */

export type TeamMember = {
  id: string;
  name: string;
  job: string;
  status: "active" | "coming_soon";
  tools: string[];
  icon: LucideIcon;
};

export const mainAgent = {
  name: "Baba",
  description:
    "Understands each request, plans the work, hands larger parts to specialists, checks their results and asks for approval before sensitive actions.",
  tools: ["Web search", "Read web pages", "Run code", "Create files"],
  icon: Bot,
};

export const specialists: TeamMember[] = [
  {
    id: "research_analyst",
    name: "Research Analyst",
    job: "Researches markets, competitors and any topic on the web, with a source for every fact.",
    status: "active",
    tools: ["Web search", "Read web pages", "Run code"],
    icon: Search,
  },
  {
    id: "writer",
    name: "Writer",
    job: "Writes reports, proposals, emails and presentations as Word, PDF and PowerPoint files.",
    status: "active",
    tools: ["Run code", "Create files"],
    icon: PenLine,
  },
  {
    id: "data_analyst",
    name: "Data Analyst",
    job: "Analyses spreadsheets and data, builds tables and charts, and finds trends and problems.",
    status: "active",
    tools: ["Run code", "Create files"],
    icon: ChartColumn,
  },
  { id: "website_builder", name: "Website Builder", job: "Builds complete, responsive websites in Next.js, with a live preview link, the source code and version history.", status: "active", tools: ["Build files", "Run code", "Preview links"], icon: Globe },
  { id: "mobile_app_builder", name: "Mobile App Builder", job: "Builds iOS and Android apps (React Native / Expo) with a web preview link and the full source code.", status: "active", tools: ["Build files", "Run code", "Preview links"], icon: Smartphone },
  { id: "designer", name: "UI/UX Designer", job: "Plans the look, layout, colours and journeys of websites and apps.", status: "active", tools: ["Design specs"], icon: LayoutTemplate },
  { id: "qa_reviewer", name: "QA Reviewer", job: "Independently tests websites, checks numbers and reviews documents before you get them.", status: "active", tools: ["Run code", "Test sites"], icon: CircleCheck },
  { id: "marketing", name: "Marketing & SEO", job: "SEO audits, keyword ideas, campaign plans, content calendars and ad copy.", status: "active", tools: ["Web search", "Read web pages"], icon: Target },
  { id: "finance", name: "Finance Analyst", job: "Revenue, expenses, profit and cash-flow reports from your data, with traceable figures.", status: "active", tools: ["Run code", "Spreadsheets"], icon: Calculator },
  { id: "sales_outreach", name: "Sales & Outreach", job: "Lead lists, cold emails, follow-up sequences and LinkedIn messages, ready for you to approve and send.", status: "active", tools: ["Web search", "Create files"], icon: Handshake },
  { id: "customer_support", name: "Customer Support", job: "FAQ pages, help-centre articles, reply templates and a sorted support inbox with draft replies.", status: "active", tools: ["Create files"], icon: Headset },
  { id: "legal_drafter", name: "Legal & Policy Drafter", job: "Privacy policies, terms, contracts and NDAs as drafts for a lawyer to check, plus contract reviews.", status: "active", tools: ["Web search", "Create files"], icon: Scale },
  { id: "social_media", name: "Social Media Manager", job: "Ready-to-post captions, hashtags and graphics, and monthly content calendars for each platform.", status: "active", tools: ["Web search", "Create files"], icon: Share2 },
  { id: "hr_recruiting", name: "HR & Recruiting", job: "Job ads, interview kits, onboarding plans, staff handbooks and HR policies.", status: "active", tools: ["Web search", "Create files"], icon: UserPlus },
  { id: "operations", name: "Operations Agent", job: "Inbox, CRM, scheduling and admin work through your connected tools.", status: "coming_soon", tools: [], icon: Workflow },
];

/** Names used in filters: Baba plus the specialists that can work today. */
export const activeAgentNames = [mainAgent.name, ...specialists.filter((s) => s.status === "active").map((s) => s.name)];
