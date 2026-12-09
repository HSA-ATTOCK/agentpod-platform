import { latestByName } from "@/lib/chat/steps";
import {
  Code,
  FileSpreadsheet,
  FileText,
  Files,
  Globe,
  Image as ImageIcon,
  Mail,
  MessageSquare,
  Presentation,
  type LucideIcon,
} from "lucide-react";
import type { ChatFileKind, Conversation, ToolId } from "@/types/chat";

export const toolMeta: Record<ToolId, { label: string; icon: LucideIcon }> = {
  web_search: { label: "Web search", icon: Globe },
  code: { label: "Code", icon: Code },
  gmail: { label: "Gmail", icon: Mail },
  slack: { label: "Slack", icon: MessageSquare },
  files: { label: "Files", icon: Files },
};

export const fileKindMeta: Record<ChatFileKind, { label: string; icon: LucideIcon }> = {
  spreadsheet: { label: "Spreadsheet", icon: FileSpreadsheet },
  document: { label: "Document", icon: FileText },
  presentation: { label: "Presentation", icon: Presentation },
  image: { label: "Image", icon: ImageIcon },
  other: { label: "File", icon: Files },
};

export { itemToPlainText } from "@/lib/chat/plain-text";

/** Everything the Task details panel shows, worked out from the conversation. */
export function getTaskDetails(conversation: Conversation | null) {
  const items = conversation?.items ?? [];
  const latestProgress = [...items].reverse().find((i) => i.type === "progress");
  return {
    steps: latestProgress?.type === "progress" ? latestProgress.steps : [],
    // A file saved again under the same name is a newer version: list it once
    files: latestByName(items.flatMap((i) => (i.type === "file" ? [i.file] : []))),
    sources: items.flatMap((i) => (i.type === "sources" ? i.sources : [])),
    tools: conversation?.tools ?? [],
  };
}
