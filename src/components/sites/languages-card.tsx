"use client";

import { Languages, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { fieldLabelClasses, selectClasses } from "@/components/ui/input";

type State = { version: number; main: string; languages: string[]; choices: { code: string; name: string; native: string }[]; canManage: boolean };

/**
 * The website page's "Languages" card: add a translated copy of the whole website (fr/, de/…)
 * with a language switcher on every page, translate one again, or remove one. Each change is
 * saved as a new version, so Restore puts the previous one back.
 */
export function LanguagesCard({ siteId }: { siteId: string }) {
  const [state, setState] = useState<State | null>(null);
  const [lang, setLang] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const router = useRouter();
  const ids = useId();
  const api = `/api/sites/${siteId}/languages`;

  useEffect(() => {
    let gone = false;
    fetch(api)
      .then(async (response) => ({ ok: response.ok, data: await response.json().catch(() => ({})) }))
      .then(({ ok, data }) => {
        if (gone) return;
        if (ok) setState(data as State);
        else setError(data.error ?? "Couldn't load the languages.");
      })
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, [api]);

  const name = (code: string) => state?.choices.find((c) => c.code === code)?.name ?? code.toUpperCase();

  async function change(method: "POST" | "DELETE", code: string) {
    if (method === "DELETE" && !window.confirm(`Remove ${name(code)} from this website? It's saved as a new version, so you can restore the one before.`)) return;
    setBusy(`${method}-${code}`);
    setError("");
    setDone("");
    try {
      const response = await fetch(api, { method, headers: { "content-type": "application/json" }, body: JSON.stringify({ lang: code }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error ?? "That didn't work.");
      // The new list first, so the message and the list change together
      const fresh = await fetch(api);
      if (fresh.ok) setState((await fresh.json()) as State);
      setDone(
        method === "POST"
          ? `${name(code)} added as version ${data.version}: ${data.pages} page${data.pages === 1 ? "" : "s"} translated${data.costCents ? ` (about $${(data.costCents / 100).toFixed(2)})` : ""}. It's on the preview link now.`
          : `${name(code)} removed (version ${data.version}).`,
      );
      setLang("");
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "That didn't work.");
    } finally {
      setBusy(null);
    }
  }

  if (!state) return null;
  const available = state.choices.filter((c) => c.code !== state.main && !state.languages.includes(c.code));

  return (
    <Card className="space-y-3 p-4">
      <div>
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <Languages aria-hidden="true" className="size-4 text-muted" /> Languages
        </h2>
        <p className="mt-1 text-xs text-muted">
          A translated copy of every page (for example /fr/ for French), with a language switcher on each page. Main language: {name(state.main)}.
        </p>
      </div>
      {state.languages.length > 0 ? (
        <ul className="divide-y divide-border rounded-control border border-border">
          {state.languages.map((code) => (
            <li key={code} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
              <span>
                {name(code)} <span className="font-mono text-xs text-muted">/{code}/</span>
              </span>
              {state.canManage && (
                <span className="flex gap-2">
                  <Button size="sm" variant="secondary" loading={busy === `POST-${code}`} disabled={busy !== null} onClick={() => change("POST", code)}>
                    Translate again
                  </Button>
                  <Button size="sm" variant="ghost" loading={busy === `DELETE-${code}`} disabled={busy !== null} onClick={() => change("DELETE", code)} aria-label={`Remove ${name(code)}`}>
                    <Trash2 aria-hidden="true" className="size-3.5" /> Remove
                  </Button>
                </span>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">Only in {name(state.main)} so far.</p>
      )}
      {state.canManage ? (
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-0 flex-1">
            <label htmlFor={`${ids}-lang`} className={fieldLabelClasses}>
              Add a language
            </label>
            <select id={`${ids}-lang`} className={`${selectClasses} mt-1`} value={lang} onChange={(e) => setLang(e.target.value)}>
              <option value="">Choose…</option>
              {available.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.name} ({c.native})
                </option>
              ))}
            </select>
          </div>
          <Button size="sm" loading={busy === `POST-${lang}`} disabled={!lang || busy !== null} onClick={() => change("POST", lang)}>
            Add language
          </Button>
        </div>
      ) : (
        <p className="text-xs text-muted">Owners and admins can add languages.</p>
      )}
      {busy?.startsWith("POST") && <p className="text-xs text-muted">Translating every page… this takes up to a minute or two.</p>}
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      {done && (
        <p role="status" className="text-sm text-success">
          {done}
        </p>
      )}
      <p className="text-xs text-muted">Each change is a new version (Restore undoes it). Translating costs a few cents with the cheapest AI model; check the wording before going live.</p>
    </Card>
  );
}
