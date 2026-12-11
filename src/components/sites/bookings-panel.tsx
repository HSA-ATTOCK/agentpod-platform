"use client";

import { CalendarCheck, ExternalLink, Pause, Play, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { LocalTime } from "@/components/ui/local-time";
import { useToast } from "@/components/ui/toast";
import { routes } from "@/config/routes";
import type { SiteBookingsView } from "@/lib/bookings/bookings";

const DAY = 86_400_000;

/**
 * Online booking on a website's page: the booking page link, what customers are offered, and the upcoming
 * bookings. Owners and admins can pause online booking and cancel a booking (the customer is emailed).
 * Setting it up or changing hours and services happens in a chat with Baba.
 */
export function BookingsPanel({ siteId, view, canManage, conversationId }: { siteId: string; view: SiteBookingsView | null; canManage: boolean; conversationId: string | null }) {
  const router = useRouter();
  const { toast, showToast } = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [now] = useState(() => Date.now());

  async function act(key: string, body: Record<string, unknown>, done: string) {
    setBusy(key);
    setError(null);
    try {
      const res = await fetch("/api/sites", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ siteId, ...body }) });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? "That didn't work.");
      showToast(done);
      setCancelling(null);
      setReason("");
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "That didn't work.");
    } finally {
      setBusy(null);
    }
  }

  const chat = conversationId ? (
    <Link href={`${routes.ask}?c=${conversationId}`} className="text-accent hover:underline">
      the chat
    </Link>
  ) : (
    "a chat"
  );

  if (!view) {
    return (
      <Card className="space-y-1 p-4 text-sm">
        <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
          <CalendarCheck aria-hidden="true" className="size-4 text-muted" /> Online booking
        </h2>
        <p className="text-muted">
          Customers can&apos;t book online on this website yet. To let them pick a free time and get a confirmed booking, ask Baba in {chat}: &quot;Set up online booking
          for this website&quot;. Baba asks for your services, opening hours and, if you like, your Google or Microsoft calendar.
        </p>
      </Card>
    );
  }

  const calendarTrouble = view.calendarWarnedAt && now - Date.parse(view.calendarWarnedAt) < DAY;
  return (
    <Card className="space-y-3 p-4 text-sm">
      {toast}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
          <CalendarCheck aria-hidden="true" className="size-4 text-muted" /> Online booking
          {view.enabled ? <Badge tone="success">On</Badge> : <Badge tone="warning">Paused</Badge>}
        </h2>
        {canManage &&
          (view.enabled ? (
            <Button size="sm" variant="secondary" loading={busy === "pause"} onClick={() => act("pause", { action: "booking_enabled", enabled: false }, "Online booking paused.")}>
              <Pause aria-hidden="true" className="size-3.5" /> Pause
            </Button>
          ) : (
            <Button size="sm" variant="secondary" loading={busy === "resume"} onClick={() => act("resume", { action: "booking_enabled", enabled: true }, "Online booking is on again.")}>
              <Play aria-hidden="true" className="size-3.5" /> Resume
            </Button>
          ))}
      </div>
      {error && <Alert variant="error">{error}</Alert>}
      <p className="break-all">
        Booking page:{" "}
        <a href={view.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-accent hover:underline">
          {view.url} <ExternalLink aria-hidden="true" className="size-3" />
        </a>
      </p>
      <p className="text-xs text-muted">
        {view.services.join(" · ")}. Times in {view.timeZone}. Calendar: {view.calendar ?? "none (only bookings made here block times)"}.
        {!view.enabled && " While paused, customers are asked to get in touch instead."} To change hours or services, ask Baba in {chat}.
      </p>
      {calendarTrouble && (
        <Alert variant="warning">
          On <LocalTime iso={view.calendarWarnedAt!} />, your calendar couldn&apos;t be read, so customers couldn&apos;t book online until it could. If it has been reconnected since, you can
          ignore this.
        </Alert>
      )}
      <div>
        <h3 className="mb-1 text-sm font-semibold text-foreground">Upcoming bookings ({view.upcoming.length})</h3>
        {view.upcoming.length === 0 ? (
          <p className="text-muted">No upcoming bookings.</p>
        ) : (
          <ul className="divide-y divide-border">
            {view.upcoming.map((b) => (
              <li key={b.id} className="space-y-1 py-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium text-foreground">
                      {b.when} · {b.service}
                    </p>
                    <p className="break-words text-muted">
                      {b.name} ·{" "}
                      <a href={`mailto:${b.email}`} className="text-accent hover:underline">
                        {b.email}
                      </a>
                      {b.phone && (
                        <>
                          {" "}
                          ·{" "}
                          <a href={`tel:${b.phone.replace(/[^\d+]/g, "")}`} className="text-accent hover:underline">
                            {b.phone}
                          </a>
                        </>
                      )}{" "}
                      · <span className="font-mono">#{b.reference}</span>
                    </p>
                  </div>
                  {canManage && cancelling !== b.id && (
                    <Button size="sm" variant="ghost" className="shrink-0" onClick={() => (setCancelling(b.id), setReason(""), setError(null))}>
                      <X aria-hidden="true" className="size-3.5" /> Cancel
                    </Button>
                  )}
                </div>
                {b.note && <p className="whitespace-pre-wrap break-words text-xs text-muted">Note: {b.note}</p>}
                {b.calendarError && <p className="text-xs text-warning">Not in your calendar: {b.calendarError}</p>}
                {cancelling === b.id && (
                  <div className="space-y-2 rounded-control border border-border p-3">
                    <p className="text-foreground">
                      Cancel {b.name}&apos;s booking? They&apos;ll get an email saying it&apos;s cancelled, with a link to book again.
                    </p>
                    <Input id={`reason-${b.id}`} label="Reason for the customer (optional)" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} placeholder="e.g. We're closed for staff training that day." />
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" variant="danger" loading={busy === b.id} onClick={() => act(b.id, { action: "booking_cancel", bookingId: b.id, reason }, "Booking cancelled. The customer has been emailed.")}>
                        Cancel booking
                      </Button>
                      <Button size="sm" variant="secondary" onClick={() => setCancelling(null)}>
                        Keep it
                      </Button>
                    </div>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}
