"use client";

import { MessageSquare, Search, X } from "lucide-react";
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ButtonLink } from "@/components/ui/button";
import { FilterTabs } from "@/components/ui/filter-tabs";
import { integrationCatalog } from "@/config/integrations";
import { routes } from "@/config/routes";
import { categoryLabels, pageEntries, searchEntries, type IntegrationCategory, type SearchEntry } from "@/lib/integrations/search";

type Filter = "all" | IntegrationCategory;

/** Every card on the page, so one search box filters them all. */
const allEntries: SearchEntry[] = [
  ...integrationCatalog.map(({ id, name, category, keywords }) => ({ id, name, category, keywords })),
  ...pageEntries,
];

const filterOptions: { value: Filter; label: string }[] = [
  { value: "all", label: "All" },
  ...(Object.keys(categoryLabels) as IntegrationCategory[])
    .filter((c) => allEntries.some((e) => e.category === c))
    .map((value) => ({ value, label: categoryLabels[value] })),
];

type SearchState = {
  query: string;
  setQuery: (query: string) => void;
  filter: Filter;
  setFilter: (filter: Filter) => void;
  /** True while a search or category is narrowing the page. */
  narrowing: boolean;
  /** Matching card ids, best match first. */
  matches: string[];
  visible: (id: string) => boolean;
  /** Position of a card in the results (for showing the best matches first). */
  rank: (id: string) => number;
};

const everything: SearchState = {
  query: "",
  setQuery: () => {},
  filter: "all",
  setFilter: () => {},
  narrowing: false,
  matches: allEntries.map((e) => e.id),
  visible: () => true,
  rank: () => 0,
};

const SearchContext = createContext<SearchState>(everything);

export function useIntegrationSearch() {
  return useContext(SearchContext);
}

/** Holds the Integrations page's search, shared by every section on it. */
export function IntegrationSearchProvider({ children }: { children: ReactNode }) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const value = useMemo<SearchState>(() => {
    const narrowing = query.trim() !== "" || filter !== "all";
    if (!narrowing) return { ...everything, query, setQuery, filter, setFilter };
    const matches = searchEntries(allEntries, query, filter);
    const position = new Map(matches.map((id, i) => [id, i]));
    return {
      query,
      setQuery,
      filter,
      setFilter,
      narrowing,
      matches,
      visible: (id) => position.has(id),
      rank: (id) => position.get(id) ?? Number.MAX_SAFE_INTEGER,
    };
  }, [query, filter]);
  return <SearchContext.Provider value={value}>{children}</SearchContext.Provider>;
}

/**
 * Shows its children only while the card matches the search. Hidden rather than removed, so a
 * half-filled form on the card isn't lost; "contents" keeps the card in its grid's layout.
 */
export function SearchVisible({ id, children }: { id: string; children: ReactNode }) {
  return <div className={useIntegrationSearch().visible(id) ? "contents" : "hidden"}>{children}</div>;
}

/** The search box and category pills, plus what was found (or what to do when nothing was). */
export function IntegrationSearchBar() {
  const { query, setQuery, filter, setFilter, narrowing, matches } = useIntegrationSearch();
  const input = useRef<HTMLInputElement>(null);

  // "/" jumps to the search box, like most apps
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
      if (target && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))) return;
      event.preventDefault();
      input.current?.focus();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const typed = query.trim();
  const names = matches.map((id) => allEntries.find((e) => e.id === id)?.name).filter(Boolean) as string[];

  return (
    <div className="space-y-3">
      <div className="flex flex-col justify-between gap-3 md:flex-row md:items-center">
        <div className="relative w-full md:w-80">
          <label htmlFor="integration-search" className="sr-only">
            Search integrations
          </label>
          <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-subtle" />
          <input
            ref={input}
            id="integration-search"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && query) {
                e.preventDefault();
                setQuery("");
              }
            }}
            placeholder="Search: Slack, invoices, hosting, domain…"
            autoComplete="off"
            className="h-10 w-full rounded-control border border-border bg-surface pl-9 pr-9 text-sm text-foreground placeholder:text-subtle focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent [&::-webkit-search-cancel-button]:hidden"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery("");
                input.current?.focus();
              }}
              aria-label="Clear the search"
              className="absolute right-1.5 top-1/2 flex size-7 -translate-y-1/2 items-center justify-center rounded-md text-subtle hover:bg-surface-raised hover:text-foreground"
            >
              <X aria-hidden="true" className="size-4" />
            </button>
          )}
        </div>
        <FilterTabs label="Filter by category" value={filter} onChange={setFilter} options={filterOptions} />
      </div>

      {/* Read out by screen readers as the results change */}
      <p aria-live="polite" className={narrowing && matches.length > 0 ? "text-xs text-muted" : "sr-only"}>
        {narrowing
          ? matches.length === 0
            ? "No integrations found."
            : `${matches.length} found${typed ? ` for “${typed}”` : ""}: ${names.slice(0, 4).join(", ")}${names.length > 4 ? "…" : ""}`
          : ""}
      </p>

      {narrowing && matches.length === 0 && (
        <div className="rounded-card border border-dashed border-border px-4 py-8 text-center">
          <p className="text-sm font-medium text-foreground">{typed ? `Nothing called “${typed}” here yet` : "Nothing in this category yet"}</p>
          <p className="mx-auto mt-1 max-w-md text-xs text-muted">
            Most services with an API key still work: Baba can show you where to get the key and connect it for you.
          </p>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            {typed && (
              <ButtonLink href={`${routes.ask}?prompt=${encodeURIComponent(`Connect my ${typed}`)}`} size="sm">
                <MessageSquare aria-hidden="true" className="size-3.5" />
                Ask Baba to connect {typed.length > 24 ? "it" : typed}
              </ButtonLink>
            )}
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setFilter("all");
              }}
              className="h-9 rounded-control px-3 text-xs font-medium text-muted hover:bg-surface-raised hover:text-foreground"
            >
              Show everything
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
