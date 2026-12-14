import type { MetadataRoute } from "next";
import { routes } from "@/config/routes";
import { serverOrigin } from "@/lib/origin";

/** Let search engines index the public pages only. */
export default function robots(): MetadataRoute.Robots {
  // The configured public address (NEXT_PUBLIC_SITE_URL), never a header a visitor could send
  const site = serverOrigin();
  const app = [routes.ask, routes.dashboard, routes.agents, routes.workflows, routes.projects, routes.integrations, routes.activity,
    routes.settings, routes.profile, routes.memory, routes.sites, routes.usage, routes.approvals, routes.reviews, routes.pending, routes.admin,
    routes.twoFactor, routes.resetPassword];
  return {
    rules: {
      userAgent: "*",
      allow: ["/", "/terms", "/privacy", "/sign-in", "/sign-up"],
      // The example files are shown inside the example pages; the pages are what should be found
      disallow: ["/api/", "/auth/", "/example-files/", ...app],
    },
    sitemap: `${site}/sitemap.xml`,
  };
}
