"use client";

import * as React from "react";
import { Activity, CheckCircle2, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";

type HealthState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ok"; payload: { status: string; service: string; mode: string } }
  | { status: "error"; message: string };

export function HealthCheckPanel() {
  const [state, setState] = React.useState<HealthState>({ status: "idle" });

  async function runCheck() {
    setState({ status: "loading" });
    try {
      const response = await fetch("/api/health", { cache: "no-store" });
      if (!response.ok) {
        setState({
          status: "error",
          message: `Health endpoint returned HTTP ${response.status}.`,
        });
        return;
      }
      const data = (await response.json()) as {
        status: string;
        service: string;
        mode: string;
      };
      setState({ status: "ok", payload: data });
    } catch {
      setState({
        status: "error",
        message: "Unable to reach /api/health from the browser.",
      });
    }
  }

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0 space-y-1">
        <div className="flex items-center gap-2">
          <Activity className="size-4 text-primary" aria-hidden="true" />
          <p className="text-sm font-medium text-foreground">
            Application Liveness Check
          </p>
        </div>
        <p className="text-xs text-muted-foreground">
          Verifies Next.js server availability at{" "}
          <code className="font-mono text-foreground">/api/health</code> without claiming
          database readiness or exposing environment details.
        </p>

        {state.status === "ok" && (
          <p
            role="status"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-800"
          >
            <CheckCircle2 className="size-3.5" aria-hidden="true" />
            <span>
              Liveness OK: status={state.payload.status}, service={state.payload.service},
              mode={state.payload.mode}
            </span>
          </p>
        )}

        {state.status === "error" && (
          <p
            role="alert"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-destructive"
          >
            <AlertTriangle className="size-3.5" aria-hidden="true" />
            <span>{state.message}</span>
          </p>
        )}
      </div>

      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={runCheck}
        disabled={state.status === "loading"}
      >
        {state.status === "loading" ? "Checking..." : "Check /api/health"}
      </Button>
    </div>
  );
}
