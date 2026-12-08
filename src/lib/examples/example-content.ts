import posts from "../../../public/example-files/social-posts/posts.json";
import replies from "../../../public/example-files/supplier-replies/replies.json";
import salesSummary from "../../../public/example-files/weekly-sales-report/summary.json";
import type { ExampleSlug } from "./examples";

/**
 * What the public example pages show besides the files: the posts, the email replies and the
 * report's key numbers. Every number comes from the files themselves (summary.json is written by
 * the same script that makes the report), so the page and the files can't disagree.
 */

export type SocialPost = { day: string; platform: string; post: string; hashtags: string; imageIdea: string };
export type SupplierReply = { from: string; subject: string; received: string; reply: string };
export type SalesSummary = {
  totalWeek49: number;
  totalWeek48: number;
  changePct: number;
  itemsWeek49: number;
  bestDay: { date: string; total: number };
  topProduct: { name: string; total: number };
  biggestRiser: { name: string; changePct: number };
  biggestFaller: { name: string; changePct: number };
  shops: { name: string; total: number; changePct: number }[];
  takeaways: string[];
};

export const SOCIAL_POSTS = posts as SocialPost[];
export const SUPPLIER_REPLIES = replies as SupplierReply[];
export const SALES_SUMMARY = salesSummary as SalesSummary;

export const formatPounds = (n: number) => `£${Math.round(n).toLocaleString("en-GB")}`;
export const formatPct = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(n).toFixed(1)}%`;
const dayName = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", timeZone: "UTC" });

/** Numbers shown above an example's result. */
export function exampleFacts(slug: ExampleSlug): { label: string; value: string }[] {
  if (slug !== "weekly-sales-report") return [];
  const s = SALES_SUMMARY;
  return [
    { label: "Week 49 sales", value: formatPounds(s.totalWeek49) },
    { label: "Against week 48", value: formatPct(s.changePct) },
    { label: "Items sold", value: s.itemsWeek49.toLocaleString("en-GB") },
    { label: "Best day", value: `${dayName(s.bestDay.date)}, ${formatPounds(s.bestDay.total)}` },
  ];
}
