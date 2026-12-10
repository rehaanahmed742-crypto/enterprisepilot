"use client";

import { Button } from "@/components/ui/button";

export function StatusMessage({
  tone,
  message,
  onRetry,
}: {
  tone: "error" | "success";
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      aria-live={tone === "error" ? "assertive" : "polite"}
      className={
        tone === "error"
          ? "flex flex-wrap items-center gap-3 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
          : "rounded-lg border border-border bg-muted/50 p-3 text-sm text-foreground"
      }
    >
      <p className="min-w-0 flex-1">{message}</p>
      {tone === "error" && onRetry ? (
        <Button type="button" variant="outline" size="sm" onClick={onRetry}>
          Retry
        </Button>
      ) : null}
    </div>
  );
}
