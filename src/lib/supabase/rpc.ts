import type { ActionError, ActionErrorCode } from "@/types/database";

interface PostgrestLikeError {
  code?: string;
  message?: string;
  details?: string | null;
  hint?: string | null;
}

const PREFIX_MAP: Array<[string, ActionErrorCode]> = [
  ["UNAUTHENTICATED:", "UNAUTHENTICATED"],
  ["FORBIDDEN:", "FORBIDDEN"],
  ["NOT_FOUND:", "NOT_FOUND"],
  ["VALIDATION_ERROR:", "VALIDATION_ERROR"],
  ["STALE_STATE:", "STALE_STATE"],
  ["IDEMPOTENCY_CONFLICT:", "IDEMPOTENCY_CONFLICT"],
  ["INVALID_STATE:", "INVALID_STATE"],
  ["PROPOSAL_EXPIRED:", "PROPOSAL_EXPIRED"],
  ["INSUFFICIENT_STOCK:", "INSUFFICIENT_STOCK"],
  ["OVER_RETURN:", "OVER_RETURN"],
  ["OVER_RECEIPT:", "OVER_RECEIPT"],
  ["PRECONDITION_FAILED:", "PRECONDITION_FAILED"],
  ["SELF_APPROVAL_FORBIDDEN:", "SELF_APPROVAL_FORBIDDEN"],
];

export function mapSupabaseRpcError(
  error: PostgrestLikeError | null | undefined,
): ActionError {
  const rawMessage = error?.message?.trim() ?? "";

  for (const [prefix, code] of PREFIX_MAP) {
    if (rawMessage.startsWith(prefix)) {
      return {
        code,
        message: rawMessage.slice(prefix.length).trim() || "Operation rejected.",
      };
    }
  }

  switch (error?.code) {
    case "28000":
    case "28P01":
      return { code: "UNAUTHENTICATED", message: "Active session required." };
    case "42501":
      return { code: "FORBIDDEN", message: "You are not authorized for this action." };
    case "P0002":
      return { code: "NOT_FOUND", message: "Requested record was not found." };
    case "22023":
    case "22P02":
    case "23514":
      return { code: "VALIDATION_ERROR", message: "Invalid request parameters." };
    case "23505":
      return { code: "INVALID_STATE", message: "Conflicting record already exists." };
    case "23503":
      return { code: "VALIDATION_ERROR", message: "Referenced record is invalid." };
    case "P0001":
      return { code: "INVALID_STATE", message: rawMessage || "Operation state error." };
    default:
      return { code: "INTERNAL_ERROR", message: "Unexpected database error." };
  }
}
