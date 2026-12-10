"use client";

import * as React from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";

const PRESETS_KEY = "enterprisepilot.reportPresets.v1";

interface ReportPreset {
  name: string;
  startDate: string;
  endDate: string;
}

function parsePresets(raw: string | null): ReportPreset[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (p): p is ReportPreset =>
        typeof p === "object" &&
        p !== null &&
        typeof (p as ReportPreset).name === "string" &&
        typeof (p as ReportPreset).startDate === "string" &&
        typeof (p as ReportPreset).endDate === "string",
    );
  } catch {
    return [];
  }
}

/** Per-viewer saved report date presets, browser-local only. */
export function SavedReports({
  startDate,
  endDate,
}: {
  startDate: string;
  endDate: string;
}) {
  // Presets are browser-local; read them once on mount (SSR-safe lazy init).
  const [presets, setPresets] = React.useState<ReportPreset[]>(() =>
    typeof window === "undefined"
      ? []
      : parsePresets(window.localStorage.getItem(PRESETS_KEY)),
  );
  const [name, setName] = React.useState("");

  function persist(next: ReportPreset[]) {
    setPresets(next);
    try {
      window.localStorage.setItem(PRESETS_KEY, JSON.stringify(next));
    } catch {
      // Storage unavailable (private mode); preset still shows for this visit.
    }
  }

  function save() {
    const trimmed = name.trim();
    if (!trimmed) return;
    persist([...presets, { name: trimmed, startDate, endDate }].slice(-10));
    setName("");
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-end gap-2">
        <label className="space-y-1 text-sm">
          Preset name
          <input
            className="flex h-11 sm:h-9 w-full min-w-0 rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
            value={name}
            maxLength={40}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Last quarter"
          />
        </label>
        <Button type="button" variant="outline" onClick={save} disabled={!name.trim()}>
          Save current range
        </Button>
      </div>
      {presets.length > 0 && (
        <ul className="flex flex-wrap gap-2 text-sm">
          {presets.map((preset) => (
            <li
              key={`${preset.name}-${preset.startDate}-${preset.endDate}`}
              className="inline-flex items-center gap-1 rounded-md border px-2 py-1"
            >
              <Link
                className="text-primary underline"
                href={`/?startDate=${encodeURIComponent(preset.startDate)}&endDate=${encodeURIComponent(preset.endDate)}`}
              >
                {preset.name} ({preset.startDate} to {preset.endDate})
              </Link>
              <button
                type="button"
                className="text-muted-foreground underline"
                aria-label={`Delete preset ${preset.name}`}
                onClick={() => persist(presets.filter((p) => p !== preset))}
              >
                Delete
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
