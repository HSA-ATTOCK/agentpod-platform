"use client";

import { useState, useSyncExternalStore, type ReactNode } from "react";

/**
 * Download links for files Baba made. Before downloading, the link asks Baba's server whether the
 * file can still be downloaded, so a file that can't (one that was uploaded to Baba rather than
 * made by it, or one older than 30 days) shows a clear reason instead of a broken download or a
 * page of error text. What's found is shared, so every link to the same file updates together.
 */

const unavailable = new Map<string, string>();
const listeners = new Set<() => void>();
const keyOf = (url: string) => url.split("?")[0];

export function markFileUnavailable(url: string, reason: string) {
  unavailable.set(keyOf(url), reason);
  listeners.forEach((listener) => listener());
}

/** The reason a file can't be downloaded, once known (undefined while it looks fine). */
export function useFileUnavailable(url?: string | null): string | undefined {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => (url ? unavailable.get(keyOf(url)) : undefined),
    () => undefined,
  );
}

/** Null when the file can be downloaded, otherwise why not. A check that fails (offline) lets the download try. */
export async function checkFileDownload(url: string): Promise<string | null> {
  try {
    const response = await fetch(`${url}${url.includes("?") ? "&" : "?"}check=1`, { cache: "no-store" });
    const result = (await response.json()) as { ok: boolean; reason?: string };
    if (result.ok) return null;
    const reason = result.reason ?? "This file can't be downloaded.";
    markFileUnavailable(url, reason);
    return reason;
  } catch {
    return null;
  }
}

function startDownload(url: string, name?: string) {
  const a = document.createElement("a");
  a.href = url;
  a.download = name ?? "";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

type FileDownloadLinkProps = {
  href: string;
  name?: string;
  className?: string;
  "aria-label"?: string;
  children: ReactNode;
  /** What to show instead when the file can't be downloaded (defaults to the link, dimmed). */
  unavailableContent?: ReactNode;
};

export function FileDownloadLink({ href, name, className, children, unavailableContent, ...rest }: FileDownloadLinkProps) {
  const reason = useFileUnavailable(href);
  const [checking, setChecking] = useState(false);

  if (reason) {
    return (
      <span title={reason} aria-disabled="true" aria-label={rest["aria-label"] ? `${rest["aria-label"]}: not available` : undefined} className={unavailableContent ? undefined : `${className ?? ""} cursor-not-allowed opacity-50`}>
        {unavailableContent ?? children}
      </span>
    );
  }

  return (
    <a
      href={href}
      download={name ?? ""}
      aria-label={rest["aria-label"]}
      aria-busy={checking || undefined}
      className={className}
      onClick={async (event) => {
        // Ctrl/⌘-click and the like: leave the browser to it
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        if (checking) return;
        setChecking(true);
        const problem = await checkFileDownload(href);
        setChecking(false);
        if (!problem) startDownload(href, name);
      }}
    >
      {children}
    </a>
  );
}
