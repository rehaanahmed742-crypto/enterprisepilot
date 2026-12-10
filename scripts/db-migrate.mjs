#!/usr/bin/env node
import path from "node:path";
import postgres from "postgres";
import { inspectRemoteTarget, loadLocalMigrationFiles } from "./db-target.mjs";
import { loadRunnerEnvFile } from "./env-loader.mjs";

const MIGRATION_LOCK_KEY = 84290501;

async function main() {
  loadRunnerEnvFile();
  const checkOnly = process.argv.includes("--dry-run");
  const untilArg = process.argv.find((arg) => arg.startsWith("--until="));
  const maxVersion = untilArg ? untilArg.slice("--until=".length).trim() : null;

  const target = await inspectRemoteTarget({ checkMigrations: true });
  if (!target.ready) {
    console.error(`[db:migrate blocked] ${target.reason}`);
    process.exit(1);
  }

  if (!target.canCreatePublic) {
    console.error(
      `[db:migrate blocked] Database user "${target.dbUser}" lacks CREATE privilege on schema public.`,
    );
    process.exit(1);
  }

  if (!target.canBypassRls) {
    console.error(
      `[db:migrate blocked] Database user "${target.dbUser}" lacks BYPASSRLS; SECURITY DEFINER helpers require rolbypassrls with FORCE ROW LEVEL SECURITY.`,
    );
    process.exit(1);
  }

  if (target.unexpectedPublicTables.length > 0) {
    console.error(
      `[db:migrate blocked] Target database contains unexpected non-EnterprisePilot tables in public: ${target.unexpectedPublicTables.join(", ")}. Refusing to overwrite or reset an existing database.`,
    );
    process.exit(1);
  }

  if (target.modifiedAppliedMigrations.length > 0) {
    console.error(
      `[db:migrate blocked] Previously applied migration file(s) changed on disk: ${target.modifiedAppliedMigrations.join(", ")}. Do not rewrite applied migrations; create an explicit follow-up migration.`,
    );
    process.exit(1);
  }

  if (target.outOfOrderMigrations.length > 0) {
    console.error(
      `[db:migrate blocked] Out-of-order pending migration(s) older than applied versions: ${target.outOfOrderMigrations.join(", ")}.`,
    );
    process.exit(1);
  }

  const targetPending = target.pendingMigrations.filter((fileName) => {
    if (!maxVersion) return true;
    const version = fileName.split("_")[0] ?? "";
    return version <= maxVersion;
  });

  console.log(
    `[db:migrate] verified target projectRef=${target.projectRef} host=${target.dbHost} db=${target.databaseName} existingTables=${target.existingPublicTables.length} applied=${target.appliedMigrations.length} pending=${targetPending.length}`,
  );

  if (targetPending.length === 0) {
    console.log("[db:migrate] all requested migrations are already applied.");
    return;
  }

  if (checkOnly) {
    console.log(`[db:migrate --dry-run] pending migrations: ${targetPending.join(", ")}`);
    return;
  }

  const dbUrl = process.env.SUPABASE_DB_URL.trim();
  const sql = postgres(dbUrl, {
    ssl: "require",
    max: 1,
    connect_timeout: 15,
    prepare: false,
  });

  let lockAcquired = false;
  try {
    await sql`SELECT pg_catalog.pg_advisory_lock(${MIGRATION_LOCK_KEY})`;
    lockAcquired = true;

    await sql`CREATE SCHEMA IF NOT EXISTS supabase_migrations`;
    await sql`
      CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations (
        version text PRIMARY KEY,
        statements text[],
        name text
      )
    `;
    await sql`
      CREATE TABLE IF NOT EXISTS supabase_migrations.ep_migration_checksums (
        version text PRIMARY KEY,
        name text NOT NULL,
        sha256 text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `;

    const migrationsDir = path.join(process.cwd(), "supabase", "migrations");
    const localMigrations = loadLocalMigrationFiles(migrationsDir).filter(
      (mig) => !maxVersion || mig.version <= maxVersion,
    );

    const appliedRows = await sql`
      SELECT version
      FROM supabase_migrations.schema_migrations
      ORDER BY version ASC
    `;
    const appliedSet = new Set(appliedRows.map((r) => r.version));
    const highestApplied =
      appliedRows.length > 0 ? appliedRows[appliedRows.length - 1].version : null;

    const storedRows = await sql`
      SELECT version, sha256
      FROM supabase_migrations.ep_migration_checksums
    `;
    const storedChecksums = new Map(storedRows.map((r) => [r.version, r.sha256]));

    for (const mig of localMigrations) {
      if (appliedSet.has(mig.version)) {
        const recorded = storedChecksums.get(mig.version);
        if (recorded && recorded !== mig.sha256) {
          throw new Error(
            `Applied migration ${mig.fileName} checksum mismatch; refusing silent modification.`,
          );
        }
        continue;
      }

      if (highestApplied && mig.version < highestApplied) {
        throw new Error(
          `Out-of-order migration ${mig.fileName} (${mig.version} < ${highestApplied}) refused.`,
        );
      }

      console.log(`[db:migrate] applying ${mig.fileName} ...`);
      await sql.begin(async (tx) => {
        await tx.unsafe(mig.content);
        await tx`
          INSERT INTO supabase_migrations.schema_migrations (version, name)
          VALUES (${mig.version}, ${mig.name})
        `;
        await tx`
          INSERT INTO supabase_migrations.ep_migration_checksums (version, name, sha256)
          VALUES (${mig.version}, ${mig.name}, ${mig.sha256})
        `;
      });
      console.log(`[db:migrate] applied ${mig.fileName}`);
    }
  } finally {
    if (lockAcquired) {
      await sql`SELECT pg_catalog.pg_advisory_unlock(${MIGRATION_LOCK_KEY})`.catch(
        () => {},
      );
    }
    await sql.end({ timeout: 5 });
  }
}

main().catch((err) => {
  console.error("[db:migrate error]", err?.message ?? String(err));
  process.exit(1);
});
