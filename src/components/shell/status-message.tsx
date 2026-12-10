"use client";

import * as React from "react";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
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
          ? "flex flex-wrap items-center gap-3 rounded-lg border border-negative-border bg-negative-bg px-3.5 py-2.5 text-sm text-negative"
          : "flex flex-wrap items-center gap-3 rounded-lg border border-positive-border bg-positive-bg px-3.5 py-2.5 text-sm text-positive"
      }
    >
      {tone === "error" ? (
        <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
      ) : (
        <CheckCircle2 className="size-4 shrink-0" aria-hidden="true" />
      )}
      <p className="min-w-0 flex-1">{message}</p>
      {tone === "error" && onRetry ? (
        <Button type="button" variant="outline" size="sm" onClick={onRetry}>
          Retry
        </Button>
      ) : null}
    </div>
  );
}
