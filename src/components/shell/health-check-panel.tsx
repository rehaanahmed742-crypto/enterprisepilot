"use client";

import * as React from "react";
import { Activity, AlertTriangle, CheckCircle2 } from "lucide-react";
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
    <div className="flex flex-col gap-2.5 rounded-xl border border-border bg-raised/70 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
        <Activity className="size-3.5 shrink-0 text-brand" aria-hidden="true" />
        <span className="text-xs font-medium text-foreground">
          Application Liveness Check
        </span>
        <span className="hidden text-faint sm:inline" aria-hidden="true">
          ·
        </span>
        <span className="text-xs text-muted-foreground">
          Verifies server availability at{" "}
          <code className="font-mono text-foreground">/api/health</code> without claiming
          database readiness.
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-2.5 sm:shrink-0">
        {state.status === "ok" && (
          <p
            role="status"
            className="inline-flex items-center gap-1.5 rounded-full border border-positive-border bg-positive-bg px-2.5 py-0.5 text-xs font-medium text-positive"
          >
            <CheckCircle2 className="size-3.5 shrink-0" aria-hidden="true" />
            <span>
              Liveness OK: status={state.payload.status}, service={state.payload.service},
              mode={state.payload.mode}
            </span>
          </p>
        )}

        {state.status === "error" && (
          <p
            role="alert"
            className="inline-flex items-center gap-1.5 rounded-full border border-negative-border bg-negative-bg px-2.5 py-0.5 text-xs font-medium text-negative"
          >
            <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
            <span>{state.message}</span>
          </p>
        )}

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
    </div>
  );
}
