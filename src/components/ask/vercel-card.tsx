"use client";

import { CircleCheck, ExternalLink, Lock, Triangle } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input, selectClasses } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import { chooseVercelTeam, connectVercel, saveVercelSettings, VERCEL_TOKENS_URL, type VercelConnected } from "@/components/integrations/hosting-client";
import type { ChatItem } from "@/types/chat";

type VercelItem = Extract<ChatItem, { type: "vercel_request" }>;
type Props = {
  item: VercelItem;
  canManage: boolean;
  conversationId: string;
  onUpdate: (patch: Partial<ChatItem>) => void;
  onSend: (text: string) => void;
  busy: boolean;
};

/**
 * Secure boxes Baba shows for Vercel: the account token (connect) or an app's settings (env).
 * What's typed goes to Baba's server and on to Vercel, encrypted; never into the chat or to the AI.
 */
export function VercelRequestCard(props: Props) {
  return (
    <section aria-label={props.item.mode === "env" ? "App settings on Vercel" : "Connect Vercel"} className="rounded-card border border-border bg-surface-raised p-4">
      <div className="flex items-start gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-control border border-border bg-foreground text-background">
          <Triangle aria-hidden="true" className="size-4 fill-current" />
        </span>
        <div className="min-w-0 flex-1 space-y-3">{props.item.mode === "env" ? <EnvForm {...props} /> : <ConnectForm {...props} />}</div>
      </div>
    </section>
  );
}

function SecureNote({ children }: { children: React.ReactNode }) {
  return (
    <p className="flex items-start gap-1.5 text-[11px] text-subtle">
      <Lock aria-hidden="true" className="mt-0.5 size-3 shrink-0" /> {children}
    </p>
  );
}

function ConnectForm({ item, canManage, onUpdate, onSend, busy }: Props) {
  const [token, setToken] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [connected, setConnected] = useState<VercelConnected | null>(null);
  const [team, setTeam] = useState<string>("");

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!token.trim()) {
      setError("Paste the token first.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const result = await connectVercel(token);
      setToken("");
      setConnected(result);
      setTeam(result.teamId ?? "");
      onUpdate({ status: "saved", account: result.teamName ? `${result.username} (${result.teamName})` : result.username } as Partial<ChatItem>);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't connect Vercel.");
    } finally {
      setSaving(false);
    }
  }

  async function changeTeam(value: string) {
    setTeam(value);
    setError(null);
    try {
      const result = await chooseVercelTeam(value || null);
      onUpdate({ account: result.teamName ? `${connected?.username ?? ""} (${result.teamName})` : connected?.username } as Partial<ChatItem>);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't change the team.");
    }
  }

  return (
    <>
      <div>
        <h3 className="text-sm font-semibold text-foreground">Connect Vercel</h3>
        <p className="text-xs text-muted">{item.reason || "So Baba can put your websites and apps on your own Vercel account."}</p>
      </div>
      {item.status === "saved" ? (
        <div className="space-y-3">
          <p className="flex items-center gap-1.5 text-sm font-medium text-success">
            <CircleCheck aria-hidden="true" className="size-4" /> Vercel connected{item.account ? `: ${item.account}` : ""}
          </p>
          {connected && connected.teams.length > 0 && (
            <label className="block space-y-1.5">
              <span className="text-xs font-semibold text-muted">Put projects in</span>
              <select className={selectClasses} value={team} onChange={(e) => void changeTeam(e.target.value)}>
                <option value="">Personal account ({connected.username})</option>
                {connected.teams.map((t) => (
                  <option key={t.id} value={t.id}>
                    Team: {t.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {error && <Alert variant="error">{error}</Alert>}
          <Button size="sm" disabled={busy} onClick={() => onSend("I've connected Vercel. Please continue.")}>
            Continue
          </Button>
        </div>
      ) : canManage ? (
        <form noValidate onSubmit={save} className="space-y-3">
          <ol className="list-decimal space-y-1 pl-4 text-xs text-muted">
            <li>
              Open{" "}
              <a href={VERCEL_TOKENS_URL} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 font-medium text-accent underline">
                vercel.com/account/tokens <ExternalLink aria-hidden="true" className="size-3" />
              </a>{" "}
              (sign in to Vercel first).
            </li>
            <li>Press Create Token. Give it a name like &ldquo;Baba&rdquo;, choose the scope (your account or team) and an expiry.</li>
            <li>Copy the token and paste it below. Vercel shows it only once.</li>
          </ol>
          {error && <Alert variant="error">{error}</Alert>}
          <PasswordInput
            id={`vercel-token-${item.id}`}
            label="Vercel token"
            autoComplete="off"
            spellCheck={false}
            value={token}
            onChange={(e) => setToken(e.target.value)}
          />
          <Button type="submit" size="sm" loading={saving} loadingText="Checking with Vercel…">
            Connect
          </Button>
          <SecureNote>The token is checked with Vercel, encrypted, and only used by Baba&rsquo;s server. It&rsquo;s never shown in the chat or sent to the AI. Remove it any time on the Integrations page.</SecureNote>
        </form>
      ) : (
        <p className="text-sm text-muted">Only workspace owners and admins can connect Vercel. Ask one of them to continue.</p>
      )}
    </>
  );
}

function EnvForm({ item, canManage, onUpdate, onSend, busy }: Props) {
  const variables = item.variables ?? [];
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(variables.map((v) => [v.key, v.value ?? ""])));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const project = item.project ?? "";

  async function save(event: FormEvent) {
    event.preventDefault();
    const vars = variables.map((v) => ({ key: v.key, value: values[v.key] ?? "" })).filter((v) => v.value.trim() !== "");
    if (!vars.length) {
      setError("Fill in at least one setting.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const result = await saveVercelSettings(project, vars);
      // Don't keep secrets in the page once Vercel has them
      setValues(Object.fromEntries(variables.map((v) => [v.key, v.secret ? "" : values[v.key] ?? ""])));
      onUpdate({ status: "saved", saved: result.keys } as Partial<ChatItem>);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save the settings.");
    } finally {
      setSaving(false);
    }
  }

  const missing = variables.filter((v) => !(item.saved ?? []).includes(v.key)).map((v) => v.key);

  return (
    <>
      <div>
        <h3 className="text-sm font-semibold text-foreground">Settings for &ldquo;{project}&rdquo; on Vercel</h3>
        {item.reason && <p className="text-xs text-muted">{item.reason}</p>}
      </div>
      {item.status === "saved" ? (
        <div className="space-y-3">
          <p className="flex items-center gap-1.5 text-sm font-medium text-success">
            <CircleCheck aria-hidden="true" className="size-4" /> Saved on Vercel: {(item.saved ?? []).join(", ")}
          </p>
          {missing.length > 0 && <p className="text-xs text-muted">Left empty: {missing.join(", ")}.</p>}
          <Button
            size="sm"
            disabled={busy}
            onClick={() => onSend(`I've saved the settings for "${project}" on Vercel (${(item.saved ?? []).join(", ")}${missing.length ? `; left empty: ${missing.join(", ")}` : ""}). Please redeploy it.`)}
          >
            Continue
          </Button>
        </div>
      ) : canManage ? (
        <form noValidate onSubmit={save} className="space-y-3">
          {error && <Alert variant="error">{error}</Alert>}
          {variables.map((v) =>
            v.secret ? (
              <PasswordInput
                key={v.key}
                id={`vercel-env-${item.id}-${v.key}`}
                label={v.key}
                hint={v.description || undefined}
                autoComplete="off"
                spellCheck={false}
                value={values[v.key] ?? ""}
                onChange={(e) => setValues({ ...values, [v.key]: e.target.value })}
              />
            ) : (
              <Input
                key={v.key}
                id={`vercel-env-${item.id}-${v.key}`}
                label={v.key}
                hint={v.description || undefined}
                autoComplete="off"
                spellCheck={false}
                value={values[v.key] ?? ""}
                onChange={(e) => setValues({ ...values, [v.key]: e.target.value })}
              />
            ),
          )}
          <Button type="submit" size="sm" loading={saving} loadingText="Saving on Vercel…">
            Save on Vercel
          </Button>
          <SecureNote>
            These go straight to your Vercel project as encrypted settings (for live, preview and development). They&rsquo;re never shown in the chat or sent to the AI. Leave a box empty to skip it.
          </SecureNote>
        </form>
      ) : (
        <p className="text-sm text-muted">Only workspace owners and admins can change an app&rsquo;s settings. Ask one of them to continue.</p>
      )}
    </>
  );
}
