"use client";

import { CircleCheck, Lock, UserRoundPlus } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { fieldLabelClasses, Input, selectClasses } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import { heyreachLinkedIn, heyreachLinkedInStatus, heyreachProxyCountries } from "@/components/integrations/hosting-client";
import type { ChatItem, HeyReachLinkedIn } from "@/types/chat";

type HeyReachItem = Extract<ChatItem, { type: "heyreach_request" }>;
type Status = { status: string; failureReason: string | null; name: string | null };

/** Statuses that mean the login is done (HeyReach doesn't document the full list, so anything else keeps polling for a while). */
const CONNECTED = /^(connected|active|valid|ok|synced|syncing)$/i;
const FAILED = /fail|invalid|disconnect|error|blocked|restricted/i;

/**
 * Secure form for a LinkedIn sender in HeyReach: log in (email and password, or the li_at and JSESSIONID cookies),
 * type the code LinkedIn sends, or use the sender's own proxy. Everything typed here goes to Baba's server and on
 * to HeyReach only: never into the chat, never to the AI, never stored by Baba.
 */
export function HeyReachLinkedInCard({
  item,
  linkedin,
  canManage,
  onUpdate,
  onSend,
  busy,
}: {
  item: HeyReachItem;
  linkedin: HeyReachLinkedIn;
  canManage: boolean;
  onUpdate: (patch: Partial<ChatItem>) => void;
  onSend: (text: string) => void;
  busy: boolean;
}) {
  const [how, setHow] = useState<"password" | "cookies">("password");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [twoFactorKey, setTwoFactorKey] = useState("");
  const [liAt, setLiAt] = useState("");
  const [jsessionId, setJsessionId] = useState("");
  const [proxyKind, setProxyKind] = useState<"country" | "own">(linkedin.mode === "own_proxy" ? "own" : "country");
  const [country, setCountry] = useState("");
  const [countries, setCountries] = useState<{ code: string; name: string }[]>([]);
  const [proxy, setProxy] = useState({ host: "", port: "", username: "", password: "" });
  const [inboxMode, setInboxMode] = useState("AllTime");
  const [pin, setPin] = useState("");
  const [accountId, setAccountId] = useState<number | null>(linkedin.accountId ?? null);
  const [status, setStatus] = useState<Status | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const polls = useRef(0);
  const id = (k: string) => `hr-li-${item.id}-${k}`;
  const title = linkedin.mode === "own_proxy" ? `Use your own proxy for LinkedIn sender ${linkedin.accountId}` : linkedin.mode === "pin" ? "LinkedIn's code" : "Log a LinkedIn account into HeyReach";
  const done = item.status === "saved";

  // The proxy countries HeyReach offers (for a new login)
  useEffect(() => {
    if (linkedin.mode !== "login" || done || !canManage) return;
    heyreachProxyCountries()
      .then((list) => {
        setCountries(list);
        setCountry((c) => c || list.find((x) => x.code === "US")?.code || list[0]?.code || "");
      })
      .catch(() => setCountries([]));
  }, [linkedin.mode, done, canManage]);

  // After the login starts: HeyReach's status every 5 seconds for up to 3 minutes
  useEffect(() => {
    if (!accountId || done || linkedin.mode === "own_proxy") return;
    const timer = setInterval(async () => {
      if (++polls.current > 36) return clearInterval(timer);
      try {
        const s = await heyreachLinkedInStatus(accountId);
        setStatus(s);
        if (CONNECTED.test(s.status)) {
          clearInterval(timer);
          onUpdate({ status: "saved", accounts: [s.name ?? `LinkedIn sender ${accountId}`] } as Partial<ChatItem>);
        }
      } catch {
        // keep trying; the person can also press Continue
      }
    }, 5000);
    return () => clearInterval(timer);
  }, [accountId, done, linkedin.mode, onUpdate]);

  async function run(event: FormEvent, action: () => Promise<void>) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : "HeyReach didn't accept that.");
    } finally {
      setSaving(false);
    }
  }

  const ownProxy = () => ({ host: proxy.host.trim(), port: Number(proxy.port), username: proxy.username.trim(), password: proxy.password });

  const login = (event: FormEvent) =>
    run(event, async () => {
      const r = await heyreachLinkedIn({
        action: "login",
        how,
        ...(how === "password" ? { email: email.trim(), password, twoFactorKey: twoFactorKey.trim() || undefined } : { liAt: liAt.trim(), jsessionId: jsessionId.trim(), userAgent: navigator.userAgent }),
        ...(proxyKind === "own" ? { proxy: ownProxy() } : { country }),
        inboxMode,
      });
      // Nothing secret stays in the page once it's sent
      setPassword("");
      setTwoFactorKey("");
      setLiAt("");
      setJsessionId("");
      setProxy((p) => ({ ...p, password: "" }));
      setAccountId(r.accountId);
      setStatus({ status: "Connecting", failureReason: null, name: null });
    });

  const sendPin = (event: FormEvent) =>
    run(event, async () => {
      await heyreachLinkedIn({ action: "pin", accountId, pin: pin.trim() });
      setPin("");
      setStatus({ status: "Checking the code", failureReason: null, name: status?.name ?? null });
      polls.current = 0;
    });

  const saveProxy = (event: FormEvent) =>
    run(event, async () => {
      await heyreachLinkedIn({ action: "own_proxy", accountId, proxy: ownProxy() });
      setProxy({ host: "", port: "", username: "", password: "" });
      onUpdate({ status: "saved", accounts: [`LinkedIn sender ${accountId} uses your proxy`] } as Partial<ChatItem>);
    });

  const proxyFields = (
    <div className="grid gap-2 sm:grid-cols-2">
      <Input id={id("ph")} label="Proxy host" autoComplete="off" value={proxy.host} onChange={(e) => setProxy({ ...proxy, host: e.target.value })} />
      <Input id={id("pp")} label="Port" inputMode="numeric" autoComplete="off" value={proxy.port} onChange={(e) => setProxy({ ...proxy, port: e.target.value.replace(/\D/g, "").slice(0, 5) })} />
      <Input id={id("pu")} label="Proxy username" autoComplete="off" value={proxy.username} onChange={(e) => setProxy({ ...proxy, username: e.target.value })} />
      <PasswordInput id={id("pw")} label="Proxy password" autoComplete="off" value={proxy.password} onChange={(e) => setProxy({ ...proxy, password: e.target.value })} />
    </div>
  );

  const pinForm = accountId ? (
    <form noValidate onSubmit={sendPin} className="space-y-2 rounded-control border border-border p-3">
      <p className="text-xs text-muted">If LinkedIn sent a code (by email or in its app), type it here. It goes to HeyReach, not into the chat.</p>
      <div className="flex items-end gap-2">
        <div className="w-40">
          <Input id={id("pin")} label="Code from LinkedIn" inputMode="numeric" autoComplete="one-time-code" value={pin} onChange={(e) => setPin(e.target.value.trim().slice(0, 10))} />
        </div>
        <Button type="submit" size="sm" variant="secondary" loading={saving} loadingText="Sending…" disabled={!pin}>
          Send code
        </Button>
      </div>
    </form>
  ) : null;

  return (
    <section aria-label={title} className="rounded-card border border-border bg-surface-raised p-4">
      <div className="flex items-start gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-control border border-accent/20 bg-accent/10 text-accent">
          <UserRoundPlus aria-hidden="true" className="size-4" />
        </span>
        <div className="min-w-0 flex-1 space-y-3">
          <div>
            <h3 className="text-sm font-semibold text-foreground">{title}</h3>
            {item.reason ? <p className="text-xs text-muted">{item.reason}</p> : null}
          </div>
          {done ? (
            <div className="space-y-3">
              <p className="flex items-center gap-1.5 text-sm font-medium text-success">
                <CircleCheck aria-hidden="true" className="size-4" /> {item.accounts?.[0] ?? "Done"}
              </p>
              <Button size="sm" disabled={busy} onClick={() => onSend(linkedin.mode === "own_proxy" ? "I've set the sender's own proxy. Please continue." : "The LinkedIn account is connected in HeyReach. Please continue.")}>
                Continue
              </Button>
            </div>
          ) : !canManage ? (
            <p className="text-sm text-muted">Only workspace owners and admins can do this. Ask one of them to continue.</p>
          ) : linkedin.mode === "own_proxy" ? (
            <form noValidate onSubmit={saveProxy} className="space-y-3">
              {error && <Alert variant="error">{error}</Alert>}
              {proxyFields}
              <Button type="submit" size="sm" loading={saving} loadingText="Sending to HeyReach…">
                Use this proxy
              </Button>
            </form>
          ) : linkedin.mode === "pin" || accountId ? (
            <div className="space-y-3">
              {error && <Alert variant="error">{error}</Alert>}
              {status ? (
                <p className="text-sm text-foreground">
                  HeyReach: <span className="font-medium">{status.status}</span>
                  {status.name ? ` (${status.name})` : ""}
                  {status.failureReason ? <span className="block text-xs text-danger">{status.failureReason}</span> : null}
                </p>
              ) : null}
              {status && FAILED.test(status.status) ? <p className="text-xs text-muted">Check the details in HeyReach, or ask Baba to show this form again.</p> : null}
              {pinForm}
              <Button size="sm" variant="secondary" disabled={busy} onClick={() => onSend("I've finished logging the LinkedIn account into HeyReach. Please check its status and continue.")}>
                I&rsquo;m done, continue
              </Button>
            </div>
          ) : (
            <form noValidate onSubmit={login} className="space-y-3">
              <div role="radiogroup" aria-label="How to log in" className="flex flex-wrap gap-2 text-xs">
                {(["password", "cookies"] as const).map((h) => (
                  <label key={h} className={`flex cursor-pointer items-center gap-1.5 rounded-control border px-2.5 py-1.5 ${how === h ? "border-accent text-foreground" : "border-border text-muted"}`}>
                    <input type="radio" name={id("how")} value={h} checked={how === h} onChange={() => setHow(h)} />
                    {h === "password" ? "Email and password" : "Browser cookies"}
                  </label>
                ))}
              </div>
              {error && <Alert variant="error">{error}</Alert>}
              {how === "password" ? (
                <div className="space-y-2">
                  <Input id={id("email")} label="LinkedIn email" type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} />
                  <PasswordInput id={id("pass")} label="LinkedIn password" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} />
                  <PasswordInput
                    id={id("2fa")}
                    label="Authenticator secret key (optional)"
                    hint="Only if the account uses an authenticator app: the setup key, so HeyReach can pass LinkedIn's 2-step check."
                    autoComplete="off"
                    value={twoFactorKey}
                    onChange={(e) => setTwoFactorKey(e.target.value)}
                  />
                </div>
              ) : (
                <div className="space-y-2">
                  <p className="text-xs text-muted">
                    In a browser where you&rsquo;re logged into LinkedIn, open the developer tools → Application (Storage) → Cookies → linkedin.com, and copy the values of <code>li_at</code> and{" "}
                    <code>JSESSIONID</code>. Use the same browser afterwards (HeyReach is told which browser).
                  </p>
                  <PasswordInput id={id("liat")} label="li_at cookie" autoComplete="off" spellCheck={false} value={liAt} onChange={(e) => setLiAt(e.target.value)} />
                  <PasswordInput id={id("jsid")} label="JSESSIONID cookie" autoComplete="off" spellCheck={false} value={jsessionId} onChange={(e) => setJsessionId(e.target.value)} />
                </div>
              )}
              <div className="space-y-2">
                <div role="radiogroup" aria-label="Proxy" className="flex flex-wrap gap-2 text-xs">
                  {(["country", "own"] as const).map((k) => (
                    <label key={k} className={`flex cursor-pointer items-center gap-1.5 rounded-control border px-2.5 py-1.5 ${proxyKind === k ? "border-accent text-foreground" : "border-border text-muted"}`}>
                      <input type="radio" name={id("proxy")} value={k} checked={proxyKind === k} onChange={() => setProxyKind(k)} />
                      {k === "country" ? "HeyReach proxy" : "My own proxy"}
                    </label>
                  ))}
                </div>
                {proxyKind === "country" ? (
                  countries.length ? (
                    <div>
                      <label htmlFor={id("country")} className={fieldLabelClasses}>
                        Proxy country (where LinkedIn sees the account log in from)
                      </label>
                      <select id={id("country")} className={`${selectClasses} mt-1`} value={country} onChange={(e) => setCountry(e.target.value)}>
                        {countries.map((c) => (
                          <option key={c.code} value={c.code}>
                            {c.name} ({c.code})
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : (
                    <Input
                      id={id("country")}
                      label="Proxy country (two letters, e.g. US)"
                      value={country}
                      onChange={(e) => setCountry(e.target.value.replace(/[^a-z]/gi, "").slice(0, 2).toUpperCase())}
                    />
                  )
                ) : (
                  proxyFields
                )}
              </div>
              <div>
                <label htmlFor={id("inbox")} className={fieldLabelClasses}>
                  Inbox to sync
                </label>
                <select id={id("inbox")} className={`${selectClasses} mt-1`} value={inboxMode} onChange={(e) => setInboxMode(e.target.value)}>
                  <option value="AllTime">All conversations</option>
                  <option value="HeyReachOnly">Only conversations HeyReach starts</option>
                </select>
              </div>
              <Button type="submit" size="sm" loading={saving} loadingText="Sending to HeyReach…">
                Log in
              </Button>
              <p className="flex items-start gap-1.5 text-[11px] text-subtle">
                <Lock aria-hidden="true" className="mt-0.5 size-3 shrink-0" /> What you type here goes straight to HeyReach through Baba&rsquo;s server. It&rsquo;s never shown in the chat,
                sent to the AI, or stored by Baba. Logging in through HeyReach&rsquo;s API needs its Account Login feature on your plan.
              </p>
            </form>
          )}
        </div>
      </div>
    </section>
  );
}
