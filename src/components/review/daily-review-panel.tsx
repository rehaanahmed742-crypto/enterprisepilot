"use client";

import { useState, useTransition } from "react";
import { runDailyReviewAction, type DailyReviewResult } from "@/app/actions/review";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

export function DailyReviewPanel() {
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
    <Card>
      <CardHeader>
        <CardTitle>Manual daily review</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          Produces a dated summary from verified inventory and report data. No scheduled
          job is used; nothing is executed or approved automatically.
        </p>
        <Button type="button" onClick={run} disabled={pending}>
          {pending ? "Preparing review…" : "Run daily review"}
        </Button>
        {error ? <p role="alert">{error}</p> : null}
        {result ? (
          <div className="space-y-3" aria-live="polite">
            <p className="text-xs text-muted-foreground">
              {result.mode === "mock"
                ? "Verified reports · AI explanation unavailable"
                : "Live model output"}{" "}
              · {new Date(result.reviewedOn).toISOString()}
            </p>
            <p>{result.summary}</p>
            {result.exceptions.length > 0 ? (
              <ul className="list-disc pl-5 text-sm">
                {result.exceptions.map((item, index) => (
                  <li key={`${index}-${item}`}>{item}</li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">
                No exceptions found in the reports included above.
              </p>
            )}
            {result.missingData.length > 0 ? (
              <p className="text-sm">Missing data: {result.missingData.join("; ")}</p>
            ) : null}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
