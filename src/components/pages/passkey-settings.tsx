"use client";

import { Fingerprint, KeyRound } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { LocalTime } from "@/components/ui/local-time";
import { needsTwoFactor } from "@/lib/auth/client";
import { addPasskey, listPasskeys, passkeysSupported, removePasskey, renamePasskey, type Passkey } from "@/lib/auth/passkeys";

type State = { kind: "loading" } | { kind: "disabled" } | { kind: "error"; message: string } | { kind: "ready"; passkeys: Passkey[] };

/** Profile → Passkeys: sign in with Face ID, Touch ID, a fingerprint or Windows Hello instead of typing a password. */
export function PasskeySettings({ twoFactorOn }: { twoFactorOn: boolean }) {
  const [state, setState] = useState<State>({ kind: "loading" });
  const [supported, setSupported] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);

  async function load() {
    const result = await listPasskeys();
    if ("passkeys" in result) setState({ kind: "ready", passkeys: result.passkeys });
    else setState(result.error === "disabled" ? { kind: "disabled" } : { kind: "error", message: result.error });
  }

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const ok = passkeysSupported();
      const result = await listPasskeys();
      if (cancelled) return;
      setSupported(ok);
      if ("passkeys" in result) setState({ kind: "ready", passkeys: result.passkeys });
      else setState(result.error === "disabled" ? { kind: "disabled" } : { kind: "error", message: result.error });
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function add() {
    setError(null);
    setMessage(null);
    // Adding a sign-in method needs the full sign-in, including the authenticator code
    if (await needsTwoFactor()) {
      setError("Enter the code from your authenticator app first (sign out and back in), then add a passkey.");
      return;
    }
    setBusy("add");
    const result = await addPasskey();
    setBusy(null);
    if (!result.ok) {
      if (result.error) setError(result.error);
      return;
    }
    setMessage("Passkey added. Next time, choose “Sign in with a passkey” on the sign-in page.");
    await load();
  }

  async function remove(id: string) {
    setBusy(id);
    setError(null);
    setMessage(null);
    const result = await removePasskey(id);
    setBusy(null);
    setConfirmRemove(null);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setMessage("Passkey removed. It can't be used to sign in any more (you can also delete it from the device).");
    await load();
  }

  async function saveName(event: FormEvent) {
    event.preventDefault();
    if (!renaming) return;
    const name = renaming.name.trim();
    if (!name) {
      setError("Give the passkey a name, e.g. “Work laptop”.");
      return;
    }
    setBusy(renaming.id);
    setError(null);
    const result = await renamePasskey(renaming.id, name);
    setBusy(null);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setRenaming(null);
    await load();
  }

  return (
    <Card id="passkeys" className="scroll-mt-24 p-5 sm:p-6">
      <div className="flex items-start gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-accent/15 text-accent">
          <Fingerprint aria-hidden="true" className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-semibold text-foreground">Passkeys</h2>
          <p className="mt-1 max-w-xl text-sm text-muted">
            Sign in with Face ID, Touch ID, your fingerprint or Windows Hello instead of typing your password. Passkeys can&apos;t be
            guessed or phished, and they sync to your other devices through iCloud Keychain or Google Password Manager.
            {twoFactorOn && " Two-step verification stays on: you'll still enter the code from your authenticator app."}
          </p>
        </div>
      </div>

      <div className="mt-5 space-y-3">
        {error && <Alert variant="error">{error}</Alert>}
        {message && <Alert variant="success">{message}</Alert>}

        {state.kind === "loading" && <p className="text-sm text-subtle">Loading…</p>}
        {state.kind === "disabled" && <p className="text-sm text-muted">Passkeys aren&apos;t switched on for Baba yet.</p>}
        {state.kind === "error" && <p className="text-sm text-muted">{state.message}</p>}

        {state.kind === "ready" && (
          <>
            {state.passkeys.length > 0 && (
              <ul className="divide-y divide-border rounded-xl border border-border">
                {state.passkeys.map((p) => (
                  <li key={p.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                    <KeyRound aria-hidden="true" className="size-4 shrink-0 text-muted" />
                    {renaming?.id === p.id ? (
                      <form onSubmit={saveName} className="flex min-w-0 flex-1 flex-wrap items-end gap-2">
                        <Input
                          id={`passkey-name-${p.id}`}
                          label="Name"
                          value={renaming.name}
                          maxLength={120}
                          autoFocus
                          onChange={(e) => setRenaming({ id: p.id, name: e.target.value })}
                          className="min-w-40 flex-1"
                        />
                        <Button type="submit" size="sm" loading={busy === p.id} loadingText="Saving…">
                          Save
                        </Button>
                        <Button type="button" size="sm" variant="ghost" onClick={() => setRenaming(null)}>
                          Cancel
                        </Button>
                      </form>
                    ) : (
                      <>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium text-foreground">{p.name}</p>
                          <p className="text-xs text-subtle">
                            Added <LocalTime iso={p.createdAt} format="date" />
                            {p.lastUsedAt && (
                              <>
                                {" · last used "}
                                <LocalTime iso={p.lastUsedAt} format="relative" />
                              </>
                            )}
                          </p>
                        </div>
                        {confirmRemove === p.id ? (
                          <div className="flex items-center gap-2">
                            <span className="text-xs text-muted">Remove it?</span>
                            <Button size="sm" variant="danger" loading={busy === p.id} loadingText="Removing…" onClick={() => void remove(p.id)}>
                              Remove
                            </Button>
                            <Button size="sm" variant="ghost" onClick={() => setConfirmRemove(null)}>
                              Keep
                            </Button>
                          </div>
                        ) : (
                          <div className="flex items-center gap-1">
                            <Button size="sm" variant="ghost" onClick={() => setRenaming({ id: p.id, name: p.name })}>
                              Rename
                            </Button>
                            <Button size="sm" variant="ghost" onClick={() => setConfirmRemove(p.id)} aria-label={`Remove passkey ${p.name}`}>
                              Remove
                            </Button>
                          </div>
                        )}
                      </>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {supported ? (
              <Button variant="secondary" onClick={() => void add()} loading={busy === "add"} loadingText="Waiting for your device…">
                <Fingerprint aria-hidden="true" className="size-4" />
                {state.passkeys.length ? "Add another passkey" : "Add a passkey"}
              </Button>
            ) : (
              <p className="text-sm text-muted">This browser can&apos;t create passkeys. Try Safari, Chrome, Edge or Firefox on a recent device.</p>
            )}
          </>
        )}
      </div>
    </Card>
  );
}
