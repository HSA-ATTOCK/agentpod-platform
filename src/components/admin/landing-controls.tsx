"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { videoEmbed } from "@/lib/marketing/video";

type AdminReply = { ok?: boolean; error?: string; emailed?: boolean; url?: string | null };

async function adminPost(body: Record<string, unknown>): Promise<AdminReply> {
  const res = await fetch("/api/admin", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as AdminReply;
  if (!res.ok) throw new Error(data.error ?? "Couldn't save.");
  return data;
}

/**
 * Admin → Registrations → Waitlist: Invite (emails a sign-up link; the account is approved once
 * they confirm their email) or Decline (no email). If the email couldn't be sent, the link is
 * shown so it can be sent another way.
 */
export function WaitlistActions({ entryId, email, status }: { entryId: string; email: string; status: string }) {
  const router = useRouter();
  const { toast, showToast } = useToast();
  const [busy, setBusy] = useState<"invite" | "decline" | null>(null);
  const [declining, setDeclining] = useState(false);
  const [manualLink, setManualLink] = useState<string | null>(null);

  async function decide(decision: "invite" | "decline") {
    setBusy(decision);
    try {
      const result = await adminPost({ action: "waitlist.decide", entryId, decision });
      if (decision === "invite" && !result.emailed && result.url) {
        setManualLink(result.url);
        showToast(`Invited, but the email to ${email} couldn't be sent.`);
      } else {
        showToast(decision === "invite" ? `Invite sent to ${email}.` : "Declined (no email sent).");
      }
      setDeclining(false);
      router.refresh();
    } catch (e) {
      showToast(e instanceof Error ? e.message : "Couldn't save.");
    } finally {
      setBusy(null);
    }
  }

  if (status === "joined") return <span className="text-xs text-subtle">Has an account</span>;
  return (
    <div className="space-y-2">
      {toast}
      <div className="flex flex-wrap gap-1.5">
        <Button size="sm" variant={status === "waiting" ? "primary" : "secondary"} loading={busy === "invite"} onClick={() => void decide("invite")}>
          {status === "invited" ? "Send the invite again" : "Invite"}
        </Button>
        {status !== "declined" && (
          <Button size="sm" variant="secondary" onClick={() => setDeclining(true)}>
            Decline
          </Button>
        )}
      </div>
      {manualLink && (
        <Alert variant="warning" title="Email not sent">
          Send {email} this sign-up link yourself: <span className="break-all font-mono text-xs">{manualLink}</span>
        </Alert>
      )}
      <Sheet open={declining} onClose={() => setDeclining(false)} side="center" title="Decline this request">
        <div className="space-y-4 p-4">
          <p className="text-sm text-muted">
            {email} stays off the list and gets no email. You can still invite them later from this page.
          </p>
          <div className="flex justify-end gap-2 border-t border-border pt-4">
            <Button variant="secondary" onClick={() => setDeclining(false)}>
              Cancel
            </Button>
            <Button variant="danger" loading={busy === "decline"} onClick={() => void decide("decline")}>
              Decline
            </Button>
          </div>
        </div>
      </Sheet>
    </div>
  );
}

/** Admin → Settings → Home page: the demo video shown on the public home page. */
export function DemoVideoForm({ initial, available }: { initial: string; available: boolean }) {
  const router = useRouter();
  const { toast, showToast } = useToast();
  const [url, setUrl] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const trimmed = url.trim();
  const embed = trimmed ? videoEmbed(trimmed) : null;
  const invalid = Boolean(trimmed) && !embed;

  async function save(value: string) {
    setBusy(true);
    setError(null);
    try {
      await adminPost({ action: "landing.save", demoVideoUrl: value });
      showToast(value ? "Demo video saved. The home page shows it within a minute." : "Demo video removed from the home page.");
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="space-y-4 rounded-control border border-border p-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!invalid) void save(trimmed);
      }}
    >
      {toast}
      <div>
        <h2 className="text-sm font-medium text-foreground">Home page demo video</h2>
        <p className="mt-0.5 text-xs text-muted">
          A short video shown on the public home page, with a &quot;Watch the demo&quot; button at the top. Paste a YouTube, Vimeo or Loom link, or an https
          link to an .mp4 or .webm file. Leave it empty to show the built-in demo (recorded in Baba with sample data for a made-up café).
        </p>
      </div>
      {!available && (
        <Alert variant="warning">Run supabase/migrations/20261211090000_websites_and_waitlist.sql before setting a demo video.</Alert>
      )}
      {error && <Alert variant="error">{error}</Alert>}
      <Input
        id="landing-video"
        label="Video link"
        type="url"
        inputMode="url"
        maxLength={500}
        placeholder="https://www.youtube.com/watch?v=…"
        value={url}
        onChange={(e) => setUrl(e.target.value)}
        error={invalid ? "Use a YouTube, Vimeo or Loom link, or an https link to an .mp4 or .webm file." : undefined}
        hint={embed ? `Will be shown with ${embed.kind === "file" ? "the browser's own video player" : `the ${embed.provider === "youtube" ? "YouTube (privacy-enhanced)" : embed.provider === "vimeo" ? "Vimeo" : "Loom"} player`}.` : undefined}
        disabled={!available}
      />
      <div className="flex justify-end gap-2 border-t border-border pt-4">
        {initial && (
          <Button variant="secondary" disabled={busy || !available} onClick={() => { setUrl(""); void save(""); }}>
            Remove video
          </Button>
        )}
        <Button type="submit" loading={busy} disabled={invalid || !available || trimmed === initial}>
          Save video
        </Button>
      </div>
    </form>
  );
}
