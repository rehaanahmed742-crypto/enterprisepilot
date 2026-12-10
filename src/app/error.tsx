"use client";

import * as React from "react";
import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";

export default function ErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  React.useEffect(() => {
    console.error("[ui:error-boundary]", error.digest ?? "no-digest", error.message);
  }, [error]);

  return (
    <div
      role="alert"
      className="mx-auto my-8 max-w-xl rounded-xl border border-negative-border bg-surface p-6 text-sm"
    >
      <div className="flex items-center gap-2 text-negative">
        <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
        <h1 className="font-semibold">Unable to render workspace view</h1>
      </div>
      <p className="mt-2 leading-relaxed text-muted-foreground">
        An unexpected rendering error occurred. Refresh or retry your request.
      </p>
      <Button type="button" variant="outline" size="sm" onClick={reset} className="mt-4">
        Try again
      </Button>
    </div>
  );
}
