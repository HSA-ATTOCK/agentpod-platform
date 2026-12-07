import type { MetadataRoute } from "next";
import { siteConfig } from "@/config/site";

/** Makes Baba installable as an app (Android, iPhone, computers). */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: siteConfig.name,
    short_name: siteConfig.name,
    description: siteConfig.description,
    start_url: "/ask",
    scope: "/",
    display: "standalone",
    orientation: "any",
    background_color: "#0a0a0b",
    theme_color: "#0a0a0b",
    categories: ["business", "productivity"],
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/maskable-192.png", sizes: "192x192", type: "image/png", purpose: "maskable" },
      { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
    // Android: Baba appears in the Share menu of other apps (photos, PDFs, links). The service
    // worker (public/sw.js) keeps what was shared and opens Ask Baba with it. iPhone doesn't support this.
    share_target: {
      action: "/share-target",
      method: "POST",
      enctype: "multipart/form-data",
      params: {
        title: "title",
        text: "text",
        url: "url",
        files: [
          {
            name: "files",
            accept: [
              "image/png",
              "image/jpeg",
              "image/webp",
              "image/gif",
              "application/pdf",
              "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
              "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
              "text/plain",
              "text/csv",
              ".png",
              ".jpg",
              ".jpeg",
              ".webp",
              ".gif",
              ".pdf",
              ".docx",
              ".xlsx",
              ".txt",
              ".csv",
            ],
          },
        ],
      },
    },
    shortcuts: [
      { name: "New chat", short_name: "New chat", url: "/ask", icons: [{ src: "/icons/icon-192.png", sizes: "192x192" }] },
      { name: "Approvals", url: "/approvals", icons: [{ src: "/icons/icon-192.png", sizes: "192x192" }] },
      { name: "Activity", url: "/activity", icons: [{ src: "/icons/icon-192.png", sizes: "192x192" }] },
    ],
  };
}
