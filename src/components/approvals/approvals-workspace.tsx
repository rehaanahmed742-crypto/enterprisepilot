"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import {
  CheckCircle2,
  ClipboardCheck,
  FileJson,
  ShieldAlert,
  SquarePen,
  TimerOff,
  TriangleAlert,
  XCircle,
  Zap,
} from "lucide-react";
import {
  createProposalAction,
  editProposalAction,
  executeProposalAction,
  expireStaleProposalsAction,
  reviewProposalAction,
} from "@/app/actions/proposals";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  canEditProposalStatus,
  type ProposalView,
  type ProposalsWorkspaceData,
} from "@/lib/services/proposals";
import { cn } from "@/lib/utils";
import {
  PROPOSAL_STATUSES,
  type ActionResult,
  type BranchSummary,
  type ProposalStatus,
  type ProposalType,
} from "@/types/database";

export interface ApprovalsWorkspaceProps {
  workspace: ProposalsWorkspaceData;
  branches: BranchSummary[];
  canActTransfer: boolean;
  canActPo: boolean;
  initialExecutionIdempotencyKey: string;
  statusFilter: ProposalStatus | "ALL";
}

type Feedback = { type: "ok" | "error"; text: string } | null;

const PROPOSAL_TYPE_LABELS: Record<ProposalType, string> = {
  TRANSFER_PROPOSAL: "Transfer Proposal",
  INTERNAL_PO_PROPOSAL: "Internal PO Proposal",
};

const STATUS_TONES: Record<ProposalStatus, string> = {
  PENDING_REVIEW:
    "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  APPROVED:
    "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  REJECTED: "border-destructive/40 bg-destructive/10 text-destructive",
  EXPIRED: "border-border bg-muted text-muted-foreground",
  EXECUTED:
    "border-emerald-600/50 bg-emerald-600/15 text-emerald-800 dark:text-emerald-200",
  EXECUTION_FAILED: "border-destructive/50 bg-destructive/15 text-destructive",
};

function generateIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `ep-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

function feedbackFromResult(
  result: ActionResult<{ proposalId: string; status: ProposalStatus }>,
  successLabel: string,
): Feedback {
  if (!result.ok) return { type: "error", text: result.error.message };
  return {
    type: "ok",
    text: `${successLabel} ${result.data.proposalId.slice(0, 8)}… (status ${result.data.status}).`,
  };
}

function shortHash(hash: string): string {
  return hash.length > 12 ? `${hash.slice(0, 12)}…` : hash;
}

function defaultPayloadTemplate(
  proposalType: ProposalType,
  targetBranchId: string,
  sourceBranchId: string,
): string {
  if (proposalType === "TRANSFER_PROPOSAL") {
    return JSON.stringify(
      {
        type: "TRANSFER_PROPOSAL",
        targetBranchId,
        sourceBranchId,
        lines: [{ productId: "<product-uuid>", quantity: 1 }],
        rationale: "Explain why this transfer is needed.",
        evidence: [],
      },
      null,
      2,
    );
  }
  return JSON.stringify(
    {
      type: "INTERNAL_PO_PROPOSAL",
      targetBranchId,
      supplierId: "<supplier-uuid>",
      lines: [{ productId: "<product-uuid>", quantity: 1, unitCostMinor: 100 }],
      rationale: "Explain why this purchase order is needed.",
      evidence: [],
    },
    null,
    2,
  );
}

function ProposalCard({
  proposal,
  onFeedback,
  initialExecutionIdempotencyKey,
}: {
  proposal: ProposalView;
  onFeedback: (feedback: Feedback) => void;
  initialExecutionIdempotencyKey: string;
}) {
  const router = useRouter();
  const [isPending, startTransition] = React.useTransition();
  const [isEditing, setIsEditing] = React.useState(false);
  const [editPayload, setEditPayload] = React.useState(() =>
    JSON.stringify(proposal.payload, null, 2),
  );
  const [editRationale, setEditRationale] = React.useState(proposal.rationale);
  const [rejectionReason, setRejectionReason] = React.useState("");
  const [executionKey, setExecutionKey] = React.useState(initialExecutionIdempotencyKey);

  const editable = proposal.permissions.canEdit && canEditProposalStatus(proposal.status);

  function handleReview(decision: boolean) {
    onFeedback(null);
    startTransition(async () => {
      const result = await reviewProposalAction({
        proposalId: proposal.id,
        version: proposal.version,
        payloadHash: proposal.payloadHash,
        decision,
        reason: decision ? undefined : rejectionReason,
      });
      onFeedback(
        feedbackFromResult(result, decision ? "Approved proposal" : "Rejected proposal"),
      );
      if (result.ok) {
        setRejectionReason("");
        router.refresh();
      }
    });
  }

  function handleExecute() {
    onFeedback(null);
    startTransition(async () => {
      const key = executionKey.trim() || generateIdempotencyKey();
      const result = await executeProposalAction({
        proposalId: proposal.id,
        version: proposal.version,
        payloadHash: proposal.payloadHash,
        idempotencyKey: key,
      });
      onFeedback(feedbackFromResult(result, "Executed proposal"));
      if (result.ok) {
        setExecutionKey(generateIdempotencyKey());
        router.refresh();
      }
    });
  }

  function handleSaveEdit() {
    onFeedback(null);
    let payload: unknown;
    try {
      payload = JSON.parse(editPayload);
    } catch {
      onFeedback({ type: "error", text: "Edited payload is not valid JSON." });
      return;
    }
    startTransition(async () => {
      const result = await editProposalAction({
        proposalId: proposal.id,
        expectedVersion: proposal.version,
        payload,
        rationale: editRationale,
      });
      onFeedback(feedbackFromResult(result, "Saved proposal edit"));
      if (result.ok) {
        setIsEditing(false);
        router.refresh();
      }
    });
  }

  const latestExecution = proposal.executions[0] ?? null;

  return (
    <article
      data-testid="proposal-card"
      className="space-y-3 rounded-lg border border-border bg-card p-4 text-sm shadow-sm"
    >
      <header className="flex flex-wrap items-center gap-2">
        <Badge variant="outline">{PROPOSAL_TYPE_LABELS[proposal.proposalType]}</Badge>
        <span
          className={cn(
            "rounded border px-2 py-0.5 text-xs font-medium",
            STATUS_TONES[proposal.status],
          )}
        >
          {proposal.status}
        </span>
        <span className="font-mono text-xs text-muted-foreground">
          #{proposal.id.slice(0, 8)} · v{proposal.version} ·{" "}
          {shortHash(proposal.payloadHash)}
        </span>
        <span className="text-xs text-muted-foreground">
          Target {proposal.targetBranchCode}
          {proposal.sourceBranchCode ? ` · Source ${proposal.sourceBranchCode}` : ""}
        </span>
        <span className="ml-auto text-xs text-muted-foreground">
          Expires {new Date(proposal.expiresAt).toLocaleString()}
        </span>
      </header>

      <p className="text-muted-foreground">{proposal.rationale}</p>

      <details className="rounded border border-border/70 bg-muted/40 p-2">
        <summary className="cursor-pointer text-xs font-medium">
          <FileJson className="mr-1 inline size-3.5" aria-hidden="true" />
          Payload v{proposal.version}
        </summary>
        <pre className="mt-2 max-h-64 overflow-auto text-xs">
          {JSON.stringify(proposal.payload, null, 2)}
        </pre>
      </details>

      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span>Requested by {proposal.requestedByLabel}</span>
        {proposal.approvedByLabel ? (
          <span>Approved by {proposal.approvedByLabel}</span>
        ) : null}
        {proposal.rejectionReason ? (
          <span className="text-destructive">Rejected: {proposal.rejectionReason}</span>
        ) : null}
        {proposal.failureReason ? (
          <span className="text-destructive">
            Execution failed: {proposal.failureReason}
          </span>
        ) : null}
      </div>

      {proposal.approvals.length > 0 || proposal.executions.length > 0 ? (
        <ul className="space-y-1 text-xs text-muted-foreground">
          {proposal.approvals.map((approval) => (
            <li key={approval.id}>
              {approval.decision} v{approval.versionNumber} by {approval.decidedByLabel}
              {approval.reason ? ` — ${approval.reason}` : ""}
            </li>
          ))}
          {proposal.executions.map((execution) => (
            <li key={execution.id}>
              Execution {execution.status} v{execution.versionNumber} by{" "}
              {execution.executedByLabel}
              {execution.createdDocumentType
                ? ` → ${execution.createdDocumentType} ${execution.createdDocumentId?.slice(0, 8) ?? ""}`
                : ""}
              {execution.failureReason ? ` — ${execution.failureReason}` : ""}
            </li>
          ))}
        </ul>
      ) : null}

      {proposal.permissions.approveBlockedBySelfApproval ? (
        <p className="flex items-center gap-1.5 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-xs text-amber-700 dark:text-amber-300">
          <ShieldAlert className="size-3.5 shrink-0" aria-hidden="true" />
          Four-eyes rule: the requester or last editor cannot approve this proposal.
        </p>
      ) : null}

      {proposal.permissions.canReview ? (
        <div className="flex flex-wrap items-end gap-2">
          {proposal.permissions.canApprove ? (
            <Button size="sm" disabled={isPending} onClick={() => handleReview(true)}>
              <CheckCircle2 className="mr-1 size-3.5" aria-hidden="true" />
              Approve Proposal
            </Button>
          ) : null}
          {proposal.permissions.canReject ? (
            <>
              <div className="min-w-56 flex-1 space-y-1">
                <Label htmlFor={`reject-${proposal.id}`}>Rejection Reason</Label>
                <Input
                  id={`reject-${proposal.id}`}
                  value={rejectionReason}
                  onChange={(e) => setRejectionReason(e.target.value)}
                  placeholder="Why is this proposal being rejected?"
                />
              </div>
              <Button
                size="sm"
                variant="destructive"
                disabled={isPending || rejectionReason.trim().length === 0}
                onClick={() => handleReview(false)}
              >
                <XCircle className="mr-1 size-3.5" aria-hidden="true" />
                Reject Proposal
              </Button>
            </>
          ) : null}
        </div>
      ) : null}

      {proposal.permissions.canExecute ? (
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-56 flex-1 space-y-1">
            <Label htmlFor={`execute-key-${proposal.id}`}>Idempotency Key</Label>
            <Input
              id={`execute-key-${proposal.id}`}
              value={executionKey}
              onChange={(e) => setExecutionKey(e.target.value)}
              className="font-mono text-xs"
            />
          </div>
          <Button size="sm" disabled={isPending} onClick={handleExecute}>
            <Zap className="mr-1 size-3.5" aria-hidden="true" />
            Execute Proposal
          </Button>
        </div>
      ) : null}

      {latestExecution?.status === "SUCCEEDED" ? (
        <p className="text-xs text-emerald-700 dark:text-emerald-300">
          Executed successfully: {latestExecution.createdDocumentType}{" "}
          {latestExecution.createdDocumentId?.slice(0, 8)}…
        </p>
      ) : null}

      {editable ? (
        <div className="space-y-2 rounded border border-border/70 p-2">
          <button
            type="button"
            className="flex items-center gap-1 text-xs font-medium underline-offset-2 hover:underline"
            onClick={() => setIsEditing((prev) => !prev)}
          >
            <SquarePen className="size-3.5" aria-hidden="true" />
            {isEditing ? "Hide edit form" : "Edit proposal"}
          </button>
          {isEditing ? (
            <div className="space-y-2">
              <div className="space-y-1">
                <Label htmlFor={`edit-payload-${proposal.id}`}>
                  Edited Payload (JSON)
                </Label>
                <textarea
                  id={`edit-payload-${proposal.id}`}
                  value={editPayload}
                  onChange={(e) => setEditPayload(e.target.value)}
                  rows={6}
                  className="w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor={`edit-rationale-${proposal.id}`}>Edit Rationale</Label>
                <Input
                  id={`edit-rationale-${proposal.id}`}
                  value={editRationale}
                  onChange={(e) => setEditRationale(e.target.value)}
                />
              </div>
              <Button size="sm" disabled={isPending} onClick={handleSaveEdit}>
                Save Proposal Edit
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

export function ApprovalsWorkspace({
  workspace,
  branches,
  canActTransfer,
  canActPo,
  initialExecutionIdempotencyKey,
  statusFilter,
}: ApprovalsWorkspaceProps) {
  const router = useRouter();
  const [isPending, startTransition] = React.useTransition();
  const [feedback, setFeedback] = React.useState<Feedback>(null);
  const [proposalType, setProposalType] =
    React.useState<ProposalType>("TRANSFER_PROPOSAL");
  const activeBranches = branches.filter((b) => b.isActive);
  const [targetBranchId, setTargetBranchId] = React.useState(activeBranches[0]?.id ?? "");
  const [sourceBranchId, setSourceBranchId] = React.useState(activeBranches[1]?.id ?? "");
  const [payloadText, setPayloadText] = React.useState("");
  const [rationale, setRationale] = React.useState("");
  const [evidenceText, setEvidenceText] = React.useState("");
  const [statusDraft, setStatusDraft] = React.useState<ProposalStatus | "ALL">(
    statusFilter,
  );

  const template = React.useMemo(
    () => defaultPayloadTemplate(proposalType, targetBranchId, sourceBranchId),
    [proposalType, targetBranchId, sourceBranchId],
  );

  function handleCreate() {
    setFeedback(null);
    let payload: unknown;
    try {
      payload = JSON.parse(payloadText.trim() || template);
    } catch {
      setFeedback({ type: "error", text: "Payload is not valid JSON." });
      return;
    }
    let evidence: unknown[] = [];
    if (evidenceText.trim()) {
      try {
        const parsed = JSON.parse(evidenceText);
        if (!Array.isArray(parsed)) throw new Error("not array");
        evidence = parsed;
      } catch {
        setFeedback({ type: "error", text: "Evidence must be a JSON array." });
        return;
      }
    }
    startTransition(async () => {
      const result = await createProposalAction({
        proposalType,
        targetBranchId,
        sourceBranchId: proposalType === "TRANSFER_PROPOSAL" ? sourceBranchId : null,
        payload,
        rationale,
        evidence,
      });
      if (!result.ok) {
        setFeedback({ type: "error", text: result.error.message });
        return;
      }
      setFeedback({
        type: "ok",
        text: `Created proposal ${result.data.proposalId.slice(0, 8)}… (status ${result.data.status}).`,
      });
      setPayloadText("");
      setRationale("");
      setEvidenceText("");
      router.refresh();
    });
  }

  function handleExpire() {
    setFeedback(null);
    startTransition(async () => {
      const result = await expireStaleProposalsAction();
      setFeedback(
        result.ok
          ? { type: "ok", text: `Expired stale proposals: ${result.data.expiredCount}.` }
          : { type: "error", text: result.error.message },
      );
      if (result.ok) router.refresh();
    });
  }

  function applyFilter() {
    const params = new URLSearchParams();
    if (statusDraft !== "ALL") params.set("status", statusDraft);
    router.push(`/approvals${params.size > 0 ? `?${params.toString()}` : ""}`);
  }

  const canCreate =
    (proposalType === "TRANSFER_PROPOSAL" && canActTransfer) ||
    (proposalType === "INTERNAL_PO_PROPOSAL" && canActPo);

  return (
    <div className="space-y-6">
      {feedback ? (
        <div
          role="status"
          className={
            feedback.type === "ok"
              ? "rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-700 dark:text-emerald-300"
              : "rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
          }
        >
          {feedback.text}
        </div>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <ClipboardCheck className="size-4" aria-hidden="true" />
            Create Proposal
          </CardTitle>
          <CardDescription>
            Proposals are versioned and hash-bound. Approval requires a different reviewer
            (four-eyes), and execution creates the internal document exactly once.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="proposal-type">Proposal Type</Label>
              <select
                id="proposal-type"
                value={proposalType}
                onChange={(e) => setProposalType(e.target.value as ProposalType)}
                className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
              >
                <option value="TRANSFER_PROPOSAL">Transfer Proposal</option>
                <option value="INTERNAL_PO_PROPOSAL">Internal PO Proposal</option>
              </select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="proposal-target-branch">Target Branch</Label>
              <select
                id="proposal-target-branch"
                value={targetBranchId}
                onChange={(e) => setTargetBranchId(e.target.value)}
                className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
              >
                {activeBranches.map((branch) => (
                  <option key={branch.id} value={branch.id}>
                    {branch.code} · {branch.name}
                  </option>
                ))}
              </select>
            </div>
            {proposalType === "TRANSFER_PROPOSAL" ? (
              <div className="space-y-1.5">
                <Label htmlFor="proposal-source-branch">Source Branch</Label>
                <select
                  id="proposal-source-branch"
                  value={sourceBranchId}
                  onChange={(e) => setSourceBranchId(e.target.value)}
                  className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
                >
                  {activeBranches.map((branch) => (
                    <option key={branch.id} value={branch.id}>
                      {branch.code} · {branch.name}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="proposal-payload">Payload (JSON)</Label>
            <textarea
              id="proposal-payload"
              value={payloadText}
              onChange={(e) => setPayloadText(e.target.value)}
              placeholder={template}
              rows={7}
              className="w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
            />
            <p className="text-xs text-muted-foreground">
              {payloadText.trim()
                ? "Using your JSON."
                : "Leaving it empty uses the template shown."}
            </p>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="proposal-rationale">Rationale</Label>
              <Input
                id="proposal-rationale"
                value={rationale}
                onChange={(e) => setRationale(e.target.value)}
                placeholder="Why does this proposal exist?"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="proposal-evidence">Evidence (JSON, optional)</Label>
              <Input
                id="proposal-evidence"
                value={evidenceText}
                onChange={(e) => setEvidenceText(e.target.value)}
                placeholder='[{"kind":"report","ref":"..."}]'
              />
            </div>
          </div>

          <Button
            disabled={isPending || !canCreate || !targetBranchId}
            onClick={handleCreate}
          >
            Create Proposal
          </Button>
        </CardContent>
      </Card>

      <section aria-label="Proposal Queue" className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold tracking-tight">Proposal Queue</h2>
            <p className="text-xs text-muted-foreground">
              {workspace.totalCount} proposal(s) · page {workspace.page} of{" "}
              {workspace.totalPages}
            </p>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <div className="space-y-1">
              <Label htmlFor="proposal-status-filter">Status Filter</Label>
              <select
                id="proposal-status-filter"
                value={statusDraft}
                onChange={(e) => setStatusDraft(e.target.value as ProposalStatus | "ALL")}
                className="h-9 rounded-md border border-input bg-background px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
              >
                <option value="ALL">All statuses</option>
                {PROPOSAL_STATUSES.map((status) => (
                  <option key={status} value={status}>
                    {status}
                  </option>
                ))}
              </select>
            </div>
            <Button variant="outline" onClick={applyFilter}>
              Filter
            </Button>
            <Button variant="outline" disabled={isPending} onClick={handleExpire}>
              <TimerOff className="mr-1 size-3.5" aria-hidden="true" />
              Expire Stale Proposals
            </Button>
          </div>
        </div>

        {workspace.proposals.length === 0 ? (
          <p className="rounded-md border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">
            No proposals match this filter yet.
          </p>
        ) : (
          <div className="space-y-3">
            {workspace.proposals.map((proposal) => (
              <ProposalCard
                key={proposal.id}
                proposal={proposal}
                onFeedback={setFeedback}
                initialExecutionIdempotencyKey={initialExecutionIdempotencyKey}
              />
            ))}
          </div>
        )}

        {workspace.totalPages > 1 ? (
          <div className="flex items-center justify-between text-sm">
            <Button
              variant="outline"
              size="sm"
              disabled={workspace.page <= 1}
              onClick={() => {
                const params = new URLSearchParams();
                if (statusFilter !== "ALL") params.set("status", statusFilter);
                params.set("page", String(workspace.page - 1));
                router.push(`/approvals?${params.toString()}`);
              }}
            >
              Previous
            </Button>
            <span className="text-xs text-muted-foreground">
              Page {workspace.page} of {workspace.totalPages}
            </span>
            <Button
              variant="outline"
              size="sm"
              disabled={workspace.page >= workspace.totalPages}
              onClick={() => {
                const params = new URLSearchParams();
                if (statusFilter !== "ALL") params.set("status", statusFilter);
                params.set("page", String(workspace.page + 1));
                router.push(`/approvals?${params.toString()}`);
              }}
            >
              Next
            </Button>
          </div>
        ) : null}
      </section>

      {workspace.proposals.some((p) => p.status === "EXECUTION_FAILED") ? (
        <p className="flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          <TriangleAlert className="size-4 shrink-0" aria-hidden="true" />
          Failed executions can be edited and re-reviewed; the failure reason is shown on
          each card.
        </p>
      ) : null}
    </div>
  );
}
