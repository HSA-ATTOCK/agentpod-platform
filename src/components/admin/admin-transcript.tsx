import { MarkdownReply } from "@/components/ask/markdown-reply";
import { LocalTime } from "@/components/ui/local-time";
import { adminFileUrl, type TranscriptEntry } from "@/lib/platform/admin-transcript";
import { cn } from "@/lib/utils";

const WHO = { person: "Person", baba: "Baba", app: "App" } as const;

/** A whole chat, read-only, for the platform admin (no buttons: nothing here acts on the chat). */
export function AdminTranscript({ entries, conversationId }: { entries: TranscriptEntry[]; conversationId: string }) {
  if (!entries.length) return <p className="rounded-card border border-border bg-surface p-6 text-center text-sm text-subtle">This chat has no messages.</p>;
  return (
    <ol className="space-y-3">
      {entries.map((e) => (
        <li
          key={e.id}
          className={cn(
            "rounded-card border p-4",
            e.who === "person" ? "border-accent/30 bg-accent/5" : "border-border bg-surface",
            e.tone === "danger" && "border-danger/40 bg-danger/5",
            e.tone === "warning" && "border-warning/40 bg-warning/5",
          )}
        >
          <p className="mb-1.5 flex flex-wrap items-center gap-2 text-xs text-muted">
            <span className="font-semibold text-foreground">{WHO[e.who]}</span>
            <span>{e.label}</span>
            {e.at && <LocalTime iso={new Date(e.at).toISOString()} className="text-subtle" />}
          </p>
          {e.text && (e.who === "person" ? <p className="whitespace-pre-wrap text-sm text-foreground">{e.text}</p> : <MarkdownReply text={e.text} />)}
          {e.lines && e.lines.length > 0 && (
            <ul className="mt-1 space-y-0.5 text-xs text-muted">
              {e.lines.map((line, i) => (
                <li key={i} className="whitespace-pre-wrap break-words">
                  {line}
                </li>
              ))}
            </ul>
          )}
          {e.file && (
            <a href={adminFileUrl(e.file.id, conversationId)} className="mt-1 inline-block text-xs text-accent hover:underline">
              Download {e.file.name}
            </a>
          )}
        </li>
      ))}
    </ol>
  );
}
