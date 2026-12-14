import type { MetadataRoute } from "next";
import { routes } from "@/config/routes";
import { EXAMPLES } from "@/lib/examples/examples";
import { serverOrigin } from "@/lib/origin";

/** Public pages for search engines, on the address the site is served from. */
export default function sitemap(): MetadataRoute.Sitemap {
  // The configured public address (NEXT_PUBLIC_SITE_URL), never a header a visitor could send
  const site = serverOrigin();
  const pages = [
    routes.home,
    routes.features,
    routes.aiAgents,
    routes.connections,
    routes.useCases,
    routes.pricing,
    routes.examples,
    ...EXAMPLES.map((e) => `${routes.examples}/${e.slug}`),
    routes.videos,
    routes.about,
    routes.contact,
    routes.status,
    routes.terms,
    routes.privacy,
    routes.signUp,
    routes.signIn,
  ].map((path) => (path === routes.home ? "" : path));
  return pages.map((path) => ({
    url: `${site}${path}`,
    changeFrequency: path === "" ? "weekly" : "monthly",
    priority: path === "" ? 1 : 0.5,
  }));
}
