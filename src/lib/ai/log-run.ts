import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import type { AgentName, AgentRunResult } from "./types";
import type { ToolCallLog } from "./tools";

/** Log metadata through the session-authorized transaction; never store prompts or secrets. */
export async function logAgentRun(
  client: SupabaseClient<Database>,
  agent: AgentName,
  result: AgentRunResult,
  calls: readonly ToolCallLog[],
  purpose: "question" | "daily review",
): Promise<boolean> {
  try {
    const { error } = await client.rpc("fn_log_agent_run", {
      p_agent_name: agent,
      p_run_kind: "QA",
      p_model_provider: result.provider,
      p_model_id: result.modelId,
      p_status: result.degradedReason ? "DEGRADED_PROVIDER_UNAVAILABLE" : "COMPLETED",
      p_input_summary: `${purpose}: ${agent}`,
      p_output_summary: `${result.mode} response; ${calls.length} bounded tool calls`,
      p_prompt_tokens: result.promptTokens ?? null,
      p_completion_tokens: result.completionTokens ?? null,
      p_duration_ms: result.durationMs,
      p_error_code: result.degradedReason ? "provider_unavailable" : null,
      p_steps: calls.map((call, index) => ({
        stepNumber: index + 1,
        agentName: agent,
        toolName: call.name,
        toolArgsRedacted: Object.fromEntries(
          Object.entries(call.args).filter(
            ([key, value]) =>
              ["branchId", "from", "to"].includes(key) &&
              (value === null || typeof value === "string"),
          ),
        ) as Record<string, string | null>,
        toolResultSummary: { status: call.status ?? "FAILED" },
        evidenceRefs:
          index === calls.length - 1 && "evidence" in result.output
            ? result.output.evidence
            : [],
        status: call.status ?? "FAILED",
      })),
    });
    return !error;
  } catch {
    return false;
  }
}
