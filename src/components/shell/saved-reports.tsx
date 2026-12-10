"use client";

import * as React from "react";
import Link from "next/link";
import { Bookmark, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

const PRESETS_KEY = "enterprisepilot.reportPresets.v1";

interface ReportPreset {
  name: string;
  startDate: string;
  endDate: string;
}

const EMPTY_PRESETS: ReportPreset[] = [];
let cachedRaw: string | null | undefined;
let cachedList: ReportPreset[] = EMPTY_PRESETS;
const listeners = new Set<() => void>();

function parsePresets(raw: string | null): ReportPreset[] {
  if (!raw) return EMPTY_PRESETS;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return EMPTY_PRESETS;
    return parsed.filter(
      (p): p is ReportPreset =>
        typeof p === "object" &&
        p !== null &&
        typeof (p as ReportPreset).name === "string" &&
        typeof (p as ReportPreset).startDate === "string" &&
        typeof (p as ReportPreset).endDate === "string",
    );
  } catch {
    return EMPTY_PRESETS;
  }
}

function subscribePresets(listener: () => void) {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === PRESETS_KEY) {
      cachedRaw = undefined;
      listener();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

function getPresetsSnapshot(): ReportPreset[] {
  try {
    const raw = window.localStorage.getItem(PRESETS_KEY);
    if (raw !== cachedRaw) {
      cachedRaw = raw;
      cachedList = parsePresets(raw);
    }
    return cachedList;
  } catch {
    return cachedList;
  }
}

function getServerPresetsSnapshot(): ReportPreset[] {
  return EMPTY_PRESETS;
}

/** Per-viewer saved report date presets, browser-local only. */
export function SavedReports({
  startDate,
  endDate,
}: {
  startDate: string;
  endDate: string;
}) {
  const presets = React.useSyncExternalStore(
    subscribePresets,
    getPresetsSnapshot,
    getServerPresetsSnapshot,
  );
  const [name, setName] = React.useState("");
  const inputId = React.useId();

  function persist(next: ReportPreset[]) {
    cachedList = next;
    try {
      const serialized = JSON.stringify(next);
      window.localStorage.setItem(PRESETS_KEY, serialized);
      cachedRaw = serialized;
    } catch {
      // Storage unavailable (private mode); preset still shows for this visit.
    }
    for (const listener of listeners) {
      listener();
    }
  }

  function save() {
    const trimmed = name.trim();
    if (!trimmed) return;
    const deduplicated = presets.filter(
      (p) => p.name.toLowerCase() !== trimmed.toLowerCase(),
    );
    persist([...deduplicated, { name: trimmed, startDate, endDate }].slice(-10));
    setName("");
  }

  return (
    <div className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <label
          htmlFor={inputId}
          className="inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap text-muted-foreground"
        >
          <Bookmark className="size-3.5 text-brand" aria-hidden="true" />
          <span>Preset name</span>
        </label>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <Input
            id={inputId}
            value={name}
            maxLength={40}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                save();
              }
            }}
            placeholder="e.g. Last quarter"
            className="w-full bg-surface sm:w-44"
          />
          <Button
            type="button"
            variant="outline"
            size="default"
            onClick={save}
            disabled={!name.trim()}
          >
            Save current range
          </Button>
        </div>
      </div>

      {presets.length > 0 && (
        <ul
          aria-label="Saved report presets"
          className="flex flex-wrap items-center gap-1.5"
        >
          {presets.map((preset) => (
            <li
              key={`${preset.name}-${preset.startDate}-${preset.endDate}`}
              className="inline-flex h-7 max-w-full items-center gap-1 rounded-md border border-border bg-raised pr-1 pl-2.5 text-xs"
            >
              <Link
                className="flex min-w-0 items-center gap-1.5 font-medium text-foreground transition-colors hover:text-brand"
                href={`/?startDate=${encodeURIComponent(preset.startDate)}&endDate=${encodeURIComponent(preset.endDate)}`}
              >
                <span className="truncate">{preset.name}</span>
                <span className="hidden font-mono text-[11px] text-faint sm:inline">
                  {preset.startDate}–{preset.endDate}
                </span>
              </Link>
              <button
                type="button"
                className="inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-surface hover:text-foreground"
                aria-label={`Delete preset ${preset.name}`}
                onClick={() => persist(presets.filter((p) => p !== preset))}
              >
                <X className="size-3" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
