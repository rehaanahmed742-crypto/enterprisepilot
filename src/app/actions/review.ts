"use server";

import { requireAuthorizedContext } from "@/lib/auth/context";
import {
  recentReportDates,
  resolveReportRange,
  type LowStockRow,
  type SalesSummaryReport,
  type PendingOperationsReport,
} from "@/lib/services/reporting";
import { logAgentRun } from "@/lib/ai/log-run";
import { runAgent } from "@/lib/ai/adapter";
import { BoundedTools } from "@/lib/ai/tools";
import type { AgentScope, AgentRunResult } from "@/lib/ai/types";
import type { ActionResult } from "@/types/database";

export interface DailyReviewResult {
  reviewedOn: string;
  mode: "live" | "mock";
  summary: string;
  exceptions: string[];
  missingData: string[];
  evidenceCount: number;
}

/**
 * Manual daily review (DEC-016): no background job queue, no unawaited serverless
 * work. All numeric facts come from deterministic report RPCs through BoundedTools;
 * the model only explains them. Feature-flagged via EP_DAILY_REVIEW_ENABLED.
 */
export async function runDailyReviewAction(): Promise<ActionResult<DailyReviewResult>> {
  if (process.env.EP_DAILY_REVIEW_ENABLED === "0") {
    return {
      ok: false,
      error: { code: "FORBIDDEN", message: "Daily review is disabled." },
    };
  }

  const auth = await requireAuthorizedContext({ capability: "reports:view" });
  if (!auth.ok) return { ok: false, error: auth.error };

  const { context, supabase } = auth;
  const selectedBranch = context.activeBranchId === "all" ? null : context.activeBranchId;
  const branchIds = selectedBranch
    ? [selectedBranch]
    : context.eligibleBranches.map((branch) => branch.id);
  const scope: AgentScope = {
    userId: context.user.id,
    organizationId: context.organization.id,
    role: context.role,
    branchIds,
    organizationWide: !selectedBranch && context.canSelectAllBranches,
  };
  const tools = new BoundedTools(supabase, scope);

  const now = new Date();
  const dates = recentReportDates(context.organization.timezone, 7, now);
  const range = resolveReportRange(dates, context.organization.timezone);
  if (!range.ok)
    return { ok: false, error: { code: "VALIDATION_ERROR", message: range.message } };
  const { from, to } = range.range;
  const exceptions: string[] = [];
  const missingFacts: string[] = [];
  let sales: SalesSummaryReport;
  let lowCount = 0;
  try {
    const low = (await tools.lowStock()) as { rows?: LowStockRow[]; denied?: boolean };
    const salesResult = (await tools.salesSummary(from, to)) as SalesSummaryReport & {
      denied?: boolean;
    };
    if (low.denied || salesResult.denied) throw new Error("Scope unavailable");
    sales = salesResult;
    lowCount = low.rows?.length ?? 0;
    for (const row of (low.rows ?? []).slice(0, 10)) {
      exceptions.push(
        `Low stock: ${row.branchCode}/${row.sku} (${row.availableQty} units; reorder threshold ${row.reorderThreshold})`,
      );
    }
    if (lowCount > 10)
      exceptions.push(
        `${lowCount - 10} additional low-stock rows are listed in Inventory.`,
      );
    if (scope.organizationWide) {
      const pending = (await tools.pendingOperations()) as PendingOperationsReport;
      if (pending.pendingTransfers > 0)
        exceptions.push(`${pending.pendingTransfers} transfer(s) awaiting action`);
      if (pending.pendingPurchaseOrders > 0)
        exceptions.push(
          `${pending.pendingPurchaseOrders} purchase order(s) awaiting action`,
        );
    } else {
      missingFacts.push(
        "Organization-wide pending work is excluded from this branch review.",
      );
    }
  } catch {
    return {
      ok: false,
      error: {
        code: "INTERNAL_ERROR",
        message: "Review data could not be loaded. Please retry.",
      },
    };
  }
  const money = (value: number) =>
    new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: sales.currencyCode,
      minimumFractionDigits: sales.currencyMinorUnits,
      maximumFractionDigits: sales.currencyMinorUnits,
    }).format(value / 10 ** sales.currencyMinorUnits);
  const facts = `${dates.startDate} to ${dates.endDate} (${context.organization.timezone}): gross sales ${money(sales.grossSalesMinor)}, returns ${money(sales.returnsMinor)}, net sales ${money(sales.netSalesMinor)}. ${lowCount} low-stock row(s) in the selected scope.`;

  let result: AgentRunResult;
  try {
    result = await runAgent({
      agent: "coordinator",
      question: `Summarize the dated daily review for ${context.organization.name} in ${context.organization.timezone}.`,
      scope,
      tools,
      untrustedContext: [facts, ...exceptions.slice(0, 6), ...missingFacts],
    });
  } catch {
    result = {
      mode: "mock",
      provider: "degraded",
      modelId: "none",
      durationMs: Date.now() - now.valueOf(),
      output: {
        answer: "AI explanation unavailable.",
        evidence: [],
        missingData: [],
        toolCalls: [],
      },
      toolCalls: tools.callLog.map((call) => call.name),
      degradedReason: "provider_failure",
    };
  }

  const { output } = result;
  const answer =
    result.mode === "live" && "answer" in output
      ? `${facts}\n\n${output.answer}`
      : `${facts} AI explanation unavailable; these figures come directly from database reports.`;
  const missingData = [
    ...missingFacts,
    ...("missingData" in output ? output.missingData : []),
  ];
  if (
    !(await logAgentRun(supabase, "coordinator", result, tools.callLog, "daily review"))
  ) {
    missingData.push("The activity log could not be saved. Please retry later.");
  }

  return {
    ok: true,
    data: {
      reviewedOn: now.toISOString(),
      mode: result.mode,
      summary: answer,
      exceptions,
      missingData,
      evidenceCount: "evidence" in output ? output.evidence.length : 0,
    },
  };
}
