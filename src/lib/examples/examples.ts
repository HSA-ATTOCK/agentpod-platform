import { routes } from "@/config/routes";

/**
 * Example projects anyone can open (the public /examples pages, and the new-chat screen in the
 * app). They show the kind of result Baba produces, for a made-up café with sample data. The
 * files live in public/example-files and are served with a strict, script-free policy (see
 * next.config.ts). Nothing here runs Baba or costs anything to open.
 *
 * This file is light enough for the app's new-chat screen; the examples' content (posts, replies,
 * the report's numbers) is in example-content.ts, read by the public pages only.
 */

export type ExampleFile = { name: string; href: string; description: string };

export type ExampleSlug = "cafe-website" | "weekly-sales-report" | "supplier-replies" | "social-posts";

export type Example = {
  slug: ExampleSlug;
  title: string;
  /** One line for the cards. */
  summary: string;
  icon: "globe" | "chart" | "mail" | "megaphone";
  /** What the café owner asked Baba. */
  request: string;
  /** Filled into a new chat by "Try this for your business": general, for the person's own business. */
  tryPrompt: string;
  specialists: string[];
  /** How Baba works on a request like this, in order. */
  steps: string[];
  /** Shown in a frame on the example's page (a page in public/example-files). */
  preview?: { src: string; title: string; height: "tall" | "medium" };
  files: ExampleFile[];
};

const FILES = "/example-files";

export const EXAMPLES: Example[] = [
  {
    slug: "cafe-website",
    title: "Café website",
    summary: "A three-page website for a local café: home, menu with prices and dietary tags, and a visit page with opening hours and a contact form.",
    icon: "globe",
    request:
      "Make a website for Larkspur Café & Bakery at 12 Mill Lane, Leeds. We bake sourdough every morning, serve specialty coffee and welcome dogs. I need a home page, our menu with prices (mark vegetarian, vegan and gluten-free), and a page with opening hours, how to find us and a way to message us. Warm and simple, deep green with a terracotta accent.",
    tryPrompt:
      "Make a website for my business. Ask me for the name, address, what we sell (with prices), opening hours and the look I'd like, then build a home page, a menu or services page and a contact page with a form.",
    specialists: ["UI/UX Designer", "Website Builder", "QA Reviewer"],
    steps: [
      "Baba plans the pages and asks the UI/UX Designer for a colour palette, fonts and layout that suit a neighbourhood café.",
      "The Website Builder writes the pages, the menu and the contact form, and checks they work on phones and laptops.",
      "The QA Reviewer opens every page, clicks every link, checks contrast and reading order, and sends back anything to fix.",
      "You get a preview link to share, the files as a zip, and a version history. One click puts it live, on your own domain if you like.",
    ],
    preview: { src: `${FILES}/cafe-website/index.html`, title: "Larkspur Café example website", height: "tall" },
    files: [
      { name: "cafe-website.zip", href: `${FILES}/cafe-website.zip`, description: "The whole website (HTML and CSS), ready to put on any web host." },
    ],
  },
  {
    slug: "weekly-sales-report",
    title: "Weekly sales report",
    summary: "Two weeks of till exports from two shops turned into a one-page report: totals, best days, top products, risers and fallers, and what to do next week.",
    icon: "chart",
    request:
      "Here are the till exports for both shops for the last two weeks. Make me a one-page report for week 49: total sales against last week, sales by day and by category, our best and worst movers, how each shop did, and a few plain-English points on what to do next week.",
    tryPrompt:
      "Make a weekly sales report from the spreadsheet I'm attaching: total sales against the week before, sales by day and by category, top products, biggest risers and fallers, and a few plain-English points on what to do next week.",
    specialists: ["Data Analyst", "QA Reviewer"],
    steps: [
      "The Data Analyst reads the spreadsheets, checks for gaps and duplicates, and works out every figure with code, so each number can be traced back to the rows it came from.",
      "It draws the charts and writes the takeaways in plain English, with one suggestion for next week.",
      "The QA Reviewer re-adds the totals independently and checks the report's numbers against the data before you see it.",
      "You get the report as a page you can print or share, plus the summary as a spreadsheet. Save it as a workflow and it arrives every Monday.",
    ],
    preview: { src: `${FILES}/weekly-sales-report/report.html`, title: "Larkspur weekly sales report example", height: "tall" },
    files: [
      { name: "report.html", href: `${FILES}/weekly-sales-report/report.html`, description: "The one-page report. Opens in any browser; print it or save it as a PDF." },
      { name: "weekly-sales-summary.csv", href: `${FILES}/weekly-sales-report/weekly-sales-summary.csv`, description: "Week 49 against week 48, by shop and category. Opens in Excel or Google Sheets." },
      { name: "sales-weeks-48-49.csv", href: `${FILES}/weekly-sales-report/sales-weeks-48-49.csv`, description: "The sample till data the report was made from." },
    ],
  },
  {
    slug: "supplier-replies",
    title: "Supplier email replies",
    summary: "Three supplier emails (a price rise, a delivery change and a coffee sample) with a polite, ready-to-send reply drafted for each.",
    icon: "mail",
    request:
      "Draft replies to this week's supplier emails. Push back politely on the dairy price rise and ask for a fixed price for three months, say yes to moving the flour delivery to Wednesday, and accept the coffee sample but ask for the wholesale price per kilo.",
    tryPrompt:
      "Read my unanswered supplier emails from this week and draft a polite, short reply to each. Show me the drafts first; don't send anything.",
    specialists: ["Baba", "Writer"],
    steps: [
      "With Gmail or Outlook connected, Baba finds the emails and reads each thread, including earlier messages.",
      "The Writer drafts each reply in your tone: short, polite and clear about what you want.",
      "Baba shows you the drafts. Nothing is sent until you approve it, and you can edit any draft first.",
    ],
    files: [{ name: "replies.json", href: `${FILES}/supplier-replies/replies.json`, description: "The three emails and their draft replies, as data." }],
  },
  {
    slug: "social-posts",
    title: "A week of social posts",
    summary: "Seven Instagram and Facebook posts for the week, each with hashtags and a photo idea, as a spreadsheet you can schedule from.",
    icon: "megaphone",
    request:
      "Write a week of posts for Instagram and Facebook, Monday to Sunday. Mention the new seasonal bake, show a bit of the sourdough process, and remind people we're at Kirkgate Market on Saturday. Keep them warm, short and not too many emojis.",
    tryPrompt:
      "Write a week of social media posts for my business (Monday to Sunday, Instagram and Facebook), each with hashtags and a photo idea, as a spreadsheet. Ask me what's happening this week first.",
    specialists: ["Marketing & SEO", "Writer"],
    steps: [
      "Marketing & SEO plans the week: what to post on which day and platform, and the hashtags people actually search for.",
      "The Writer writes each post in your voice and suggests a photo for it.",
      "You get the posts as a spreadsheet to schedule from. Ask for changes in the chat, or save it as a weekly workflow.",
    ],
    files: [
      { name: "social-posts-week.csv", href: `${FILES}/social-posts/social-posts-week.csv`, description: "The seven posts with hashtags and photo ideas. Opens in Excel or Google Sheets." },
    ],
  },
];

export const exampleBySlug = (slug: string) => EXAMPLES.find((e) => e.slug === slug) ?? null;

/** "Try this for your business": a new chat with the prompt filled in (signing in first if needed). Nothing is sent until they press send. */
export const tryHref = (example: Example) => `${routes.ask}?prompt=${encodeURIComponent(example.tryPrompt)}`;

export const EXAMPLES_DISCLAIMER =
  "These examples were prepared by the Baba team to show the kind of results Baba produces. Larkspur Café & Bakery is made up and the figures are sample data. What you get depends on your request and your own information.";

