import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { csvCell, toCsv } from "@/lib/reporting/csv";
import { loadReportingDashboard, resolveReportRange } from "@/lib/services/reporting";
import type { AuthorizedContext, Database, UserRole } from "@/types/database";

const ORG_ID = "00000000-0000-4000-8000-000000000001";
const BRANCH_ID = "00000000-0000-4000-8000-000000000011";

const NEW_YORK = "America/New_York";

function makeContext(role: UserRole): AuthorizedContext {
  return {
    user: {
      id: "00000000-0000-4000-8000-000000000101",
      email: "reporting-test@ep-test.enterprisepilot.test",
      fullName: "Reporting Test",
    },
    organization: {
      id: ORG_ID,
      name: "Reporting Test Org",
      slug: "reporting-test-org",
      currencyCode: "USD",
      currencyMinorUnits: 2,
      timezone: NEW_YORK,
    },
    membershipId: "00000000-0000-4000-8000-000000000201",
    role,
    assignedBranchIds: [BRANCH_ID],
    eligibleBranches: [
      {
        id: BRANCH_ID,
        organizationId: ORG_ID,
        code: "B1",
        name: "Branch One",
        isActive: true,
      },
    ],
    activeBranchId: BRANCH_ID,
    canSelectAllBranches: role !== "branch_manager",
  };
}

type RpcReply = { data: unknown; error: { message: string } | null };

const DEFAULT_REPLIES: Record<string, RpcReply> = {
  fn_sales_summary: {
    data: {
      grossSalesMinor: 5000,
      returnsMinor: 1200,
      netSalesMinor: 3800,
      currencyCode: "USD",
      currencyMinorUnits: 2,
    },
    error: null,
  },
  fn_daily_sales_trend: {
    data: [
      {
        saleDate: "2026-07-01",
        grossSalesMinor: 5000,
        returnsMinor: 1200,
        netSalesMinor: 3800,
      },
    ],
    error: null,
  },
  fn_best_sellers: {
    data: [
      {
        productId: "00000000-0000-4000-8000-000000000031",
        sku: "SKU-1",
        name: "Probe",
        unitsSold: 5,
        grossSalesMinor: 5000,
      },
    ],
    error: null,
  },
  fn_low_stock_summary: { data: [], error: null },
  fn_branch_comparison: { data: [], error: null },
  fn_pending_operations: {
    data: { pendingTransfers: 2, pendingPurchaseOrders: 1 },
    error: null,
  },
};

function makeFakeClient(replies: Record<string, RpcReply> = {}) {
  const calls: Array<{ name: string; args: Record<string, unknown> | undefined }> = [];
  const rpc = (name: string, args?: Record<string, unknown>): Promise<RpcReply> => {
    calls.push({ name, args });
    return Promise.resolve(
      replies[name] ?? DEFAULT_REPLIES[name] ?? { data: null, error: null },
    );
  };
  return {
    calls,
    client: { rpc } as unknown as SupabaseClient<Database>,
  };
}

describe("Stage 10 reporting helpers", () => {
  describe("resolveReportRange", () => {
    it("resolves summer dates with EDT offset into a UTC half-open interval", () => {
      const result = resolveReportRange(
        { startDate: "2026-07-01", endDate: "2026-07-01" },
        NEW_YORK,
      );
      expect(result).toEqual({
        ok: true,
        range: {
          from: "2026-07-01T04:00:00.000Z",
          to: "2026-07-02T04:00:00.000Z",
          timezone: NEW_YORK,
        },
      });
    });

    it("resolves winter dates with EST offset into a UTC half-open interval", () => {
      const result = resolveReportRange(
        { startDate: "2026-01-15", endDate: "2026-01-16" },
        NEW_YORK,
      );
      expect(result).toEqual({
        ok: true,
        range: {
          from: "2026-01-15T05:00:00.000Z",
          to: "2026-01-17T05:00:00.000Z",
          timezone: NEW_YORK,
        },
      });
    });

    it("handles the DST spring-forward boundary (23-hour local day)", () => {
      const result = resolveReportRange(
        { startDate: "2026-03-08", endDate: "2026-03-08" },
        NEW_YORK,
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.range.from).toBe("2026-03-08T05:00:00.000Z");
      expect(result.range.to).toBe("2026-03-09T04:00:00.000Z");
    });

    it("handles the DST fall-back boundary (25-hour local day)", () => {
      const result = resolveReportRange(
        { startDate: "2026-11-01", endDate: "2026-11-01" },
        NEW_YORK,
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.range.from).toBe("2026-11-01T04:00:00.000Z");
      expect(result.range.to).toBe("2026-11-02T05:00:00.000Z");
    });

    it("rejects malformed formats and non-existent calendar dates", () => {
      for (const [startDate, endDate] of [
        ["2026-7-01", "2026-07-02"],
        ["07/01/2026", "2026-07-02"],
        ["2026-07-01", "2026-7-2"],
        ["", "2026-07-02"],
        ["2026-02-30", "2026-03-02"],
        ["2026-07-01", "2026-13-01"],
      ] as const) {
        const result = resolveReportRange({ startDate, endDate }, NEW_YORK);
        expect(result.ok, `${startDate} -> ${endDate}`).toBe(false);
        if (!result.ok) expect(result.message).not.toBe("");
      }
    });

    it("rejects end before start", () => {
      const result = resolveReportRange(
        { startDate: "2026-07-02", endDate: "2026-07-01" },
        NEW_YORK,
      );
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.message).toContain("on or after");
    });

    it("accepts exactly 366 days and rejects 367 days", () => {
      const atLimit = resolveReportRange(
        { startDate: "2025-01-01", endDate: "2026-01-01" },
        NEW_YORK,
      );
      expect(atLimit.ok).toBe(true);

      const tooLong = resolveReportRange(
        { startDate: "2025-01-01", endDate: "2026-01-02" },
        NEW_YORK,
      );
      expect(tooLong.ok).toBe(false);
      if (!tooLong.ok) expect(tooLong.message).toContain("366 days");
    });

    it("rejects an unconfigured timezone", () => {
      const result = resolveReportRange(
        { startDate: "2026-07-01", endDate: "2026-07-01" },
        "",
      );
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.message).toContain("timezone");
    });
  });

  describe("csvCell / toCsv", () => {
    it("neutralises spreadsheet formula prefixes", () => {
      expect(csvCell("=SUM(A1:A2)")).toBe("'=SUM(A1:A2)");
      expect(csvCell('+HYPERLINK("x")')).toBe('"\'+HYPERLINK(""x"")"');
      expect(csvCell("-1+1")).toBe("'-1+1");
      expect(csvCell("@SUM(A1)")).toBe("'@SUM(A1)");
      expect(csvCell("\tcmd")).toBe("'\tcmd");
      expect(csvCell("\rcmd")).toBe('"\'\rcmd"');
      expect(csvCell("ordinary text")).toBe("ordinary text");
    });

    it("escapes quotes, commas and newlines and renders null/undefined as empty cells", () => {
      expect(csvCell(null)).toBe("");
      expect(csvCell(undefined)).toBe("");
      expect(csvCell("2,5")).toBe('"2,5"');
      expect(csvCell('Bob "The Builder"')).toBe('"Bob ""The Builder"""');
      expect(csvCell("line1\nline2")).toBe('"line1\nline2"');
    });

    it("writes CRLF-delimited rows and rejects mismatched row widths", () => {
      expect(
        toCsv(
          ["Name", "Amount"],
          [
            ["=SUM(A1:A2)", 100],
            ["Bob, Jr", 200],
          ],
        ),
      ).toBe('Name,Amount\r\n\'=SUM(A1:A2),100\r\n"Bob, Jr",200\r\n');

      expect(() => toCsv(["a", "b"], [["1"]])).toThrow(RangeError);
      expect(() => toCsv(["a"], [["1", "2"]])).toThrow(
        "CSV row width must match header width.",
      );
    });
  });

  describe("loadReportingDashboard with a fake Supabase client", () => {
    it("skips org-wide RPCs for branch_manager and keeps branch scoping", async () => {
      const { client, calls } = makeFakeClient();
      const result = await loadReportingDashboard(client, makeContext("branch_manager"), {
        startDate: "2026-07-01",
        endDate: "2026-07-01",
        branchId: BRANCH_ID,
        bestSellerLimit: 500,
      });

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.data.comparisonAvailable).toBe(false);
      expect(result.data.branchComparison).toEqual([]);
      expect(result.data.pendingOperations).toBeNull();
      expect(result.data.salesSummary).toEqual(DEFAULT_REPLIES.fn_sales_summary?.data);
      expect(calls.map((call) => call.name).sort()).toEqual(
        [
          "fn_best_sellers",
          "fn_daily_sales_trend",
          "fn_low_stock_summary",
          "fn_sales_summary",
        ].sort(),
      );
      expect(calls.map((call) => call.name)).not.toContain("fn_branch_comparison");
      expect(calls.map((call) => call.name)).not.toContain("fn_pending_operations");

      for (const call of calls) {
        expect(call.args?.p_branch_id).toBe(BRANCH_ID);
      }
      expect(calls.find((call) => call.name === "fn_sales_summary")?.args).toEqual({
        p_from: "2026-07-01T04:00:00.000Z",
        p_to: "2026-07-02T04:00:00.000Z",
        p_branch_id: BRANCH_ID,
      });
      expect(calls.find((call) => call.name === "fn_best_sellers")?.args?.p_limit).toBe(
        50,
      );
    });

    it("runs org-wide RPCs for org_admin", async () => {
      const { client, calls } = makeFakeClient();
      const result = await loadReportingDashboard(client, makeContext("org_admin"), {
        startDate: "2026-01-15",
        endDate: "2026-01-15",
      });

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.data.comparisonAvailable).toBe(true);
      expect(result.data.pendingOperations).toEqual({
        pendingTransfers: 2,
        pendingPurchaseOrders: 1,
      });
      expect(calls.map((call) => call.name).sort()).toEqual(
        [
          "fn_best_sellers",
          "fn_branch_comparison",
          "fn_daily_sales_trend",
          "fn_low_stock_summary",
          "fn_pending_operations",
          "fn_sales_summary",
        ].sort(),
      );
      expect(calls.find((call) => call.name === "fn_sales_summary")?.args).toEqual({
        p_from: "2026-01-15T05:00:00.000Z",
        p_to: "2026-01-16T05:00:00.000Z",
        p_branch_id: null,
      });
    });

    it("surfaces RPC errors and short-circuits on invalid ranges", async () => {
      const failed = makeFakeClient({
        fn_sales_summary: { data: null, error: { message: "db unavailable" } },
      });
      const failedResult = await loadReportingDashboard(
        failed.client,
        makeContext("org_admin"),
        { startDate: "2026-07-01", endDate: "2026-07-01" },
      );
      expect(failedResult.ok).toBe(false);
      if (!failedResult.ok) {
        expect(failedResult.message).toContain("Reporting query failed: db unavailable");
      }

      const invalid = makeFakeClient();
      const invalidResult = await loadReportingDashboard(
        invalid.client,
        makeContext("org_admin"),
        { startDate: "bad-date", endDate: "2026-07-01" },
      );
      expect(invalidResult.ok).toBe(false);
      expect(invalid.calls).toEqual([]);
    });
  });
});
