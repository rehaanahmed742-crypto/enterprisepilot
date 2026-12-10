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
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import {
  canEditProposalStatus,
  type ProposalView,
  type ProposalsWorkspaceData,
} from "@/lib/services/proposals";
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
  timezone?: string;
}

type Feedback = { type: "ok" | "error"; text: string } | null;

const PROPOSAL_TYPE_LABELS: Record<ProposalType, string> = {
  TRANSFER_PROPOSAL: "Transfer Proposal",
  INTERNAL_PO_PROPOSAL: "Internal PO Proposal",
};

function getStatusBadgeVariant(
  status: ProposalStatus,
): "warning" | "positive" | "destructive" | "outline" {
  switch (status) {
    case "PENDING_REVIEW":
      return "warning";
    case "APPROVED":
    case "EXECUTED":
      return "positive";
    case "REJECTED":
    case "EXECUTION_FAILED":
      return "destructive";
    case "EXPIRED":
      return "outline";
  }
}

function formatExpiryTimestamp(iso: string, timezone: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      dateStyle: "medium",
      timeStyle: "short",
    }).format(date);
  } catch {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: "UTC",
      dateStyle: "medium",
      timeStyle: "short",
    }).format(date);
  }
}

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
  timezone,
}: {
  proposal: ProposalView;
  onFeedback: (feedback: Feedback) => void;
  initialExecutionIdempotencyKey: string;
  timezone: string;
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
      className="min-w-0 space-y-3.5 rounded-xl border border-border bg-card p-5 text-sm"
    >
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Badge variant="outline">{PROPOSAL_TYPE_LABELS[proposal.proposalType]}</Badge>
          <Badge variant={getStatusBadgeVariant(proposal.status)} className="font-mono">
            {proposal.status}
          </Badge>
          <span className="font-mono text-xs text-muted-foreground ep-tabular">
            #{proposal.id.slice(0, 8)} · v{proposal.version} ·{" "}
            {shortHash(proposal.payloadHash)}
          </span>
          <span className="text-xs text-muted-foreground">
            Target {proposal.targetBranchCode}
            {proposal.sourceBranchCode ? ` · Source ${proposal.sourceBranchCode}` : ""}
          </span>
        </div>
        <span className="text-xs text-muted-foreground ep-tabular">
          Expires {formatExpiryTimestamp(proposal.expiresAt, timezone)}
        </span>
      </header>

      <p className="leading-relaxed text-foreground">{proposal.rationale}</p>

      <details className="min-w-0 rounded-lg bg-raised px-3.5 py-2.5">
        <summary className="cursor-pointer text-xs font-medium text-foreground">
          <FileJson className="mr-1.5 inline size-3.5 text-brand" aria-hidden="true" />
          Payload v{proposal.version}
        </summary>
        <pre className="mt-2.5 max-h-64 max-w-full overflow-auto rounded-md border border-rule bg-surface p-3 font-mono text-xs text-foreground">
          {JSON.stringify(proposal.payload, null, 2)}
        </pre>
      </details>

      <div className="flex flex-wrap gap-x-4 gap-y-1 rounded-lg bg-raised px-3.5 py-2 text-xs text-muted-foreground">
        <span>Requested by {proposal.requestedByLabel}</span>
        {proposal.approvedByLabel ? (
          <span>Approved by {proposal.approvedByLabel}</span>
        ) : null}
        {proposal.rejectionReason ? (
          <span className="font-medium text-negative">
            Rejected: {proposal.rejectionReason}
          </span>
        ) : null}
        {proposal.failureReason ? (
          <span className="font-medium text-negative">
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
        <p className="flex items-center gap-2 rounded-lg border border-warning-border bg-warning-bg px-3 py-2 text-xs text-warning">
          <ShieldAlert className="size-3.5 shrink-0" aria-hidden="true" />
          Four-eyes rule: the requester or last editor cannot approve this proposal.
        </p>
      ) : null}

      {proposal.permissions.canReview ? (
        <div className="flex flex-col gap-2.5 border-t border-rule pt-3 sm:flex-row sm:flex-wrap sm:items-end">
          {proposal.permissions.canApprove ? (
            <Button size="sm" disabled={isPending} onClick={() => handleReview(true)}>
              <CheckCircle2 className="mr-1 size-3.5" aria-hidden="true" />
              Approve Proposal
            </Button>
          ) : null}
          {proposal.permissions.canReject ? (
            <>
              <div className="min-w-0 flex-1 space-y-1.5 sm:min-w-56">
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
        <div className="flex flex-col gap-2.5 border-t border-rule pt-3 sm:flex-row sm:flex-wrap sm:items-end">
          <div className="min-w-0 flex-1 space-y-1.5 sm:min-w-56">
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
        <p className="text-xs font-medium text-positive">
          Executed successfully: {latestExecution.createdDocumentType}{" "}
          {latestExecution.createdDocumentId?.slice(0, 8)}…
        </p>
      ) : null}

      {editable ? (
        <div className="space-y-2.5 rounded-lg bg-raised p-3">
          <button
            type="button"
            className="flex items-center gap-1.5 text-xs font-medium text-foreground underline-offset-2 hover:underline"
            onClick={() => setIsEditing((prev) => !prev)}
          >
            <SquarePen className="size-3.5 text-brand" aria-hidden="true" />
            {isEditing ? "Hide edit form" : "Edit proposal"}
          </button>
          {isEditing ? (
            <div className="space-y-3 pt-1">
              <div className="space-y-1.5">
                <Label htmlFor={`edit-payload-${proposal.id}`}>
                  Edited Payload (JSON)
                </Label>
                <Textarea
                  id={`edit-payload-${proposal.id}`}
                  value={editPayload}
                  onChange={(e) => setEditPayload(e.target.value)}
                  rows={6}
                  className="font-mono text-xs"
                />
              </div>
              <div className="space-y-1.5">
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
  timezone = "UTC",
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
    <div className="min-w-0 space-y-6">
      {feedback ? (
        <div
          role="status"
          className={
            feedback.type === "ok"
              ? "rounded-lg border border-positive-border bg-positive-bg px-3.5 py-2.5 text-sm text-positive"
              : "rounded-lg border border-negative-border bg-negative-bg px-3.5 py-2.5 text-sm text-negative"
          }
        >
          {feedback.text}
        </div>
      ) : null}

      <Card className="min-w-0">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <ClipboardCheck className="size-4 text-brand" aria-hidden="true" />
            Create Proposal
          </CardTitle>
          <CardDescription>
            Proposals are versioned and hash-bound. Approval requires a different reviewer
            (four-eyes), and execution creates the internal document exactly once.
          </CardDescription>
        </CardHeader>
        <CardContent className="min-w-0">
          <div className="grid items-start gap-5 lg:grid-cols-[1fr_1.15fr]">
            <div className="min-w-0 space-y-3">
              <div className="min-w-0 space-y-1.5">
                <Label htmlFor="proposal-type">Proposal Type</Label>
                <Select
                  id="proposal-type"
                  value={proposalType}
                  onChange={(e) => setProposalType(e.target.value as ProposalType)}
                >
                  <option value="TRANSFER_PROPOSAL">Transfer Proposal</option>
                  <option value="INTERNAL_PO_PROPOSAL">Internal PO Proposal</option>
                </Select>
              </div>
              <div className="min-w-0 space-y-1.5">
                <Label htmlFor="proposal-target-branch">Target Branch</Label>
                <Select
                  id="proposal-target-branch"
                  value={targetBranchId}
                  onChange={(e) => setTargetBranchId(e.target.value)}
                >
                  {activeBranches.map((branch) => (
                    <option key={branch.id} value={branch.id}>
                      {branch.code} · {branch.name}
                    </option>
                  ))}
                </Select>
              </div>
              {proposalType === "TRANSFER_PROPOSAL" ? (
                <div className="min-w-0 space-y-1.5">
                  <Label htmlFor="proposal-source-branch">Source Branch</Label>
                  <Select
                    id="proposal-source-branch"
                    value={sourceBranchId}
                    onChange={(e) => setSourceBranchId(e.target.value)}
                  >
                    {activeBranches.map((branch) => (
                      <option key={branch.id} value={branch.id}>
                        {branch.code} · {branch.name}
                      </option>
                    ))}
                  </Select>
                </div>
              ) : null}
              <div className="min-w-0 space-y-1.5">
                <Label htmlFor="proposal-rationale">Rationale</Label>
                <Input
                  id="proposal-rationale"
                  value={rationale}
                  onChange={(e) => setRationale(e.target.value)}
                  placeholder="Why does this proposal exist?"
                />
              </div>
              <div className="min-w-0 space-y-1.5">
                <Label htmlFor="proposal-evidence">Evidence (JSON, optional)</Label>
                <Input
                  id="proposal-evidence"
                  value={evidenceText}
                  onChange={(e) => setEvidenceText(e.target.value)}
                  placeholder='[{"kind":"report","ref":"..."}]'
                />
              </div>
            </div>

            <div className="min-w-0 space-y-3">
              <div className="min-w-0 space-y-1.5">
                <Label htmlFor="proposal-payload">Payload (JSON)</Label>
                <Textarea
                  id="proposal-payload"
                  value={payloadText}
                  onChange={(e) => setPayloadText(e.target.value)}
                  placeholder={template}
                  rows={10}
                  className="min-h-[216px] font-mono text-xs"
                />
                <p className="text-xs text-muted-foreground">
                  {payloadText.trim()
                    ? "Using your JSON."
                    : "Leaving it empty uses the template shown."}
                </p>
              </div>

              <Button
                disabled={isPending || !canCreate || !targetBranchId}
                onClick={handleCreate}
              >
                Create Proposal
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      <section aria-label="Proposal Queue" className="min-w-0 space-y-4">
        <div className="flex flex-col gap-3 border-b border-border pb-4 sm:flex-row sm:items-end sm:justify-between">
          <div className="min-w-0">
            <h2 className="text-lg font-semibold tracking-tight text-foreground">
              Proposal Queue
            </h2>
            <p className="text-xs text-muted-foreground ep-tabular">
              {workspace.totalCount} proposal(s) · page {workspace.page} of{" "}
              {workspace.totalPages}
            </p>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-44 space-y-1.5">
              <Label htmlFor="proposal-status-filter" className="block text-xs">
                Status Filter
              </Label>
              <Select
                id="proposal-status-filter"
                value={statusDraft}
                onChange={(e) => setStatusDraft(e.target.value as ProposalStatus | "ALL")}
              >
                <option value="ALL">All statuses</option>
                {PROPOSAL_STATUSES.map((status) => (
                  <option key={status} value={status}>
                    {status}
                  </option>
                ))}
              </Select>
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
          <p className="rounded-xl border border-dashed border-border bg-raised/50 px-4 py-8 text-center text-sm text-muted-foreground">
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
                timezone={timezone}
              />
            ))}
          </div>
        )}

        {workspace.totalPages > 1 ? (
          <div className="flex items-center justify-between border-t border-border pt-4 text-sm">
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
            <span className="text-xs text-muted-foreground ep-tabular">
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
        <p className="flex items-center gap-2 rounded-lg border border-negative-border bg-negative-bg px-3.5 py-2.5 text-xs text-negative">
          <TriangleAlert className="size-4 shrink-0" aria-hidden="true" />
          Failed executions can be edited and re-reviewed; the failure reason is shown on
          each card.
        </p>
      ) : null}
    </div>
  );
}
