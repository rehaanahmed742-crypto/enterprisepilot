import type { EvidenceRef } from "./types";

/**
 * Pure citation gate (no DB, no provider). Every numeric claim in the
 * narrative must appear in at least one evidence summary; unsupported
 * numbers become explicit warnings appended to missingData. Never relabels
 * revenue as profit; flags profit language that evidence does not support.
 */
export function validateAgentAnswer(input: {
  answer: string;
  evidence: readonly EvidenceRef[];
  missingData: readonly string[];
}): string[] {
  const warnings: string[] = [];
  const evidenceText = input.evidence.map((e) => e.summary).join(" \n ");
  const normalizedEvidence = normalizeNumbers(evidenceText);

  const claims = extractNumbers(input.answer);
  const unsupported = [...new Set(claims)].filter(
    (claim) => !normalizedEvidence.has(claim),
  );
  if (unsupported.length > 0) {
    warnings.push(
      `Uncited figures in this answer were not found in the evidence: ${unsupported.slice(0, 5).join(", ")}. Treat them as unverified.`,
    );
  }

  if (
    /\bprofit\b/i.test(input.answer) &&
    !/\b(not|no|never|isn't|is not)\b[^.]{0,30}\bprofit\b/i.test(input.answer) &&
    !/profit/i.test(evidenceText)
  ) {
    warnings.push(
      "This answer mentions profit, but the evidence covers revenue only. Revenue must not be read as profit.",
    );
  }

  if (input.evidence.length === 0 && claims.length > 0) {
    warnings.push(
      "Insufficient data: this answer cites figures but provides no evidence references.",
    );
  }
  if (input.missingData.length > 0 && input.evidence.length === 0) {
    warnings.push(
      "Insufficient data: no evidence references were returned; conclusions may be incomplete.",
    );
  }
  return warnings;
}

function normalizeNumbers(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of extractNumbers(text)) out.add(raw);
  return out;
}

function extractNumbers(text: string): string[] {
  const matches = text.match(/-?\d[\d,]*(?:\.\d+)?/g) ?? [];
  return matches.map((m) => {
    const cleaned = m.replace(/,/g, "");
    const value = Number(cleaned);
    return Number.isFinite(value) ? String(value) : cleaned;
  });
}
