"use client";

import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";

export default function ErrorPage({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div
      role="alert"
      className="mx-auto my-8 max-w-xl rounded-lg border border-destructive/30 bg-card p-6 text-sm"
    >
      <div className="flex items-center gap-2 text-destructive">
        <AlertTriangle className="size-4" aria-hidden="true" />
        <h1 className="font-semibold">Unable to render workspace view</h1>
      </div>
      <p className="mt-2 text-muted-foreground">
        An unexpected rendering error occurred. Refresh or retry your request.
      </p>
      <Button type="button" variant="outline" size="sm" onClick={reset} className="mt-4">
        Try again
      </Button>
    </div>
  );
}
