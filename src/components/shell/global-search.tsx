"use client";

import * as React from "react";
import Link from "next/link";
import { Search } from "lucide-react";

import { searchAction } from "@/app/actions/search";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { StatusMessage } from "@/components/shell/status-message";
import {
  parseRecents,
  pushRecent,
  RECENTS_STORAGE_KEY,
  type RecentItem,
} from "@/lib/recents";
import type { SearchResultItem } from "@/lib/services/search";

const KIND_LABELS: Record<SearchResultItem["kind"], string> = {
  product: "Product",
  supplier: "Supplier",
  purchase_order: "Purchase order",
  transfer: "Transfer",
  proposal: "Proposal",
};

function loadRecents(): RecentItem[] {
  if (typeof window === "undefined") return [];
  try {
    return parseRecents(window.localStorage.getItem(RECENTS_STORAGE_KEY));
  } catch {
    return [];
  }
}

/**
 * Workspace search (Ctrl/Cmd+K). Server action enforces org + branch scope;
 * recents are browser-local only.
 */
export function GlobalSearch() {
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [results, setResults] = React.useState<SearchResultItem[]>([]);
  const [recents, setRecents] = React.useState<RecentItem[]>(loadRecents);
  const [error, setError] = React.useState<string | null>(null);
  const [searching, setSearching] = React.useState(false);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const inputId = React.useId();

  React.useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen(true);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  React.useEffect(() => {
    if (!open) return;
    const t = window.setTimeout(() => inputRef.current?.focus(), 50);
    return () => window.clearTimeout(t);
  }, [open]);

  const trimmedQuery = query.trim();
  const queryTooShort = trimmedQuery.length < 2;
  const visibleResults = queryTooShort ? [] : results;
  const visibleError = queryTooShort ? null : error;
  const showSearching = !queryTooShort && searching;

  React.useEffect(() => {
    const q = trimmedQuery;
    if (q.length < 2) return;
    let cancelled = false;
    const t = window.setTimeout(async () => {
      setSearching(true);
      try {
        const res = await searchAction(q);
        if (cancelled) return;
        if (res.ok) {
          setResults(res.data.results);
          setError(null);
        } else {
          setResults([]);
          setError(res.error.message);
        }
      } catch {
        if (!cancelled) setError("Search is unavailable right now. Please try again.");
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [trimmedQuery]);

  function record(item: RecentItem) {
    const next = pushRecent(recents, item);
    setRecents(next);
    try {
      window.localStorage.setItem(RECENTS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // browser-local convenience only
    }
    setOpen(false);
    setQuery("");
    setResults([]);
    setError(null);
  }

  const showRecents = trimmedQuery.length < 2 && recents.length > 0;
  const showEmpty =
    trimmedQuery.length >= 2 &&
    !showSearching &&
    !visibleError &&
    visibleResults.length === 0;

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="h-10 gap-2 border-border bg-surface px-3 text-muted-foreground hover:text-foreground sm:h-8 sm:min-w-52 sm:justify-between"
        aria-label="Search workspace (Control K)"
        onClick={() => setOpen(true)}
      >
        <span className="inline-flex items-center gap-2">
          <Search className="size-3.5" aria-hidden="true" />
          <span className="hidden text-xs sm:inline">Search SKU, order…</span>
        </span>
        <kbd
          aria-hidden="true"
          className="hidden rounded border border-border bg-raised px-1.5 py-0.5 font-mono text-xs text-faint md:inline-flex"
        >
          Ctrl K
        </kbd>
      </Button>
      <Sheet
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) {
            setQuery("");
            setResults([]);
            setError(null);
          }
        }}
      >
        <SheetContent
          side="top"
          className="mx-auto mt-2 w-[calc(100%-2rem)] max-w-xl rounded-xl border border-border shadow-lg"
        >
          <SheetHeader>
            <SheetTitle>Search workspace</SheetTitle>
            <SheetDescription>
              Products, suppliers, purchase orders, transfers, and proposals in your
              authorized scope.
            </SheetDescription>
          </SheetHeader>
          <div className="space-y-3 px-4 pb-5">
            <label htmlFor={inputId} className="sr-only">
              Search
            </label>
            <Input
              id={inputId}
              ref={inputRef}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Scan or type a SKU, supplier, order…"
            />
            {visibleError ? <StatusMessage tone="error" message={visibleError} /> : null}
            {showSearching ? (
              <p role="status" className="text-xs text-muted-foreground">
                Searching…
              </p>
            ) : null}
            {showEmpty ? (
              <p className="rounded-lg border border-dashed border-border px-3 py-4 text-center text-sm text-muted-foreground">
                No matches in your authorized scope.
              </p>
            ) : null}
            {showRecents ? (
              <div>
                <p className="mb-1.5 text-xs font-medium text-muted-foreground">Recent</p>
                <ul className="divide-y divide-rule rounded-lg border border-border">
                  {recents.map((r) => (
                    <li key={`${r.kind}:${r.id}`}>
                      <Link
                        href={r.href}
                        className="flex h-11 items-center gap-2.5 px-3 text-sm transition-colors hover:bg-raised sm:h-9"
                        onClick={() => record(r)}
                      >
                        <span className="shrink-0 rounded bg-raised px-1.5 py-0.5 text-xs font-medium text-muted-foreground">
                          {KIND_LABELS[r.kind]}
                        </span>
                        <span className="min-w-0 truncate text-foreground">
                          {r.title}
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {!showRecents && visibleResults.length > 0 ? (
              <div>
                <p className="mb-1.5 text-xs font-medium text-muted-foreground">
                  Results
                </p>
                <ul className="divide-y divide-rule rounded-lg border border-border">
                  {visibleResults.map((r) => (
                    <li key={`${r.kind}:${r.id}`}>
                      <Link
                        href={r.href}
                        className="flex h-11 items-center gap-2.5 px-3 text-sm transition-colors hover:bg-raised sm:h-9"
                        onClick={() =>
                          record({ kind: r.kind, id: r.id, title: r.title, href: r.href })
                        }
                      >
                        <span className="shrink-0 rounded bg-raised px-1.5 py-0.5 text-xs font-medium text-muted-foreground">
                          {KIND_LABELS[r.kind]}
                        </span>
                        <span className="min-w-0 truncate text-foreground">
                          {r.title}
                          <span className="text-muted-foreground"> · {r.subtitle}</span>
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}
