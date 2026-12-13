"use client";

import { CircleCheck, ExternalLink, KeyRound, Lock, Workflow } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { fieldLabelClasses, Input, selectClasses } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import { connectN8n, n8nCredentialForm, saveN8nCredential, type N8nCredentialField } from "@/components/integrations/hosting-client";
import type { ChatItem } from "@/types/chat";

type N8nItem = Extract<ChatItem, { type: "n8n_request" }>;
type CardProps = { item: N8nItem; canManage: boolean; canWrite?: boolean; conversationId: string; onUpdate: (patch: Partial<ChatItem>) => void; onSend: (text: string) => void; busy: boolean };

/** Where to make the API key: shared by the chat card and the Integrations page. */
export function N8nKeySteps() {
  return (
    <ol className="list-decimal space-y-1 pl-4 text-xs text-muted">
      <li>Open your n8n and copy its address from the browser (e.g. https://yourname.app.n8n.cloud).</li>
      <li>
        In n8n, go to <strong>Settings → n8n API</strong> and press <strong>Create an API key</strong>. Name it &ldquo;Baba&rdquo;. If n8n asks for scopes, keep all of them (Baba needs to read and save workflows, read
        runs, run tests and add app logins).
      </li>
      <li>Copy the key and paste it below with the address.</li>
    </ol>
  );
}

function Shell({ title, about, icon, children }: { title: string; about: string; icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="rounded-card border border-border bg-surface-raised p-4">
      <div className="flex items-start gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-control border border-accent/20 bg-accent/10 text-accent">{icon}</span>
        <div className="min-w-0 flex-1 space-y-3">
          <div>
            <h3 className="text-sm font-semibold text-foreground">{title}</h3>
            <p className="text-xs text-muted">{about}</p>
          </div>
          {children}
        </div>
      </div>
    </section>
  );
}

/** Secure box for the n8n address and API key. The key goes to Baba's server only, never into the chat or to the AI. */
function ConnectCard({ item, canManage, onUpdate, onSend, busy }: CardProps) {
  const [baseUrl, setBaseUrl] = useState("");
  const [key, setKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!baseUrl.trim() || !key.trim()) {
      setError("Paste your n8n address and the API key first.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const result = await connectN8n(baseUrl, key);
      setKey("");
      onUpdate({ status: "saved", saved: `${new URL(result.baseUrl).host} · ${result.total}${result.more ? "+" : ""} workflows` } as Partial<ChatItem>);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't connect n8n.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Shell title="Connect n8n" about={item.reason || "So Baba can build, test and switch on workflows in your n8n (each change needs your OK)."} icon={<Workflow aria-hidden="true" className="size-4" />}>
      {item.status === "saved" ? (
        <div className="space-y-3">
          <p className="flex flex-wrap items-center gap-1.5 text-sm font-medium text-success">
            <CircleCheck aria-hidden="true" className="size-4" /> n8n connected
            {item.saved ? <span className="font-normal text-muted">: {item.saved}</span> : null}
          </p>
          <Button size="sm" disabled={busy} onClick={() => onSend("I've connected n8n. Please continue.")}>
            Continue
          </Button>
        </div>
      ) : canManage ? (
        <form noValidate onSubmit={save} className="space-y-3">
          <N8nKeySteps />
          {error && <Alert variant="error">{error}</Alert>}
          <Input id={`n8n-url-${item.id}`} label="Your n8n address" placeholder="https://yourname.app.n8n.cloud" autoComplete="off" spellCheck={false} inputMode="url" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />
          <PasswordInput id={`n8n-key-${item.id}`} label="n8n API key" autoComplete="off" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)} />
          <Button type="submit" size="sm" loading={saving} loadingText="Checking with n8n…">
            Connect
          </Button>
          <p className="flex items-start gap-1.5 text-[11px] text-subtle">
            <Lock aria-hidden="true" className="mt-0.5 size-3 shrink-0" /> The key is checked with your n8n, encrypted, and only used by Baba&rsquo;s server. It&rsquo;s never shown in the chat or sent to the AI. Baba saves,
            tests and switches on workflows only after you approve.
          </p>
        </form>
      ) : (
        <p className="text-sm text-muted">Only workspace owners and admins can connect n8n. Ask one of them to continue.</p>
      )}
    </Shell>
  );
}

/** Secure form for an app login (an n8n "credential"): the values go straight into the workspace's n8n. */
function CredentialCard({ item, canWrite = true, onUpdate, onSend, busy }: CardProps) {
  const credential = item.credential!;
  const [form, setForm] = useState<{ oauth: boolean; fields: N8nCredentialField[]; credentialsUrl: string } | null>(null);
  const [values, setValues] = useState<Record<string, string | boolean>>({});
  const [name, setName] = useState(credential.name);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (item.status === "saved" || !canWrite) return;
    let live = true;
    n8nCredentialForm(credential.type)
      .then((f) => live && setForm(f))
      .catch((e: unknown) => live && setError(e instanceof Error ? e.message : "Couldn't read the form from n8n."));
    return () => {
      live = false;
    };
  }, [credential.type, item.status, canWrite]);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!form) return;
    const missing = form.fields.find((f) => f.required && f.kind !== "boolean" && !String(values[f.name] ?? "").trim());
    if (missing) {
      setError(`Fill in ${missing.label}.`);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const made = await saveN8nCredential(credential.type, name, values);
      setValues({});
      onUpdate({ status: "saved", saved: `${made.name} (id ${made.id})${made.tested ? ", tested by n8n" : ""}` } as Partial<ChatItem>);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save it in n8n.");
    } finally {
      setSaving(false);
    }
  }

  const title = `Add an app login to n8n: ${credential.name}`;
  if (item.status === "saved") {
    return (
      <Shell title={title} about={item.reason} icon={<KeyRound aria-hidden="true" className="size-4" />}>
        <p className="flex flex-wrap items-center gap-1.5 text-sm font-medium text-success">
          <CircleCheck aria-hidden="true" className="size-4" /> Saved in n8n{item.saved ? <span className="font-normal text-muted">: {item.saved}</span> : null}
        </p>
        <Button size="sm" disabled={busy} onClick={() => onSend(`I've added the ${credential.name} login in n8n${item.saved ? ` (${item.saved})` : ""}. Please continue.`)}>
          Continue
        </Button>
      </Shell>
    );
  }
  if (!canWrite) return <Shell title={title} about={item.reason} icon={<KeyRound aria-hidden="true" className="size-4" />}><p className="text-sm text-muted">Viewers can&apos;t add app logins.</p></Shell>;
  return (
    <Shell title={title} about={item.reason || "The workflow needs this to reach the app."} icon={<KeyRound aria-hidden="true" className="size-4" />}>
      {error && <Alert variant="error">{error}</Alert>}
      {!form ? (
        !error && <p className="text-sm text-muted">Getting the form from your n8n…</p>
      ) : form.oauth ? (
        <div className="space-y-3 text-sm text-muted">
          <p>This app is connected by signing in to it, which happens inside n8n:</p>
          <ol className="list-decimal space-y-1 pl-4 text-xs">
            <li>
              Open{" "}
              <a href={form.credentialsUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 font-medium text-accent underline">
                n8n → Credentials <ExternalLink aria-hidden="true" className="size-3" />
              </a>{" "}
              and press <strong>Add credential</strong>.
            </li>
            <li>
              Pick <strong>{credential.type}</strong>, name it &ldquo;{credential.name}&rdquo; and press <strong>Sign in</strong> (or Connect).
            </li>
            <li>Come back and press Continue.</li>
          </ol>
          <Button size="sm" disabled={busy} onClick={() => onSend(`I've signed in to ${credential.name} in n8n. Please continue.`)}>
            Continue
          </Button>
        </div>
      ) : (
        <form noValidate onSubmit={save} className="space-y-3">
          <Input id={`n8n-cred-name-${item.id}`} label="Name in n8n" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
          {form.fields.map((f) => {
            const id = `n8n-cred-${item.id}-${f.name}`;
            const label = `${f.label}${f.required ? "" : " (optional)"}`;
            if (f.kind === "boolean") {
              return (
                <label key={f.name} className="flex items-center gap-2 text-sm text-foreground">
                  <input type="checkbox" checked={values[f.name] === true} onChange={(e) => setValues({ ...values, [f.name]: e.target.checked })} className="size-4" />
                  {label}
                </label>
              );
            }
            if (f.kind === "choice") {
              return (
                <div key={f.name} className="space-y-1.5">
                  <label htmlFor={id} className={fieldLabelClasses}>
                    {label}
                  </label>
                  <select id={id} value={String(values[f.name] ?? "")} onChange={(e) => setValues({ ...values, [f.name]: e.target.value })} className={selectClasses}>
                    <option value="">Choose…</option>
                    {f.choices?.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
              );
            }
            if (f.kind === "secret") {
              return <PasswordInput key={f.name} id={id} label={label} hint={f.hint} autoComplete="off" spellCheck={false} value={String(values[f.name] ?? "")} onChange={(e) => setValues({ ...values, [f.name]: e.target.value })} />;
            }
            return (
              <Input
                key={f.name}
                id={id}
                label={label}
                hint={f.hint}
                type={f.kind === "number" ? "number" : "text"}
                autoComplete="off"
                spellCheck={false}
                value={String(values[f.name] ?? "")}
                onChange={(e) => setValues({ ...values, [f.name]: e.target.value })}
              />
            );
          })}
          <Button type="submit" size="sm" loading={saving} loadingText="Saving and testing in n8n…">
            Save in n8n
          </Button>
          <p className="flex items-start gap-1.5 text-[11px] text-subtle">
            <Lock aria-hidden="true" className="mt-0.5 size-3 shrink-0" /> These go straight to your n8n, which keeps them encrypted. Baba doesn&rsquo;t store them and the AI never sees them; it only learns the
            login&rsquo;s name and id.
          </p>
        </form>
      )}
    </Shell>
  );
}

export function N8nRequestCard(props: CardProps) {
  return props.item.credential ? <CredentialCard {...props} /> : <ConnectCard {...props} />;
}
