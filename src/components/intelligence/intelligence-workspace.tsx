"use client";

import { useState, useTransition, type FormEvent } from "react";
import Link from "next/link";
import { askAgentAction, type AskAgentResult } from "@/app/actions/intelligence";
import { StatusMessage } from "@/components/shell/status-message";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { AgentName } from "@/lib/ai/types";
import { isOrgWideRole } from "@/lib/auth/permissions";
import { cn } from "@/lib/utils";
import type { UserRole } from "@/types/database";

export interface IntelligenceWorkspaceProps {
  branches: ReadonlyArray<{ id: string; label: string }>;
  role: UserRole;
}

const AGENT_OPTIONS: ReadonlyArray<{
  value: AgentName;
  label: string;
  scopeSummary: string;
}> = [
  {
    value: "inventory",
    label: "Inventory Analyst",
    scopeSummary:
      "Inspects current stock balances and reorder-threshold alerts across authorized branches.",
  },
  {
    value: "procurement",
    label: "Procurement Analyst",
    scopeSummary:
      "Reviews stock coverage alongside pending purchase orders and inter-branch transfers.",
  },
  {
    value: "sales_intelligence",
    label: "Sales Intelligence",
    scopeSummary:
      "Summarizes gross sales, returns, net sales totals, and top-selling products.",
  },
  {
    value: "coordinator",
    label: "Coordinator",
    scopeSummary:
      "Synthesizes inventory levels, sales reports, and pending queues into a single answer.",
  },
];

export function IntelligenceWorkspace({ branches, role }: IntelligenceWorkspaceProps) {
  const orgWide = isOrgWideRole(role);
  const [agent, setAgent] = useState<AgentName>("coordinator");
  const [branchId, setBranchId] = useState(() =>
    orgWide ? "" : (branches[0]?.id ?? ""),
  );
  const [question, setQuestion] = useState("");
  const [result, setResult] = useState<AskAgentResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function submitAsk() {
    setError(null);
    setResult(null);
    startTransition(async () => {
      const response = await askAgentAction({
        agent,
        question,
        branchId: branchId || null,
      });
      if (response.ok) setResult(response.data);
      else setError(`${response.error.code}: ${response.error.message}`);
    });
  }

  function ask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    submitAsk();
  }

  const degraded = result?.provider === "degraded";

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
      <Card className="min-w-0">
        <CardHeader className="border-b border-rule">
          <CardTitle role="heading" aria-level={2}>
            Bounded agent Q&amp;A
          </CardTitle>
          <CardDescription>
            Numbers come from deterministic reports; the model only explains them.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <form onSubmit={ask} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="min-w-0 space-y-1.5">
                <Label htmlFor="intelligence-agent">Agent</Label>
                <Select
                  id="intelligence-agent"
                  value={agent}
                  onChange={(event) => setAgent(event.target.value as AgentName)}
                >
                  {AGENT_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </Select>
              </div>
              <div className="min-w-0 space-y-1.5">
                <Label htmlFor="intelligence-branch-scope">Branch Scope</Label>
                <Select
                  id="intelligence-branch-scope"
                  value={branchId}
                  onChange={(event) => setBranchId(event.target.value)}
                >
                  {orgWide ? <option value="">All authorized branches</option> : null}
                  {branches.map((branch) => (
                    <option key={branch.id} value={branch.id}>
                      {branch.label}
                    </option>
                  ))}
                </Select>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="intelligence-question">Question</Label>
              <Textarea
                id="intelligence-question"
                className="min-h-24 resize-y"
                rows={4}
                maxLength={2000}
                required
                value={question}
                onChange={(event) => setQuestion(event.target.value)}
                placeholder="Ask about authorized stock, sales reports, or pending operations…"
              />
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <Button type="submit" disabled={pending || question.trim().length === 0}>
                {pending ? "Asking…" : "Ask Agent"}
              </Button>
              <Link
                href="/approvals"
                className={cn(buttonVariants({ variant: "outline" }))}
              >
                Open Approvals Queue
              </Link>
            </div>
          </form>

          {error ? (
            <StatusMessage tone="error" message={error} onRetry={submitAsk} />
          ) : null}

          {result ? (
            <div
              role="status"
              aria-live="polite"
              className="space-y-4 rounded-xl border border-border bg-raised/50 p-4 sm:p-5"
            >
              {degraded ? (
                <p className="rounded-lg border border-warning-border bg-warning-bg px-3.5 py-2.5 text-xs font-medium text-warning">
                  Provider unavailable — degraded response. Core business operations are
                  unaffected.
                </p>
              ) : null}

              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={degraded ? "warning" : "info"}>
                  {degraded ? "Degraded fallback" : `Mode: ${result.mode}`}
                </Badge>
                <Badge variant="outline" className="font-mono">
                  Provider: {result.provider}
                </Badge>
                <Badge variant="outline" className="ep-tabular">
                  Latency: {result.durationMs} ms
                </Badge>
                <Badge variant="outline" className="ep-tabular">
                  Tool calls: {result.toolCalls.length}
                </Badge>
                {result.degradedReason ? (
                  <Badge variant="warning">{result.degradedReason}</Badge>
                ) : null}
              </div>

              <div className="rounded-lg border border-border bg-surface p-4">
                <p className="mb-1.5 text-xs font-medium text-muted-foreground">Answer</p>
                <p className="text-sm leading-relaxed break-words whitespace-pre-wrap text-foreground">
                  {result.answer}
                </p>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <section className="min-w-0 space-y-2.5 rounded-lg border border-border bg-surface p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-semibold text-foreground">
                      Evidence references
                    </p>
                    <Badge variant="secondary" className="ep-tabular">
                      {result.evidence.length}
                    </Badge>
                  </div>
                  {result.evidence.length > 0 ? (
                    <ul className="divide-y divide-rule text-xs">
                      {result.evidence.map((ref, index) => (
                        <li
                          key={`${ref.sourceType}-${ref.sourceId}-${index}`}
                          className="space-y-1 py-2 first:pt-0 last:pb-0"
                        >
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-medium text-brand">
                              {ref.sourceType}
                            </span>
                            <span className="font-mono break-all text-muted-foreground">
                              {ref.sourceId}
                            </span>
                          </div>
                          <p className="leading-relaxed break-words text-foreground">
                            {ref.summary}
                          </p>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      No evidence references returned.
                    </p>
                  )}
                </section>

                <section className="min-w-0 space-y-2.5 rounded-lg border border-border bg-surface p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-semibold text-foreground">
                      Missing data disclosures
                    </p>
                    <Badge
                      variant={result.missingData.length > 0 ? "warning" : "secondary"}
                      className="ep-tabular"
                    >
                      {result.missingData.length}
                    </Badge>
                  </div>
                  {result.missingData.length > 0 ? (
                    <ul className="divide-y divide-rule text-xs">
                      {result.missingData.map((item, index) => (
                        <li
                          key={`${index}-${item}`}
                          className="py-2 leading-relaxed break-words text-warning first:pt-0 last:pb-0"
                        >
                          {item}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      No missing-data disclosures.
                    </p>
                  )}
                </section>
              </div>
            </div>
          ) : null}
        </CardContent>
      </Card>

      <aside className="min-w-0">
        <Card>
          <CardHeader className="border-b border-rule">
            <CardTitle>Agent Scope &amp; Guardrails</CardTitle>
            <CardDescription>
              Read-only analysts grounded in verified workspace reports.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="divide-y divide-rule">
              {AGENT_OPTIONS.map((option) => {
                const selected = agent === option.value;
                return (
                  <div
                    key={option.value}
                    className="space-y-1 py-2.5 first:pt-0 last:pb-0"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-medium text-foreground">
                        {option.label}
                      </span>
                      {selected ? <Badge variant="info">Selected</Badge> : null}
                    </div>
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      {option.scopeSummary}
                    </p>
                  </div>
                );
              })}
            </div>

            <div className="space-y-2 rounded-lg border border-border bg-raised p-3.5">
              <p className="text-xs font-semibold text-foreground">
                Verified report grounding
              </p>
              <ul className="space-y-1.5 text-xs leading-relaxed text-muted-foreground">
                <li>
                  All metrics come directly from verified ledger and report queries.
                </li>
                <li>Role and branch boundaries are enforced server-side per request.</li>
                <li>
                  Q&amp;A is strictly read-only; operational proposals are reviewed in{" "}
                  <Link href="/approvals" className="font-medium text-brand underline">
                    Approvals
                  </Link>
                  .
                </li>
              </ul>
            </div>
          </CardContent>
        </Card>
      </aside>
    </div>
  );
}
