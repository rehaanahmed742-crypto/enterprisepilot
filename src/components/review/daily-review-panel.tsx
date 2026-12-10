"use client";

import { useState, useTransition } from "react";
import { CheckCircle2 } from "lucide-react";
import { runDailyReviewAction, type DailyReviewResult } from "@/app/actions/review";
import { StatusMessage } from "@/components/shell/status-message";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

function formatReviewedOn(iso: string, timeZone: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone,
      dateStyle: "medium",
      timeStyle: "medium",
    }).format(date);
  } catch {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: "UTC",
      dateStyle: "medium",
      timeStyle: "medium",
    }).format(date);
  }
}

export function DailyReviewPanel({
  timezone = "UTC",
}: {
  timezone?: string;
} = {}) {
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<DailyReviewResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  function run() {
    setError(null);
    setResult(null);
    startTransition(async () => {
      const response = await runDailyReviewAction();
      if (response.ok) setResult(response.data);
      else setError(`${response.error.code}: ${response.error.message}`);
    });
  }

  return (
    <Card className="min-w-0">
      <CardHeader className="border-b border-rule">
        <CardTitle role="heading" aria-level={2}>
          Manual daily review
        </CardTitle>
        <CardDescription>
          Produces a dated summary from verified inventory and report data. No scheduled
          job is used; nothing is executed or approved automatically.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Button type="button" onClick={run} disabled={pending}>
            {pending ? "Preparing review…" : "Run daily review"}
          </Button>
          <span className="text-xs text-faint">
            7-day sales window · Live stock &amp; pending queues
          </span>
        </div>

        {error ? <StatusMessage tone="error" message={error} onRetry={run} /> : null}

        {!result && !error ? (
          <div className="rounded-xl border border-dashed border-border bg-raised/40 px-4 py-8 text-center text-sm text-muted-foreground">
            Run a manual review to inspect the dated operational summary, stock
            exceptions, and pending queue counts.
          </div>
        ) : null}

        {result ? (
          <div className="space-y-4" aria-live="polite">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={result.mode === "live" ? "info" : "secondary"}>
                {result.mode === "mock"
                  ? "Verified reports · AI explanation unavailable"
                  : "Live model output"}
              </Badge>
              <Badge variant="outline" className="font-mono ep-tabular">
                {formatReviewedOn(result.reviewedOn, timezone)}
              </Badge>
              <Badge variant="outline" className="ep-tabular">
                Evidence: {result.evidenceCount}
              </Badge>
            </div>

            <div className="space-y-1.5 rounded-xl border border-border bg-raised/50 p-4">
              <p className="text-xs font-medium text-muted-foreground">Dated summary</p>
              <p className="text-sm leading-relaxed break-words whitespace-pre-wrap text-foreground">
                {result.summary}
              </p>
            </div>

            <section className="space-y-3 rounded-xl border border-border bg-surface p-4">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-semibold text-foreground">Exceptions</p>
                <Badge
                  variant={result.exceptions.length > 0 ? "warning" : "positive"}
                  className="ep-tabular"
                >
                  {result.exceptions.length > 0
                    ? `${result.exceptions.length} flagged`
                    : "0 exceptions"}
                </Badge>
              </div>

              {result.exceptions.length > 0 ? (
                <ul className="divide-y divide-warning-border/60 rounded-lg border border-warning-border bg-warning-bg/50 text-sm">
                  {result.exceptions.map((item, index) => (
                    <li
                      key={`${index}-${item}`}
                      className="flex items-start gap-2.5 px-3.5 py-2.5 text-foreground"
                    >
                      <span
                        aria-hidden="true"
                        className="mt-1.5 size-2 shrink-0 rounded-full bg-warning"
                      />
                      <span className="min-w-0 flex-1 leading-relaxed break-words">
                        {item}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="flex items-center gap-2.5 rounded-lg border border-positive-border bg-positive-bg px-3.5 py-2.5 text-sm text-positive">
                  <CheckCircle2 className="size-4 shrink-0" aria-hidden="true" />
                  <span>No exceptions found in the reports included above.</span>
                </div>
              )}
            </section>

            {result.missingData.length > 0 ? (
              <div className="space-y-1.5 rounded-lg border border-warning-border bg-warning-bg px-3.5 py-3 text-sm text-warning">
                <p className="text-xs font-semibold">Missing data</p>
                <p className="leading-relaxed break-words">
                  {result.missingData.join("; ")}
                </p>
              </div>
            ) : null}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
