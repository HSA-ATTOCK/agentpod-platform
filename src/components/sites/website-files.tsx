import { Download, FileArchive } from "lucide-react";
import Link from "next/link";
import { Card } from "@/components/ui/card";
import { LocalTime } from "@/components/ui/local-time";
import { routes } from "@/config/routes";
import type { AppContext } from "@/lib/data/context";
import { websiteFiles } from "@/lib/sites/websites";

function size(bytes: number | null) {
  if (bytes === null) return "";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** The zips Baba made for this website in its chats (the newest of each name), to download. */
export async function WebsiteFiles({ ctx, conversationIds }: { ctx: AppContext; conversationIds: string[] }) {
  const chats = await websiteFiles(ctx, conversationIds);
  const any = chats.some((c) => c.files.length);
  return (
    <Card className="space-y-3 p-4">
      <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
        <FileArchive aria-hidden="true" className="size-4 text-accent" /> Files
      </h2>
      {!chats.length && <p className="text-sm text-muted">No chat is linked to this website, so there are no files to show.</p>}
      {chats.length > 0 && !any && !chats.some((c) => c.problem) && (
        <p className="text-sm text-muted">No zips to download. Baba keeps the files it makes for 30 days; ask Baba in the chat to make a fresh one.</p>
      )}
      {chats.map((chat) => (
        <section key={chat.conversationId} aria-label={`Files from ${chat.title}`} className="space-y-1.5">
          <p className="text-xs text-subtle">
            From{" "}
            <Link href={`${routes.ask}?c=${chat.conversationId}`} className="text-accent hover:underline">
              {chat.title}
            </Link>
          </p>
          {chat.problem && <p className="text-xs text-warning">Couldn&apos;t list this chat&apos;s files just now. Try again in a minute.</p>}
          {chat.files.length > 0 && (
            <ul className="divide-y divide-border rounded-control border border-border">
              {chat.files.map((f) => (
                <li key={f.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                  <span className="min-w-0">
                    <span className="block break-all text-foreground">{f.name}</span>
                    <span className="text-xs text-subtle">
                      {size(f.bytes)}
                      {f.bytes !== null && " · "}
                      <LocalTime iso={f.createdAt} />
                      {f.expiresAt && (
                        <>
                          {" "}
                          · kept until <LocalTime iso={f.expiresAt} format="date" />
                        </>
                      )}
                    </span>
                  </span>
                  <a
                    href={`/api/baba/files/${encodeURIComponent(f.id)}?conversation=${encodeURIComponent(chat.conversationId)}`}
                    className="inline-flex shrink-0 items-center gap-1 rounded-control border border-border px-2.5 py-1.5 text-xs font-medium text-foreground hover:bg-surface-raised"
                    aria-label={`Download ${f.name}`}
                  >
                    <Download aria-hidden="true" className="size-3.5" /> Download
                  </a>
                </li>
              ))}
            </ul>
          )}
        </section>
      ))}
    </Card>
  );
}
