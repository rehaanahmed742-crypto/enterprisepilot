"use client";

import { useState, useTransition, type FormEvent } from "react";
import { askAgentAction, type AskAgentResult } from "@/app/actions/intelligence";
import { isOrgWideRole } from "@/lib/auth/permissions";
import type { AgentName } from "@/lib/ai/types";
import type { UserRole } from "@/types/database";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { StatusMessage } from "@/components/shell/status-message";

export interface IntelligenceWorkspaceProps {
  branches: ReadonlyArray<{ id: string; label: string }>;
  role: UserRole;
}

const AGENT_OPTIONS: ReadonlyArray<{ value: AgentName; label: string }> = [
  { value: "inventory", label: "Inventory Analyst" },
  { value: "procurement", label: "Procurement Analyst" },
  { value: "sales_intelligence", label: "Sales Intelligence" },
  { value: "coordinator", label: "Coordinator" },
];

const FIELD_CLASS =
  "flex h-11 sm:h-9 w-full min-w-0 rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50";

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
    <Card>
      <CardHeader>
        <CardTitle role="heading" aria-level={2}>
          Bounded agent Q&A
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          Numbers come from deterministic reports; the model only explains them.
        </p>

        <form onSubmit={ask} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="intelligence-agent">Agent</Label>
              <select
                id="intelligence-agent"
                className={FIELD_CLASS}
                value={agent}
                onChange={(event) => setAgent(event.target.value as AgentName)}
              >
                {AGENT_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="intelligence-branch-scope">Branch Scope</Label>
              <select
                id="intelligence-branch-scope"
                className={FIELD_CLASS}
                value={branchId}
                onChange={(event) => setBranchId(event.target.value)}
              >
                {orgWide ? <option value="">All authorized branches</option> : null}
                {branches.map((branch) => (
                  <option key={branch.id} value={branch.id}>
                    {branch.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="intelligence-question">Question</Label>
            <textarea
              id="intelligence-question"
              className={`${FIELD_CLASS} min-h-24 resize-y py-2`}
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
            <Button
              type="button"
              variant="outline"
              disabled
              aria-describedby="proposal-stage-note"
            >
              Generate Proposal (Stage 12)
            </Button>
            <span id="proposal-stage-note" className="text-xs text-muted-foreground">
              Proposal generation is not available in this stage; no proposal is created
              here.
            </span>
          </div>
        </form>

        {error ? (
          <StatusMessage tone="error" message={error} onRetry={submitAsk} />
        ) : null}

        {result ? (
          <div
            role="status"
            aria-live="polite"
            className="space-y-3 rounded-lg border border-border p-4"
          >
            <p className="text-xs text-muted-foreground">
              {degraded
                ? "Provider unavailable — degraded response. Core business operations are unaffected."
                : `Provider mode: ${result.mode}`}{" "}
              · Provider: {result.provider} · {result.durationMs} ms ·{" "}
              {result.toolCalls.length} tool call(s)
              {result.degradedReason ? ` · ${result.degradedReason}` : ""}
            </p>
            <p className="whitespace-pre-wrap">{result.answer}</p>

            <div>
              <p className="text-sm font-medium">Evidence references</p>
              {result.evidence.length > 0 ? (
                <ul className="list-disc pl-5 text-sm">
                  {result.evidence.map((ref, index) => (
                    <li key={`${ref.sourceType}-${ref.sourceId}-${index}`}>
                      {ref.sourceType} · {ref.sourceId} — {ref.summary}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">
                  No evidence references returned.
                </p>
              )}
            </div>

            <div>
              <p className="text-sm font-medium">Missing data disclosures</p>
              {result.missingData.length > 0 ? (
                <ul className="list-disc pl-5 text-sm">
                  {result.missingData.map((item, index) => (
                    <li key={`${index}-${item}`}>{item}</li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">
                  No missing-data disclosures.
                </p>
              )}
            </div>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
