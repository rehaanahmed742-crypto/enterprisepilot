#!/usr/bin/env node
import { isPlaceholderValue, loadRunnerEnvFile } from "./env-loader.mjs";
import {
  createServiceRoleClient,
  ensureAuthUser,
  ensureBranch,
  ensureMembershipWithBranches,
  ensureOrganization,
} from "./supabase-admin-helpers.mjs";

const DEMO_ORGS = {
  orgA: {
    name: "Northstar Retail Group (Demo)",
    slug: "demo-org-a",
    currencyCode: "USD",
    currencyMinorUnits: 2,
    timezone: "America/New_York",
    branches: [
      { code: "BR-NYC", name: "Manhattan Flagship" },
      { code: "BR-BKN", name: "Brooklyn Warehouse" },
      { code: "BR-BOS", name: "Boston Commons" },
    ],
  },
  orgB: {
    name: "Beacon Crest Supply (Demo Isolation)",
    slug: "demo-org-b",
    currencyCode: "USD",
    currencyMinorUnits: 2,
    timezone: "America/Chicago",
    branches: [{ code: "BR-ORD", name: "Chicago Loop" }],
  },
};

const DEMO_USERS = [
  {
    email: "admin.primary@demo.enterprisepilot.test",
    fullName: "Nadia Vance (Demo Admin Primary)",
    orgKey: "orgA",
    role: "org_admin",
    branchCodes: [],
  },
  {
    email: "admin.peer@demo.enterprisepilot.test",
    fullName: "Devon Patel (Demo Admin Peer)",
    orgKey: "orgA",
    role: "org_admin",
    branchCodes: [],
  },
  {
    email: "mgr.nyc@demo.enterprisepilot.test",
    fullName: "Elena Brooks (Demo NYC Manager)",
    orgKey: "orgA",
    role: "branch_manager",
    branchCodes: ["BR-NYC"],
  },
  {
    email: "mgr.bkn@demo.enterprisepilot.test",
    fullName: "Marcus Chen (Demo Brooklyn Manager)",
    orgKey: "orgA",
    role: "branch_manager",
    branchCodes: ["BR-BKN"],
  },
  {
    email: "proc.primary@demo.enterprisepilot.test",
    fullName: "Sonia Alvarez (Demo Procurement Primary)",
    orgKey: "orgA",
    role: "procurement_manager",
    branchCodes: [],
  },
  {
    email: "proc.peer@demo.enterprisepilot.test",
    fullName: "Tariq Hassan (Demo Procurement Peer)",
    orgKey: "orgA",
    role: "procurement_manager",
    branchCodes: [],
  },
  {
    email: "sales.nyc@demo.enterprisepilot.test",
    fullName: "Claire Foster (Demo NYC Sales)",
    orgKey: "orgA",
    role: "sales_staff",
    branchCodes: ["BR-NYC"],
  },
  {
    email: "sales.multi@demo.enterprisepilot.test",
    fullName: "Jordan Reed (Demo Multi-Branch Sales)",
    orgKey: "orgA",
    role: "sales_staff",
    branchCodes: ["BR-NYC", "BR-BKN"],
  },
  {
    email: "analyst.org@demo.enterprisepilot.test",
    fullName: "Priya Nair (Demo Analyst)",
    orgKey: "orgA",
    role: "read_only_analyst",
    branchCodes: [],
  },
  {
    email: "admin.orgb@demo.enterprisepilot.test",
    fullName: "Owen Gallagher (Demo Org B Admin)",
    orgKey: "orgB",
    role: "org_admin",
    branchCodes: [],
  },
  {
    email: "sales.orgb@demo.enterprisepilot.test",
    fullName: "Hannah Kim (Demo Org B Sales)",
    orgKey: "orgB",
    role: "sales_staff",
    branchCodes: ["BR-ORD"],
  },
];

async function main() {
  loadRunnerEnvFile();
  const { supabase, guard } = createServiceRoleClient();

  const password = process.env.EP_TEST_USER_PASSWORD?.trim();
  if (!password || isPlaceholderValue(password) || password.length < 12) {
    throw new Error(
      "Missing, placeholder, or weak EP_TEST_USER_PASSWORD (minimum 12 characters) in private runtime .env.local.",
    );
  }

  const bootstrapSlug = process.env.EP_BOOTSTRAP_ORG_SLUG?.trim().toLowerCase();
  if (bootstrapSlug === "demo-org-a" || bootstrapSlug === "demo-org-b") {
    throw new Error(
      `EP_BOOTSTRAP_ORG_SLUG ("${bootstrapSlug}") collides with demo fixture organizations; use a separate bootstrap org slug.`,
    );
  }

  const bootstrapEmail = process.env.EP_BOOTSTRAP_ADMIN_EMAIL?.trim().toLowerCase();
  if (bootstrapEmail && DEMO_USERS.some((u) => u.email === bootstrapEmail)) {
    throw new Error(
      `EP_BOOTSTRAP_ADMIN_EMAIL ("${bootstrapEmail}") collides with synthetic demo user accounts.`,
    );
  }

  const orgRecords = {};
  const branchMaps = {};

  for (const [key, spec] of Object.entries(DEMO_ORGS)) {
    const { organization } = await ensureOrganization(supabase, spec);
    orgRecords[key] = organization;
    branchMaps[key] = new Map();

    for (const branchSpec of spec.branches) {
      const { branch } = await ensureBranch(supabase, {
        organizationId: organization.id,
        code: branchSpec.code,
        name: branchSpec.name,
        isActive: true,
      });
      branchMaps[key].set(branchSpec.code, branch.id);
    }
  }

  let provisionedCount = 0;
  for (const spec of DEMO_USERS) {
    const org = orgRecords[spec.orgKey];
    const branchIds = spec.branchCodes.map((code) => {
      const id = branchMaps[spec.orgKey].get(code);
      if (!id) {
        throw new Error(`Unknown branch code ${code} for ${spec.orgKey}`);
      }
      return id;
    });

    const { user } = await ensureAuthUser(supabase, {
      email: spec.email,
      password,
      fullName: spec.fullName,
      identityKind: "demo_fixture",
      fixtureScope: "persistent_demo",
    });

    await ensureMembershipWithBranches(supabase, {
      organizationId: org.id,
      userId: user.id,
      role: spec.role,
      branchIds,
      isActive: true,
    });
    provisionedCount += 1;
  }

  // Record a deterministic initial synthetic audit event per org if none exist yet
  for (const [key, org] of Object.entries(orgRecords)) {
    const { count, error: countErr } = await supabase
      .from("audit_logs")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", org.id);

    if (countErr) {
      throw new Error(
        `Failed inspecting audit_logs for ${org.slug}: ${countErr.message}`,
      );
    }

    if ((count ?? 0) === 0) {
      const firstBranchId = [...branchMaps[key].values()][0] ?? null;
      const adminEmail =
        key === "orgA"
          ? "admin.primary@demo.enterprisepilot.test"
          : "admin.orgb@demo.enterprisepilot.test";
      const { data: adminProfile } = await supabase
        .from("user_profiles")
        .select("id")
        .eq("email", adminEmail)
        .single();

      if (adminProfile) {
        const { error: auditErr } = await supabase.from("audit_logs").insert({
          organization_id: org.id,
          branch_id: firstBranchId,
          actor_id: adminProfile.id,
          actor_role: "org_admin",
          entity_type: "branch",
          entity_id: firstBranchId ?? org.id,
          action: "fixture.demo_seeded",
          before_state: null,
          after_state: {
            org_slug: org.slug,
            branch_count: branchMaps[key].size,
          },
        });
        if (auditErr) {
          throw new Error(
            `Failed seeding audit row for ${org.slug}: ${auditErr.message}`,
          );
        }
      }
    }
  }

  // Stage 06+ idempotent catalog and initial stock seed when products table exists.
  const { error: prodCheckErr } = await supabase
    .from("products")
    .select("id", { head: true, count: "exact" });

  if (!prodCheckErr) {
    const orgASeeds = [
      {
        sku: "SKU-ESP-001",
        name: "Commercial Espresso Group Gasket",
        category: "Parts",
        unit_price_minor: 2450,
        reorder_threshold: 8,
        stock: { "BR-NYC": 18, "BR-BKN": 42, "BR-BOS": 14 },
      },
      {
        sku: "SKU-GRN-002",
        name: "Steel Burr Set 64mm",
        category: "Parts",
        unit_price_minor: 8900,
        reorder_threshold: 5,
        stock: { "BR-NYC": 2, "BR-BKN": 25, "BR-BOS": 7 },
      },
      {
        sku: "SKU-FLT-003",
        name: "Paper Micro-Filters (100 Pack)",
        category: "Consumables",
        unit_price_minor: 1150,
        reorder_threshold: 10,
        stock: { "BR-NYC": 30, "BR-BKN": 50, "BR-BOS": 12 },
      },
      {
        sku: "SKU-SCL-004",
        name: "Barista Precision Scale 0.1g",
        category: "Equipment",
        unit_price_minor: 14500,
        reorder_threshold: 4,
        stock: { "BR-NYC": 3, "BR-BKN": 15, "BR-BOS": 6 },
      },
    ];

    const orgBSeeds = [
      {
        sku: "ORGB-SKU-001",
        name: "Org B Acoustic Panel Standard",
        category: "Fixtures",
        unit_price_minor: 6400,
        reorder_threshold: 5,
        stock: { "BR-ORD": 16 },
      },
    ];

    const seedCatalogForOrg = async (orgId, adminEmail, branchMap, items) => {
      const { data: adminProfile } = await supabase
        .from("user_profiles")
        .select("id")
        .eq("email", adminEmail)
        .single();
      if (!adminProfile) return;

      for (const item of items) {
        const { data: existingProd } = await supabase
          .from("products")
          .select("id")
          .eq("organization_id", orgId)
          .eq("sku", item.sku)
          .maybeSingle();

        let productId = existingProd?.id ?? null;
        if (!productId) {
          const { data: inserted, error: insErr } = await supabase
            .from("products")
            .insert({
              organization_id: orgId,
              sku: item.sku,
              name: item.name,
              category: item.category,
              unit_price_minor: item.unit_price_minor,
              reorder_threshold: item.reorder_threshold,
              is_active: true,
              created_by: adminProfile.id,
              updated_by: adminProfile.id,
            })
            .select("id")
            .single();
          if (insErr) {
            throw new Error(`Failed seeding SKU ${item.sku}: ${insErr.message}`);
          }
          productId = inserted.id;
        }

        for (const [branchCode, qty] of Object.entries(item.stock)) {
          const branchId = branchMap.get(branchCode);
          if (!branchId || !productId) continue;

          const { count: ledgerCount } = await supabase
            .from("stock_ledger")
            .select("id", { count: "exact", head: true })
            .eq("organization_id", orgId)
            .eq("branch_id", branchId)
            .eq("product_id", productId);

          if ((ledgerCount ?? 0) === 0 && qty > 0) {
            const { error: stockErr } = await supabase.from("branch_stock").upsert(
              {
                organization_id: orgId,
                branch_id: branchId,
                product_id: productId,
                available_qty: qty,
                in_transit_qty: 0,
              },
              { onConflict: "organization_id,branch_id,product_id" },
            );
            if (stockErr) {
              throw new Error(
                `Failed seeding branch stock (${item.sku}): ${stockErr.message}`,
              );
            }

            const { error: ledgerErr } = await supabase.from("stock_ledger").insert({
              organization_id: orgId,
              branch_id: branchId,
              product_id: productId,
              available_delta: qty,
              in_transit_delta: 0,
              reason_code: "INITIAL_LOAD",
              source_type: "MANUAL_ADJUSTMENT",
              source_id: productId,
              actor_id: adminProfile.id,
              notes: "Initial deterministic demo seed stock",
            });
            if (ledgerErr) {
              throw new Error(
                `Failed seeding stock ledger (${item.sku}): ${ledgerErr.message}`,
              );
            }
          }
        }
      }
    };

    await seedCatalogForOrg(
      orgRecords.orgA.id,
      "admin.primary@demo.enterprisepilot.test",
      branchMaps.orgA,
      orgASeeds,
    );
    await seedCatalogForOrg(
      orgRecords.orgB.id,
      "admin.orgb@demo.enterprisepilot.test",
      branchMaps.orgB,
      orgBSeeds,
    );
  }

  console.log(
    `[db:seed] ok target=${guard.apiProjectRef ?? guard.supabaseUrlHost} orgA=${orgRecords.orgA.slug} (3 branches) orgB=${orgRecords.orgB.slug} (1 branch) demoUsers=${provisionedCount}`,
  );
}

main().catch((err) => {
  console.error("[db:seed error]", err?.message ?? String(err));
  process.exit(1);
});
