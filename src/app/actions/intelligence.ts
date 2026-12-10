"use server";

import { requireAuthorizedContext } from "@/lib/auth/context";
import { hasAuthorizedBranch, isBranchScopedRole } from "@/lib/auth/permissions";
import { logAgentRun } from "@/lib/ai/log-run";
import { runAgent } from "@/lib/ai/adapter";
import { BoundedTools } from "@/lib/ai/tools";
import { EvidenceRefSchema, type AgentName, type AgentScope } from "@/lib/ai/types";
import { validateAgentAnswer } from "@/lib/ai/validate-answer";
import { aiAskRateLimiter } from "@/lib/rate-limit";
import type { ActionResult } from "@/types/database";
import type { z } from "zod";

/** Mirrors EvidenceRefSchema in the AI types module (which has no exported alias). */
export type EvidenceRef = z.infer<typeof EvidenceRefSchema>;

export interface AskAgentResult {
  mode: "live" | "mock";
  answer: string;
  evidence: EvidenceRef[];
  missingData: string[];
  provider: string;
  durationMs: number;
  toolCalls: string[];
  degradedReason: string | null;
}

const AGENT_NAMES: readonly AgentName[] = [
  "inventory",
  "procurement",
  "sales_intelligence",
  "coordinator",
];

function redact(value: string): string {
  return value.replace(/(sk-[A-Za-z0-9_-]{8,}|sb_secret_[A-Za-z0-9_-]+)/g, "[redacted]");
}

/**
 * Bounded Q&A. All tenant/branch values come from the server session; the caller
 * may only pick an agent, a question, and one already-authorized branch. No
 * business mutation is possible here — proposal generation lands in Stage 12.
 */
export async function askAgentAction(input: {
  agent: AgentName;
  question: string;
  branchId?: string | null;
}): Promise<ActionResult<AskAgentResult>> {
  if (!input || !AGENT_NAMES.includes(input.agent)) {
    return {
      ok: false,
      error: { code: "VALIDATION_ERROR", message: "Unsupported agent." },
    };
  }
  const question = typeof input.question === "string" ? input.question.trim() : "";
  if (!question || question.length > 2000) {
    return {
      ok: false,
      error: {
        code: "VALIDATION_ERROR",
        message: "Enter a question of at most 2000 characters.",
      },
    };
  }

  const auth = await requireAuthorizedContext({ capability: "ai:qa" });
  if (!auth.ok) return { ok: false, error: auth.error };

  const { context, supabase } = auth;

  const rate = aiAskRateLimiter.check(`user:${context.user.id}`);
  if (!rate.allowed) {
    return {
      ok: false,
      error: {
        code: "VALIDATION_ERROR",
        message: "Too many requests. Please wait and try again.",
      },
    };
  }

  // "all" is only meaningful for org-wide roles; branch-scoped roles must
  // always narrow to one of their assigned branches.
  const rawBranchId = input.branchId ?? context.activeBranchId;
  if (rawBranchId === "all" && isBranchScopedRole(context.role)) {
    return {
      ok: false,
      error: {
        code: "FORBIDDEN",
        message: "You do not have access to the requested branch.",
      },
    };
  }
  const branchId =
    typeof rawBranchId === "string" && rawBranchId !== "all" ? rawBranchId : null;
  if (branchId && !hasAuthorizedBranch(context, branchId)) {
    return {
      ok: false,
      error: {
        code: "FORBIDDEN",
        message: "You do not have access to the requested branch.",
      },
    };
  }

  const eligibleBranchIds = context.canSelectAllBranches
    ? context.eligibleBranches.map((branch) => branch.id)
    : context.eligibleBranches
        .filter((branch) => hasAuthorizedBranch(context, branch.id))
        .map((branch) => branch.id);
  const scope: AgentScope = {
    userId: context.user.id,
    organizationId: context.organization.id,
    role: context.role,
    // Once a branch is chosen it is the entire authorized scope, so a model
    // cannot widen a lookup by omitting or changing the branch argument.
    branchIds: branchId ? [branchId] : eligibleBranchIds,
    organizationWide: !branchId && context.canSelectAllBranches,
  };
  const tools = new BoundedTools(supabase, scope);

  const scopedQuestion = branchId
    ? `${question}\n\n[Trusted scope directive] Restrict every tool lookup to branch ${branchId}; it is the only branch in the caller's authorized scope.`
    : question;

  const started = Date.now();
  let result;
  try {
    result = await runAgent({
      agent: input.agent,
      question: scopedQuestion,
      scope,
      tools,
    });
  } catch (error) {
    // The adapter normally degrades internally; this is the last-resort guard
    // so a provider failure never becomes a crashed server action (AC-AI-04).
    const message = redact(error instanceof Error ? error.message : String(error)).slice(
      0,
      300,
    );
    result = {
      mode: "mock" as const,
      provider: "degraded",
      modelId: "deterministic-local",
      output: {
        answer: `[DEGRADED — PROVIDER UNAVAILABLE] Core business operations are unaffected. ${message}`,
        evidence: [],
        missingData: ["Live provider response could not be obtained."],
        toolCalls: tools.callLog.map((call) => call.name),
      },
      durationMs: Date.now() - started,
      toolCalls: tools.callLog.map((call) => call.name),
      degradedReason: "provider_failure",
    };
  }

  const { output } = result;
  const answer = "answer" in output ? output.answer : "No narrative answer was returned.";
  const evidence = "evidence" in output ? output.evidence : [];
  const missingData = "missingData" in output ? [...output.missingData] : [];
  // Grounding check: numbers in the answer must appear in cited evidence;
  // revenue must never be presented as profit. Warnings surface as disclosures.
  for (const warning of validateAgentAnswer({ answer, evidence, missingData })) {
    if (missingData.length < 10) missingData.push(warning);
  }

  const logged = await logAgentRun(
    supabase,
    input.agent,
    result,
    tools.callLog,
    "question",
  );
  if (!logged)
    missingData.push("The activity log could not be saved. Please retry later.");

  return {
    ok: true,
    data: {
      mode: result.mode,
      answer,
      evidence,
      missingData,
      provider: result.provider,
      durationMs: result.durationMs,
      toolCalls: result.toolCalls,
      degradedReason: result.degradedReason ?? null,
    },
  };
}
