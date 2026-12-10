import { generateText, Output, stepCountIs, tool } from "ai";
import { createOpenAI } from "@ai-sdk/openai";
import { z } from "zod";
import { ANTI_INJECTION_SUFFIX, BoundedTools, wrapUntrustedText } from "./tools";
import {
  AgentAnswerSchema,
  type AgentAnswer,
  AGENT_TOOLS,
  type AgentName,
  type AgentRunResult,
  type AgentScope,
} from "./types";

const TOTAL_TIMEOUT_MS = 30_000;
const STEP_TIMEOUT_MS = 10_000;
const MAX_RETRIES = 2;

const AGENT_RULES: Record<AgentName, string> = {
  inventory:
    "You are the Inventory agent. Use stock and low-stock tools. Explain verified facts only.",
  procurement:
    "You are the Procurement agent. Use stock and pending-operation tools. You may propose an internal PO, never send it externally.",
  sales_intelligence:
    "You are the Sales Intelligence agent. Use sales summary and best-seller tools. Never label revenue as profit.",
  coordinator:
    "You are the Coordinator agent. Use any read-only tool needed to answer cross-domain questions.",
};

export interface RunAgentInput {
  agent: AgentName;
  question: string;
  scope: AgentScope;
  tools: BoundedTools;
  untrustedContext?: string[];
}

function redact(value: string): string {
  return value.replace(/(sk-[A-Za-z0-9_-]{8,}|sb_secret_[A-Za-z0-9_-]+)/g, "[redacted]");
}

function buildPrompt(input: RunAgentInput): string {
  const context = (input.untrustedContext ?? [])
    .slice(0, 8)
    .map((text) => wrapUntrustedText(text))
    .join("\n");
  return [
    AGENT_RULES[input.agent],
    `Caller scope: role=${input.scope.role}, organization=${input.scope.organizationId}.`,
    "The user asked: " + input.question.slice(0, 2000),
    context,
    ANTI_INJECTION_SUFFIX,
  ].join("\n\n");
}

function buildTools(agent: AgentName, bounded: BoundedTools) {
  const branchSchema = z.object({
    branchId: z
      .string()
      .uuid()
      .optional()
      .describe(
        "Optional branch UUID. Values outside the caller's authorized scope are denied; omitting it keeps the selected branch.",
      ),
  });
  const all = {
    low_stock: tool({
      description: "List authorized low-stock rows. No mutations.",
      inputSchema: branchSchema,
      execute: async ({ branchId }) => bounded.lowStock(branchId),
    }),
    stock_balances: tool({
      description: "Read authorized branch stock balances. No mutations.",
      inputSchema: branchSchema,
      execute: async ({ branchId }) => bounded.stockBalances(branchId),
    }),
    sales_summary: tool({
      description: "Compute gross sales, returns and net sales for a UTC range.",
      inputSchema: z.object({
        from: z.string().datetime(),
        to: z.string().datetime(),
        branchId: z.string().uuid().optional(),
      }),
      execute: async ({ from, to, branchId }) => bounded.salesSummary(from, to, branchId),
    }),
    best_sellers: tool({
      description: "List best-selling products for a UTC range.",
      inputSchema: z.object({
        from: z.string().datetime(),
        to: z.string().datetime(),
        branchId: z.string().uuid().optional(),
      }),
      execute: async ({ from, to, branchId }) => bounded.bestSellers(from, to, branchId),
    }),
    pending_operations: tool({
      description: "Count pending transfers and purchase orders (org-wide roles only).",
      inputSchema: z.object({}),
      execute: async () => bounded.pendingOperations(),
    }),
  };
  const allowed = new Set(AGENT_TOOLS[agent]);
  return Object.fromEntries(Object.entries(all).filter(([name]) => allowed.has(name)));
}

/** Deterministic, clearly labeled stand-in used whenever no live provider is configured. */
function mockAnswer(input: RunAgentInput): AgentAnswer {
  const missing = [
    "Mock adapter does not interpret tool results into numeric claims.",
    "No live model output is available in this mode.",
  ];
  return {
    answer: `[MOCK — NO LIVE MODEL] ${input.agent} received the request but no live provider is configured. No authoritative figures are asserted.`,
    evidence: [],
    missingData: missing,
    toolCalls: input.tools.callLog.map((c) => c.name),
  };
}

export async function runAgent(input: RunAgentInput): Promise<AgentRunResult> {
  const started = Date.now();
  const provider = (process.env.AI_PROVIDER ?? "").trim().toLowerCase() || "none";
  const modelId = (process.env.AI_MODEL_ID ?? "").trim() || "none";
  // OpenRouter (OpenAI-compatible) is a live provider alongside direct OpenAI.
  // Its key comes from OPENROUTER_API_KEY (OPENAI_API_KEY accepted as fallback).
  const isOpenRouter = provider === "openrouter";
  const apiKey = (
    isOpenRouter
      ? (process.env.OPENROUTER_API_KEY ?? "").trim() ||
        (process.env.OPENAI_API_KEY ?? "")
      : (process.env.OPENAI_API_KEY ?? "")
  ).trim();
  const apiKeyName = isOpenRouter ? "OPENROUTER_API_KEY" : "OPENAI_API_KEY";
  const mockRequested = process.env.EP_AI_MOCK === "1";

  if (
    mockRequested ||
    (provider !== "openai" && !isOpenRouter) ||
    !apiKey ||
    modelId === "none"
  ) {
    return {
      mode: "mock",
      provider: "mock",
      modelId: "deterministic-local",
      output: mockAnswer(input),
      durationMs: Date.now() - started,
      toolCalls: input.tools.callLog.map((c) => c.name),
      degradedReason: mockRequested
        ? "EP_AI_MOCK=1"
        : !apiKey
          ? `${apiKeyName} absent`
          : modelId === "none"
            ? "AI_MODEL_ID absent"
            : `AI_PROVIDER=${provider} is not a configured live provider`,
    };
  }

  // OpenRouter implements Chat Completions, not the Responses API, so it
  // must use openai.chat(modelId) against its /api/v1 base URL (DEC-022).
  const openai = createOpenAI(
    isOpenRouter
      ? { apiKey, baseURL: "https://openrouter.ai/api/v1", name: "openrouter" }
      : { apiKey },
  );
  const prompt = buildPrompt(input);

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt += 1) {
    try {
      const result = await generateText({
        model: isOpenRouter ? openai.chat(modelId) : openai(modelId),
        prompt,
        output: Output.object({ schema: AgentAnswerSchema }),
        tools: buildTools(input.agent, input.tools),
        stopWhen: stepCountIs(4),
        timeout: { totalMs: TOTAL_TIMEOUT_MS, stepMs: STEP_TIMEOUT_MS },
      });
      const usage = result.usage as
        | {
            inputTokens?: number;
            outputTokens?: number;
            promptTokens?: number;
            completionTokens?: number;
          }
        | undefined;
      return {
        mode: "live",
        provider,
        modelId,
        output: result.output,
        durationMs: Date.now() - started,
        toolCalls: input.tools.callLog.map((c) => c.name),
        promptTokens: usage?.inputTokens ?? usage?.promptTokens ?? null,
        completionTokens: usage?.outputTokens ?? usage?.completionTokens ?? null,
      };
    } catch (error) {
      const message = redact(error instanceof Error ? error.message : String(error));
      if (attempt === MAX_RETRIES) {
        return {
          mode: "mock",
          provider: "degraded",
          modelId: "deterministic-local",
          output: {
            answer: `[DEGRADED — PROVIDER UNAVAILABLE] Core business operations are unaffected. ${message.slice(0, 300)}`,
            evidence: [],
            missingData: ["Live provider response could not be obtained."],
            toolCalls: input.tools.callLog.map((c) => c.name),
          },
          durationMs: Date.now() - started,
          toolCalls: input.tools.callLog.map((c) => c.name),
          degradedReason: "provider_failure",
        };
      }
    }
  }

  // Unreachable, retained for exhaustive typing.
  return {
    mode: "mock",
    provider: "degraded",
    modelId: "deterministic-local",
    output: mockAnswer(input),
    durationMs: Date.now() - started,
    toolCalls: [],
    degradedReason: "unreachable",
  };
}
