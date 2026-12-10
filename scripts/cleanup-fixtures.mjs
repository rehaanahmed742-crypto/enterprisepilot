#!/usr/bin/env node
import postgres from "postgres";
import { loadRunnerEnvFile, validateDevelopmentTargetGuard } from "./env-loader.mjs";
import { createServiceRoleClient, listAllAuthUsers } from "./supabase-admin-helpers.mjs";

const DISPOSABLE_ORG_PREFIX = "ep-test-";
const DISPOSABLE_EMAIL_SUFFIX = "@ep-test.enterprisepilot.test";
const DEMO_ORG_SLUGS = new Set(["demo-org-a", "demo-org-b"]);
const DEMO_EMAIL_SUFFIX = "@demo.enterprisepilot.test";

async function main() {
  loadRunnerEnvFile();
  const includeDemo = process.argv.includes("--include-demo");
  const dryRun = process.argv.includes("--dry-run");

  const guard = validateDevelopmentTargetGuard({
    requireDbUrl: true,
    requireServiceRole: true,
  });
  if (
    guard.dbMeta &&
    typeof guard.dbMeta === "object" &&
    "isTransactionPooler" in guard.dbMeta &&
    guard.dbMeta.isTransactionPooler
  ) {
    throw new Error(
      "Transaction pooler port 6543 is unsupported for cleanup transactions; use port 5432.",
    );
  }

  const { supabase } = createServiceRoleClient();
  const bootstrapEmail = process.env.EP_BOOTSTRAP_ADMIN_EMAIL?.trim().toLowerCase() ?? "";
  const bootstrapOrgSlug =
    process.env.EP_BOOTSTRAP_ORG_SLUG?.trim().toLowerCase() || "enterprisepilot-primary";

  const dbUrl = process.env.SUPABASE_DB_URL.trim();
  const sql = postgres(dbUrl, {
    ssl: "require",
    max: 1,
    connect_timeout: 15,
    prepare: false,
  });

  try {
    const allOrgs = await sql`
      SELECT id, slug
      FROM public.organizations
      ORDER BY slug ASC
    `;

    const targetOrgs = allOrgs.filter((org) => {
      if (org.slug === bootstrapOrgSlug) return false;
      if (org.slug.startsWith(DISPOSABLE_ORG_PREFIX)) return true;
      if (includeDemo && DEMO_ORG_SLUGS.has(org.slug)) return true;
      return false;
    });

    const authUsers = await listAllAuthUsers(supabase);
    const targetUsers = authUsers.filter((user) => {
      const email = (user.email ?? "").trim().toLowerCase();
      const identityKind = user.user_metadata?.identity_kind;
      if (!email) return false;
      if (bootstrapEmail && email === bootstrapEmail) return false;
      if (identityKind === "bootstrap_admin") return false;
      if (email.endsWith(DISPOSABLE_EMAIL_SUFFIX)) {
        return identityKind === "disposable_test";
      }
      if (includeDemo && email.endsWith(DEMO_EMAIL_SUFFIX)) {
        return identityKind === "demo_fixture";
      }
      return false;
    });

    console.log(
      `[db:cleanup] target=${guard.apiProjectRef ?? guard.supabaseUrlHost} includeDemo=${includeDemo} dryRun=${dryRun} matchedOrgs=${targetOrgs.length} matchedUsers=${targetUsers.length}`,
    );

    if (dryRun) {
      console.log(
        "[db:cleanup --dry-run] orgSlugs=",
        targetOrgs.map((o) => o.slug),
        "userCount=",
        targetUsers.length,
      );
      return;
    }

    const orgIds = targetOrgs.map((o) => o.id);
    if (orgIds.length > 0) {
      const existingTablesRows = await sql`
        SELECT tablename
        FROM pg_catalog.pg_tables
        WHERE schemaname = 'public'
      `;
      const existingTables = new Set(existingTablesRows.map((row) => row.tablename));

      // Ordered child-to-parent cleanup across Stages 05-12 tables with safe immutability toggle.
      const immutableTableTriggers = [
        ["audit_logs", "trg_audit_logs_immutable"],
        ["stock_ledger", "trg_stock_ledger_immutable"],
        ["sales", "trg_sales_immutable"],
        ["sale_items", "trg_sale_items_immutable"],
        ["returns", "trg_returns_immutable"],
        ["return_items", "trg_return_items_immutable"],
        ["goods_receipts", "trg_goods_receipts_immutable"],
        ["goods_receipt_items", "trg_goods_receipt_items_immutable"],
        ["agent_runs", "trg_agent_runs_immutable"],
        ["agent_steps", "trg_agent_steps_immutable"],
        ["proposal_versions", "trg_proposal_versions_immutable"],
        ["proposal_approvals", "trg_proposal_approvals_immutable"],
        ["proposal_executions", "trg_proposal_executions_immutable"],
      ];

      const orderedDeletionTables = [
        "audit_logs",
        "proposal_executions",
        "proposal_approvals",
        "proposal_versions",
        "goods_receipt_items",
        "goods_receipts",
        "return_items",
        "returns",
        "sale_items",
        "sales",
        "transfer_items",
        "transfers",
        "purchase_order_items",
        "purchase_orders",
        "proposals",
        "agent_steps",
        "agent_runs",
        "stock_ledger",
        "branch_stock",
        "supplier_products",
        "suppliers",
        "products",
        "idempotency_keys",
        "member_branch_assignments",
        "organization_memberships",
        "branches",
      ];

      await sql.begin(async (tx) => {
        for (const [table, trigger] of immutableTableTriggers) {
          if (existingTables.has(table)) {
            await tx.unsafe(`ALTER TABLE public.${table} DISABLE TRIGGER ${trigger}`);
          }
        }
        try {
          for (const table of orderedDeletionTables) {
            if (existingTables.has(table)) {
              await tx.unsafe(
                `DELETE FROM public.${table} WHERE organization_id = ANY($1::uuid[])`,
                [orgIds],
              );
            }
          }
          if (existingTables.has("organizations")) {
            await tx`
              DELETE FROM public.organizations
              WHERE id = ANY(${orgIds}::uuid[])
            `;
          }
        } finally {
          for (const [table, trigger] of immutableTableTriggers) {
            if (existingTables.has(table)) {
              await tx.unsafe(`ALTER TABLE public.${table} ENABLE TRIGGER ${trigger}`);
            }
          }
        }
      });
    }

    let deletedUsers = 0;
    for (const user of targetUsers) {
      const { error } = await supabase.auth.admin.deleteUser(user.id);
      if (error) {
        throw new Error(`Failed deleting fixture user ${user.email}: ${error.message}`);
      }
      deletedUsers += 1;
    }

    console.log(
      `[db:cleanup] removedOrgs=${orgIds.length} removedAuthUsers=${deletedUsers}`,
    );
  } finally {
    await sql.end({ timeout: 5 });
  }
}

main().catch((err) => {
  console.error("[db:cleanup error]", err?.message ?? String(err));
  process.exit(1);
});
