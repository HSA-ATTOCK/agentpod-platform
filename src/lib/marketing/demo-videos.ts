import type { ExampleSlug } from "@/lib/examples/examples";

/**
 * The demo videos that ship with the site (public/videos). They were recorded from Baba's real
 * screens with sample data for a made-up café (Larkspur Café & Bakery); the chats in them are
 * scripted, so they show what Baba does without running Claude.
 *
 * The home page plays the main one until an admin sets their own video (Admin → Settings → Home
 * page); each example page plays its own clip. They have no sound: captions are on screen.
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

/** "1 min 19 s", "35 s" */
export function videoLength(seconds: number) {
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return m ? `${m} min${s ? ` ${s} s` : ""}` : `${s} s`;
}
