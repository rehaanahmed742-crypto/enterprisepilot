#!/usr/bin/env node
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import postgres from "postgres";
import {
  classifySupabaseKey,
  extractSupabaseProjectRef,
  inspectDbUrlMetadata,
  isPlaceholderValue,
  loadRunnerEnvFile,
  resolvePublicSupabaseKey,
  resolveServiceRoleKey,
} from "./env-loader.mjs";

const MIGRATION_FILE_RE = /^(\d+)_([a-z0-9_]+)\.sql$/i;

export function sha256Text(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function loadLocalMigrationFiles(migrationsDir) {
  if (!existsSync(migrationsDir)) {
    return [];
  }
  const files = readdirSync(migrationsDir)
    .filter((name) => name.endsWith(".sql"))
    .sort();

  const seenVersions = new Set();
  return files.map((fileName) => {
    const match = fileName.match(MIGRATION_FILE_RE);
    if (!match) {
      throw new Error(
        `Invalid migration filename "${fileName}". Expected <numeric_version>_<name>.sql.`,
      );
    }
    const version = match[1];
    const name = match[2];
    if (seenVersions.has(version)) {
      throw new Error(`Duplicate migration version prefix "${version}" in ${fileName}.`);
    }
    seenVersions.add(version);
    const content = readFileSync(path.join(migrationsDir, fileName), "utf8");
    if (!content.trim()) {
      throw new Error(`Migration file "${fileName}" is empty.`);
    }
    return {
      fileName,
      version,
      name,
      content,
      sha256: sha256Text(content),
    };
  });
}

export async function inspectRemoteTarget({ checkMigrations = true } = {}) {
  const { loaded, envPath } = loadRunnerEnvFile();

  const missing = [];
  const invalid = [];
  const targetEnv = (process.env.SUPABASE_TARGET_ENV ?? "").trim();
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const publicKey = resolvePublicSupabaseKey();
  const serviceRole = resolveServiceRoleKey();
  const dbUrl = process.env.SUPABASE_DB_URL?.trim();

  if (targetEnv !== "development") missing.push("SUPABASE_TARGET_ENV=development");
  if (!supabaseUrl || isPlaceholderValue(supabaseUrl)) {
    missing.push("NEXT_PUBLIC_SUPABASE_URL");
  }

  const publicKind = classifySupabaseKey(publicKey);
  if (!publicKey || isPlaceholderValue(publicKey)) {
    missing.push("NEXT_PUBLIC_SUPABASE_ANON_KEY");
  } else if (publicKind !== "public") {
    invalid.push(
      publicKind === "privileged"
        ? "NEXT_PUBLIC_SUPABASE_ANON_KEY (privileged key rejected in public variable)"
        : "NEXT_PUBLIC_SUPABASE_ANON_KEY (unsupported key format)",
    );
  }

  const serviceKind = classifySupabaseKey(serviceRole);
  if (!serviceRole || isPlaceholderValue(serviceRole)) {
    missing.push("SUPABASE_SERVICE_ROLE_KEY");
  } else if (serviceKind !== "privileged") {
    invalid.push(
      serviceKind === "public"
        ? "SUPABASE_SERVICE_ROLE_KEY (public key rejected in privileged variable)"
        : "SUPABASE_SERVICE_ROLE_KEY (unsupported key format)",
    );
  }

  if (!dbUrl || isPlaceholderValue(dbUrl)) missing.push("SUPABASE_DB_URL");

  if (missing.length > 0 || invalid.length > 0) {
    return {
      ready: false,
      envFileLoaded: loaded,
      envPath,
      missing,
      invalid,
      reason: [
        missing.length > 0 ? `Missing settings: ${missing.join(", ")}` : null,
        invalid.length > 0 ? `Invalid key formats: ${invalid.join(", ")}` : null,
      ]
        .filter(Boolean)
        .join("; "),
    };
  }

  const apiRef = extractSupabaseProjectRef(supabaseUrl);
  const dbMeta = inspectDbUrlMetadata(dbUrl);
  if (!dbMeta.valid) {
    return {
      ready: false,
      envFileLoaded: loaded,
      envPath,
      missing: [],
      invalid: ["SUPABASE_DB_URL"],
      reason: dbMeta.reason,
    };
  }

  if (dbMeta.isLocalHost) {
    return {
      ready: false,
      envFileLoaded: loaded,
      envPath,
      missing: [],
      invalid: ["SUPABASE_DB_URL"],
      reason: `Local database host (${dbMeta.host}) rejected; configure a hosted Supabase Development project.`,
    };
  }

  if (dbMeta.isTransactionPooler) {
    return {
      ready: false,
      envFileLoaded: loaded,
      envPath,
      missing: [],
      invalid: ["SUPABASE_DB_URL"],
      reason:
        "Transaction pooler port 6543 cannot run session advisory locks or DDL migrations; use direct/session port 5432.",
    };
  }

  if (dbMeta.isPoolerHost && apiRef && !dbMeta.projectRef) {
    return {
      ready: false,
      envFileLoaded: loaded,
      envPath,
      missing: [],
      invalid: ["SUPABASE_DB_URL"],
      reason:
        "Pooler SUPABASE_DB_URL must use the postgres.<project-ref> user form; plain postgres user does not identify the tenant.",
    };
  }

  if (apiRef && dbMeta.projectRef && apiRef !== dbMeta.projectRef) {
    return {
      ready: false,
      envFileLoaded: loaded,
      envPath,
      missing: [],
      invalid: ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_DB_URL"],
      reason: `Target mismatch between API project ref (${apiRef}) and DB URL ref (${dbMeta.projectRef}).`,
    };
  }

  const sql = postgres(dbUrl, {
    ssl: "require",
    max: 1,
    connect_timeout: 15,
    prepare: false,
  });

  try {
    const [identity] = await sql`
      SELECT
        current_database() AS database_name,
        current_user AS db_user,
        version() AS pg_version,
        has_schema_privilege(current_user, 'public', 'CREATE') AS can_create_public,
        COALESCE(
          (
            SELECT (r.rolbypassrls OR r.rolsuper)
            FROM pg_catalog.pg_roles r
            WHERE r.rolname = current_user
          ),
          false
        ) AS can_bypass_rls
    `;

    const publicTables = await sql`
      SELECT tablename
      FROM pg_catalog.pg_tables
      WHERE schemaname = 'public'
      ORDER BY tablename ASC
    `;

    const privateTables = await sql`
      SELECT tablename
      FROM pg_catalog.pg_tables
      WHERE schemaname = 'private'
      ORDER BY tablename ASC
    `;

    const functionOwners = await sql`
      SELECT
        n.nspname || '.' || p.proname AS fn_name,
        r.rolname AS owner_name,
        (r.rolbypassrls OR r.rolsuper) AS owner_bypasses_rls,
        p.prosecdef AS is_security_definer
      FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
      JOIN pg_catalog.pg_roles r ON r.oid = p.proowner
      WHERE (n.nspname = 'private' AND p.proname IN ('current_membership', 'has_branch_access', 'shares_organization_with', 'sync_user_profile_from_auth'))
         OR (n.nspname = 'public' AND p.proname IN ('fn_manage_membership', 'fn_upsert_branch'))
      ORDER BY fn_name ASC
    `;

    const [migTableExists] = await sql`
      SELECT EXISTS (
        SELECT 1
        FROM pg_catalog.pg_tables
        WHERE schemaname = 'supabase_migrations'
          AND tablename = 'schema_migrations'
      ) AS exists
    `;

    let appliedMigrations = [];
    if (migTableExists?.exists) {
      const rows = await sql`
        SELECT version, name
        FROM supabase_migrations.schema_migrations
        ORDER BY version ASC
      `;
      appliedMigrations = rows.map((r) => ({ version: r.version, name: r.name }));
    }

    const [checksumTableExists] = await sql`
      SELECT EXISTS (
        SELECT 1
        FROM pg_catalog.pg_tables
        WHERE schemaname = 'supabase_migrations'
          AND tablename = 'ep_migration_checksums'
      ) AS exists
    `;

    const storedChecksums = new Map();
    if (checksumTableExists?.exists) {
      const rows = await sql`
        SELECT version, sha256
        FROM supabase_migrations.ep_migration_checksums
      `;
      for (const row of rows) {
        storedChecksums.set(row.version, row.sha256);
      }
    }

    const migrationsDir = path.join(process.cwd(), "supabase", "migrations");
    const localMigrations = checkMigrations ? loadLocalMigrationFiles(migrationsDir) : [];

    const appliedSet = new Set(appliedMigrations.map((m) => m.version));
    const highestAppliedVersion =
      appliedMigrations.length > 0
        ? appliedMigrations[appliedMigrations.length - 1].version
        : null;

    const pendingMigrations = [];
    const modifiedAppliedMigrations = [];
    const outOfOrderMigrations = [];

    for (const mig of localMigrations) {
      if (!appliedSet.has(mig.version)) {
        if (highestAppliedVersion && mig.version < highestAppliedVersion) {
          outOfOrderMigrations.push(mig.fileName);
        }
        pendingMigrations.push(mig.fileName);
        continue;
      }
      const recordedSha = storedChecksums.get(mig.version);
      if (recordedSha && mig.sha256 !== recordedSha) {
        modifiedAppliedMigrations.push(mig.fileName);
      }
    }

    const knownEnterprisePilotTables = new Set([
      // Stage 05
      "organizations",
      "branches",
      "user_profiles",
      "organization_memberships",
      "member_branch_assignments",
      "audit_logs",
      // Stage 06
      "products",
      "branch_stock",
      "stock_ledger",
      "idempotency_keys",
      // Stage 07
      "sales",
      "sale_items",
      "returns",
      "return_items",
      // Stage 08
      "transfers",
      "transfer_items",
      // Stage 09
      "suppliers",
      "supplier_products",
      "purchase_orders",
      "purchase_order_items",
      "goods_receipts",
      "goods_receipt_items",
      // Stage 12
      "agent_runs",
      "agent_steps",
      "proposals",
      "proposal_versions",
      "proposal_approvals",
      "proposal_executions",
    ]);
    const existingPublicNames = publicTables.map((t) => t.tablename);
    const unexpectedTables = existingPublicNames.filter(
      (t) => !knownEnterprisePilotTables.has(t),
    );

    let orgCount = null;
    if (existingPublicNames.includes("organizations")) {
      const [countRow] =
        await sql`SELECT count(*)::integer AS cnt FROM public.organizations`;
      orgCount = countRow?.cnt ?? 0;
    }

    return {
      ready: true,
      envFileLoaded: loaded,
      targetEnv,
      projectRef: apiRef ?? dbMeta.projectRef ?? "custom",
      keyFormats: {
        publicKey: publicKey.startsWith("sb_publishable_")
          ? "publishable"
          : "legacy_anon_jwt",
        serviceRoleKey: serviceRole.startsWith("sb_secret_")
          ? "secret"
          : "legacy_service_role_jwt",
      },
      dbHost: dbMeta.host,
      dbPort: dbMeta.port,
      databaseName: identity?.database_name,
      dbUser: identity?.db_user,
      canCreatePublic: Boolean(identity?.can_create_public),
      canBypassRls: Boolean(identity?.can_bypass_rls),
      existingPublicTables: existingPublicNames,
      existingPrivateTables: privateTables.map((t) => t.tablename),
      unexpectedPublicTables: unexpectedTables,
      functionOwners: functionOwners.map((f) => ({
        name: f.fn_name,
        owner: f.owner_name,
        ownerBypassesRls: Boolean(f.owner_bypasses_rls),
        securityDefiner: Boolean(f.is_security_definer),
      })),
      existingOrganizationCount: orgCount,
      appliedMigrations,
      pendingMigrations,
      modifiedAppliedMigrations,
      outOfOrderMigrations,
    };
  } finally {
    await sql.end({ timeout: 5 });
  }
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) {
  inspectRemoteTarget()
    .then((report) => {
      console.log(JSON.stringify(report, null, 2));
      if (!report.ready) {
        process.exitCode = 1;
      }
    })
    .catch((err) => {
      console.error("[db:check error]", err?.message ?? String(err));
      process.exitCode = 1;
    });
}
