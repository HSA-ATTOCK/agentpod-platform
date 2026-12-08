"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field-error";
import { Input, selectClasses } from "@/components/ui/input";
import { routes } from "@/config/routes";
import { cn } from "@/lib/utils";
import { isValidEmail } from "@/lib/validation";

type Fields = { email: string; name: string; company: string; useCase: string; plan: string };
type Errors = Partial<Record<keyof Fields, string>>;

const EMPTY: Fields = { email: "", name: "", company: "", useCase: "", plan: "" };
const USE_CASE_MAX = 1000;

function validate(fields: Fields): Errors {
  const errors: Errors = {};
  if (!isValidEmail(fields.email.trim())) errors.email = "Please enter a valid email address.";
  if (fields.name.trim().length > 120) errors.name = "Please keep your name under 120 characters.";
  if (fields.company.trim().length > 120) errors.company = "Please keep the company name under 120 characters.";
  if (fields.useCase.length > USE_CASE_MAX) errors.useCase = `Please keep this under ${USE_CASE_MAX} characters.`;
  return errors;
}

/** Where the visitor came from (?ref= or ?utm_source=), kept short and plain. */
function sourceFromUrl(params: URLSearchParams) {
  const raw = params.get("ref") ?? params.get("utm_source") ?? "";
  return raw.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").slice(0, 60) || "home";
}

/**
 * The home page's waitlist form. Sends JSON to /api/waitlist; the entry shows up in Admin →
 * Registrations, where the team invites people. A plan picked on the pricing cards (?plan=) is
 * filled in for them.
 */
export function WaitlistForm({ plans }: { plans: { key: string; name: string }[] }) {
  const [fields, setFields] = useState<Fields>(EMPTY);
  const [errors, setErrors] = useState<Errors>({});
  const [status, setStatus] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [serverError, setServerError] = useState("");
  const source = useRef("home");
  const honeypot = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLFormElement>(null);

  // Read ?plan= and ?ref= after the page loads (the page itself is the same for everyone, so it stays cached).
  // The plan cards link here with a full page load, so this runs for each plan picked.
  useEffect(() => {
    const timer = setTimeout(() => {
      const params = new URLSearchParams(window.location.search);
      source.current = sourceFromUrl(params);
      const plan = params.get("plan")?.toLowerCase() ?? "";
      if (plan && plans.some((p) => p.key === plan)) setFields((prev) => ({ ...prev, plan }));
    }, 0);
    return () => clearTimeout(timer);
  }, [plans]);

  const update = (key: keyof Fields) => (value: string) => {
    setFields((prev) => ({ ...prev, [key]: value }));
    if (errors[key]) setErrors((prev) => ({ ...prev, [key]: undefined }));
  };

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const found = validate(fields);
    setErrors(found);
    if (Object.keys(found).length > 0) {
      formRef.current?.querySelector<HTMLElement>(`#waitlist-${Object.keys(found)[0]}`)?.focus();
      return;
    }
    setStatus("sending");
    setServerError("");
    try {
      const response = await fetch("/api/waitlist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: fields.email.trim(),
          name: fields.name,
          company: fields.company,
          useCase: fields.useCase,
          plan: fields.plan,
          source: source.current,
          website: honeypot.current?.value ?? "",
        }),
      });
      const data = (await response.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!response.ok || !data.ok) {
        setServerError(data.error ?? "Something went wrong. Please try again.");
        setStatus("error");
        return;
      }
      setStatus("sent");
    } catch {
      setServerError("We couldn't reach the server. Check your connection and try again.");
      setStatus("error");
    }
  }

  if (status === "sent") {
    return (
      <div className="space-y-4" role="status">
        <Alert variant="success" title="You're on the list">
          We&apos;ve sent a confirmation to {fields.email.trim()}. When there&apos;s room, we&apos;ll email you a link to create
          your account.
        </Alert>
        <p className="text-sm text-muted">
          While you wait, have a look at{" "}
          <Link href={routes.examples} className="font-medium text-accent hover:underline">
            what Baba has made for others
          </Link>
          .
        </p>
      </div>
    );
  }

  return (
    <form ref={formRef} onSubmit={onSubmit} noValidate className="space-y-5" aria-label="Join the waitlist">
      {status === "error" && serverError && (
        <Alert variant="error" title="Not sent">
          {serverError}
        </Alert>
      )}

      <Input
        id="waitlist-email"
        label="Work email"
        type="email"
        required
        autoComplete="email"
        maxLength={254}
        value={fields.email}
        onChange={(e) => update("email")(e.target.value)}
        error={errors.email}
      />

      <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
        <Input
          id="waitlist-name"
          label="Name (optional)"
          autoComplete="name"
          maxLength={120}
          value={fields.name}
          onChange={(e) => update("name")(e.target.value)}
          error={errors.name}
        />
        <Input
          id="waitlist-company"
          label="Company (optional)"
          autoComplete="organization"
          maxLength={120}
          value={fields.company}
          onChange={(e) => update("company")(e.target.value)}
          error={errors.company}
        />
      </div>

      <div>
        <label htmlFor="waitlist-useCase" className="mb-1.5 block text-xs font-semibold text-muted">
          What would you like Baba to do for you? (optional)
        </label>
        <textarea
          id="waitlist-useCase"
          rows={3}
          maxLength={USE_CASE_MAX}
          value={fields.useCase}
          onChange={(e) => update("useCase")(e.target.value)}
          aria-invalid={errors.useCase ? true : undefined}
          aria-describedby={errors.useCase ? "waitlist-useCase-error" : undefined}
          placeholder="For example: a website for my café, or a weekly sales report from our spreadsheets."
          className={cn(
            "w-full rounded-control border bg-surface-raised p-3 text-sm text-foreground placeholder:text-subtle focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent",
            errors.useCase ? "border-danger" : "border-border",
          )}
        />
        <FieldError id="waitlist-useCase-error" message={errors.useCase} />
      </div>

      {plans.length > 0 && (
        <div>
          <label htmlFor="waitlist-plan" className="mb-1.5 block text-xs font-semibold text-muted">
            Plan you&apos;re interested in (optional)
          </label>
          <select id="waitlist-plan" value={fields.plan} onChange={(e) => update("plan")(e.target.value)} className={selectClasses}>
            <option value="">Not sure yet</option>
            {plans.map((p) => (
              <option key={p.key} value={p.key}>
                {p.name}
              </option>
            ))}
          </select>
        </div>
      )}

      {/* Honeypot: hidden from people and screen readers, filled in only by bots */}
      <div aria-hidden="true" className="absolute -left-[9999px] h-px w-px overflow-hidden">
        <label htmlFor="waitlist-website">Website</label>
        <input ref={honeypot} id="waitlist-website" name="website" type="text" tabIndex={-1} autoComplete="off" />
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <Button type="submit" size="lg" loading={status === "sending"} loadingText="Joining…" className="w-full sm:w-auto">
          Join the waitlist
        </Button>
        <p className="text-xs text-subtle">
          We&apos;ll only email you about your place on the list. See our{" "}
          <Link href={routes.privacy} className="underline hover:text-foreground">
            privacy policy
          </Link>
          .
        </p>
      </div>
    </form>
  );
}
