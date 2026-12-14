import type { ChatItem } from "@/types/chat";

// Kept apart from chat-meta (which loads icons) so server code and tests can use it.
/** Plain-text version of a chat item, used by the Copy button. */
export function itemToPlainText(item: ChatItem): string {
  switch (item.type) {
    case "user":
    case "text":
    case "markdown":
    case "error":
      return item.text;
    case "progress":
      return [item.title, ...item.steps.map((s) => `- ${s.label}`)].join("\n");
    case "answer":
      return item.blocks
        .map((block) => {
          if (block.type === "paragraph" || block.type === "heading") return block.text;
          if (block.type === "list")
            return block.items.map((i) => `- ${i.lead ? `${i.lead} ` : ""}${i.text}`).join("\n");
          return [block.columns, ...block.rows].map((row) => row.join(" | ")).join("\n");
        })
        .join("\n\n");
    case "deploy_progress":
      return [`Vercel deploy of ${item.progress.project}: ${item.progress.phase}`, item.progress.url, item.progress.message].filter(Boolean).join("\n");
    case "copy_progress":
      return [`Website copy of ${item.progress.site}: ${item.progress.phase} (${item.progress.pages} pages, ${item.progress.files} files)`, item.progress.message].filter(Boolean).join("\n");
    case "choices":
      return [item.question, ...item.options.map((o, i) => `${i + 1}. ${o.title}${o.description ? `: ${o.description}` : ""}${o.text ? ` (${o.text})` : ""}${item.chosen === i ? " [picked]" : ""}`)].join("\n");
    case "handover":
      return item.direction === "in" ? [`Continued from "${item.otherTitle}"`, item.summary].filter(Boolean).join("\n\n") : `Continued in a fresh chat: "${item.otherTitle}"`;
    default:
      return "";
  }
}
