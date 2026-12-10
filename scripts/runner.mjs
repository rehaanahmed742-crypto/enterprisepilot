#!/usr/bin/env node
/**
 * Safe one-way source-to-runtime workflow for EnterprisePilot.
 *
 * Canonical editable source: /home/irfan/Antigravity projects/EnterprisePilot (ext4)
 * Native POSIX runtime dir:  /home/irfan/.local/share/enterprisepilot-runner (ext4)
 */

import { createHash } from "node:crypto";
import {
  accessSync,
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import net from "node:net";
import path from "node:path";
import {
  classifySupabaseKey,
  extractSupabaseProjectRef,
  isPlaceholderValue,
  loadRunnerEnvFile,
  resolvePublicSupabaseKey,
  resolveServiceRoleKey,
} from "./env-loader.mjs";

const DEFAULT_SOURCE_DIR = "/home/irfan/Antigravity projects/EnterprisePilot";
const DEFAULT_RUNNER_DIR = "/home/irfan/.local/share/enterprisepilot-runner";
const EXPECTED_USB_MOUNT = "/run/media/irfan/0ADF-7DAE";

const MARKER_FILE = ".enterprisepilot-runner-marker";
const MANIFEST_FILE = ".enterprisepilot-sync-manifest.json";
const PID_FILE = ".enterprisepilot-dev.pid";
const LOG_FILE = ".enterprisepilot-dev.log";

const FORBIDDEN_PATHS = new Set([
  "/",
  "/bin",
  "/boot",
  "/dev",
  "/etc",
  "/home",
  "/home/irfan",
  "/home/irfan/.local",
  "/home/irfan/.local/share",
  "/mnt",
  "/opt",
  "/root",
  "/run",
  "/run/media",
  "/run/media/irfan",
  "/run/media/irfan/0ADF-7DAE",
  "/storage",
  "/tmp",
  "/usr",
  "/var",
]);

const EXCLUDED_DIRS = new Set([
  ".git",
  "node_modules",
  ".next",
  "coverage",
  "playwright-report",
  "test-results",
  "blob-report",
  ".turbo",
  ".vercel",
  "out",
  "build",
  "dist",
]);

const PROTECTED_RUNTIME_FILES = new Set([MARKER_FILE, MANIFEST_FILE, PID_FILE, LOG_FILE]);

function fail(message, code = 1) {
  console.error(`[runner error] ${message}`);
  process.exit(code);
}

function normalizeAbsolute(rawPath, label) {
  if (!rawPath || typeof rawPath !== "string" || !rawPath.trim()) {
    fail(`${label} path is empty.`);
  }
  const trimmed = rawPath.trim();
  if (!path.isAbsolute(trimmed)) {
    fail(`${label} must be an absolute path (got: ${trimmed}).`);
  }
  const resolved = path.resolve(trimmed);
  if (FORBIDDEN_PATHS.has(resolved)) {
    fail(`${label} resolves to a forbidden system/mount parent path: ${resolved}`);
  }
  return resolved;
}

function isNested(parent, child) {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function isSecretOrExcludedFile(fileName) {
  if (PROTECTED_RUNTIME_FILES.has(fileName)) return true;
  if (fileName === ".env.example") return false;
  if (fileName === ".env" || fileName.startsWith(".env.")) return true;
  if (
    fileName.endsWith(".pem") ||
    fileName.endsWith(".key") ||
    fileName.endsWith(".tsbuildinfo")
  ) {
    return true;
  }
  return false;
}

function checkMountActive(mountPath) {
  const mountsText = readFileSync("/proc/mounts", "utf8");
  const lines = mountsText.split("\n");
  return lines.some((line) => {
    const parts = line.split(" ");
    return parts.length >= 2 && parts[1] === mountPath;
  });
}

function getFilesystemType(targetPath) {
  let probe = targetPath;
  while (!existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  const out = execFileSync("findmnt", ["-no", "FSTYPE", "-T", probe], {
    encoding: "utf8",
  }).trim();
  return out;
}

function sha256File(filePath) {
  const hash = createHash("sha256");
  hash.update(readFileSync(filePath));
  return hash.digest("hex");
}

function validatePaths() {
  const sourceDir = normalizeAbsolute(
    process.env.EP_SOURCE_DIR ?? DEFAULT_SOURCE_DIR,
    "Source",
  );
  const runnerDir = normalizeAbsolute(
    process.env.EP_RUNNER_DIR ?? DEFAULT_RUNNER_DIR,
    "Runner",
  );

  if (sourceDir === runnerDir) {
    fail(`Source and runner paths cannot be identical: ${sourceDir}`);
  }
  if (isNested(sourceDir, runnerDir) || isNested(runnerDir, sourceDir)) {
    fail(`Source (${sourceDir}) and runner (${runnerDir}) cannot overlap.`);
  }

  // Enforce USB mount check when targeting an external /run/media mount or explicit EP_EXPECTED_MOUNT
  const expectedMount = process.env.EP_EXPECTED_MOUNT ?? EXPECTED_USB_MOUNT;
  if (
    expectedMount &&
    (isNested(expectedMount, sourceDir) || sourceDir.startsWith("/run/media/"))
  ) {
    if (!isNested(expectedMount, sourceDir) || !checkMountActive(expectedMount)) {
      fail(
        `Expected external mount is not active for ${sourceDir}. Refusing to proceed or recreate mount path.`,
      );
    }
  }

  if (!existsSync(sourceDir)) {
    fail(`Source directory does not exist: ${sourceDir}`);
  }
  const sourceStat = lstatSync(sourceDir);
  if (!sourceStat.isDirectory() || sourceStat.isSymbolicLink()) {
    fail(`Source path must be a real directory: ${sourceDir}`);
  }
  try {
    accessSync(sourceDir, constants.R_OK);
  } catch {
    fail(`Source directory is not readable: ${sourceDir}`);
  }

  if (
    !existsSync(path.join(sourceDir, "AGENTS.md")) ||
    !existsSync(path.join(sourceDir, "docs", "ROADMAP.md"))
  ) {
    fail(
      `Source directory lacks EnterprisePilot sentinel files (AGENTS.md, docs/ROADMAP.md): ${sourceDir}`,
    );
  }

  const runnerFs = getFilesystemType(runnerDir);
  if (!runnerFs || ["exfat", "vfat", "msdos", "ntfs"].includes(runnerFs.toLowerCase())) {
    fail(
      `Runner directory must reside on a native POSIX filesystem (found "${runnerFs}" for ${runnerDir}).`,
    );
  }

  const markerPath = path.join(runnerDir, MARKER_FILE);
  if (existsSync(runnerDir)) {
    const runnerStat = lstatSync(runnerDir);
    if (!runnerStat.isDirectory() || runnerStat.isSymbolicLink()) {
      fail(`Runner path exists and is not a real directory: ${runnerDir}`);
    }
    const entries = readdirSync(runnerDir);
    if (entries.length > 0 && !existsSync(markerPath)) {
      fail(
        `Refusing to overwrite unrelated non-empty directory lacking ${MARKER_FILE}: ${runnerDir}`,
      );
    }
    if (existsSync(markerPath)) {
      let marker;
      try {
        marker = JSON.parse(readFileSync(markerPath, "utf8"));
      } catch {
        fail(`Corrupt runner marker at ${markerPath}.`);
      }
      if (marker?.project !== "EnterprisePilot") {
        fail(`Runner marker does not belong to EnterprisePilot: ${markerPath}`);
      }
      if (
        marker?.sourceDir !== sourceDir &&
        process.env.EP_ALLOW_FIXTURE_SOURCE !== "1"
      ) {
        fail(
          `Runner marker is bound to source "${marker?.sourceDir}", not "${sourceDir}". Refusing mixed source sync.`,
        );
      }
    }
  }

  return { sourceDir, runnerDir, runnerFs };
}

function ensureRunnerInitialized(sourceDir, runnerDir) {
  const markerPath = path.join(runnerDir, MARKER_FILE);
  if (!existsSync(runnerDir)) {
    mkdirSync(runnerDir, { recursive: true });
  }
  if (!existsSync(markerPath)) {
    writeFileSync(
      markerPath,
      JSON.stringify(
        {
          project: "EnterprisePilot",
          sourceDir,
          createdAt: new Date().toISOString(),
        },
        null,
        2,
      ) + "\n",
      "utf8",
    );
  }
}

function collectSourceFiles(sourceDir) {
  const files = new Map();

  function walk(currentDir) {
    const entries = readdirSync(currentDir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        continue;
      }
      const abs = path.join(currentDir, entry.name);
      const rel = path.relative(sourceDir, abs);
      if (entry.isDirectory()) {
        if (EXCLUDED_DIRS.has(entry.name)) continue;
        walk(abs);
      } else if (entry.isFile()) {
        if (isSecretOrExcludedFile(entry.name)) continue;
        files.set(rel, abs);
      }
    }
  }

  walk(sourceDir);
  return files;
}

function pruneEmptyCopiedDirs(runnerDir, candidateDirs) {
  const sorted = [...candidateDirs].sort((a, b) => b.length - a.length);
  for (const relDir of sorted) {
    if (!relDir || relDir === ".") continue;
    const top = relDir.split(path.sep)[0];
    if (EXCLUDED_DIRS.has(top)) continue;
    const absDir = path.join(runnerDir, relDir);
    if (!existsSync(absDir)) continue;
    try {
      if (readdirSync(absDir).length === 0) {
        rmSync(absDir, { recursive: true, force: false });
      }
    } catch {
      // ignore non-empty or concurrent changes
    }
  }
}

function syncSourceToRunner() {
  const { sourceDir, runnerDir, runnerFs } = validatePaths();
  ensureRunnerInitialized(sourceDir, runnerDir);

  const sourceFiles = collectSourceFiles(sourceDir);
  const manifestPath = path.join(runnerDir, MANIFEST_FILE);
  let previousFiles = [];
  if (existsSync(manifestPath)) {
    try {
      const parsed = JSON.parse(readFileSync(manifestPath, "utf8"));
      if (Array.isArray(parsed.files)) {
        previousFiles = parsed.files;
      }
    } catch {
      fail(`Corrupt sync manifest at ${manifestPath}.`);
    }
  }

  let copied = 0;
  let unchanged = 0;
  let removed = 0;

  for (const [relPath, srcAbs] of sourceFiles.entries()) {
    const destAbs = path.resolve(runnerDir, relPath);
    if (!isNested(runnerDir, destAbs)) {
      fail(`Path escape prevented during sync: ${relPath}`);
    }
    const destDir = path.dirname(destAbs);
    if (!existsSync(destDir)) {
      mkdirSync(destDir, { recursive: true });
    }
    if (!existsSync(destAbs) || sha256File(srcAbs) !== sha256File(destAbs)) {
      copyFileSync(srcAbs, destAbs);
      copied++;
    } else {
      unchanged++;
    }
  }

  const candidateEmptyDirs = new Set();
  for (const oldRel of previousFiles) {
    if (sourceFiles.has(oldRel)) continue;
    const top = oldRel.split(path.sep)[0];
    const base = path.basename(oldRel);
    if (EXCLUDED_DIRS.has(top) || isSecretOrExcludedFile(base)) continue;
    const targetAbs = path.resolve(runnerDir, oldRel);
    if (!isNested(runnerDir, targetAbs)) continue;
    if (existsSync(targetAbs) && statSync(targetAbs).isFile()) {
      rmSync(targetAbs);
      removed++;
      candidateEmptyDirs.add(path.dirname(oldRel));
    }
  }

  pruneEmptyCopiedDirs(runnerDir, candidateEmptyDirs);

  writeFileSync(
    manifestPath,
    JSON.stringify(
      {
        syncedAt: new Date().toISOString(),
        sourceDir,
        files: [...sourceFiles.keys()],
      },
      null,
      2,
    ) + "\n",
    "utf8",
  );

  // Verify manifest/lockfile agreement when present
  for (const lockName of ["package.json", "pnpm-lock.yaml"]) {
    const srcLock = path.join(sourceDir, lockName);
    const runLock = path.join(runnerDir, lockName);
    if (
      existsSync(srcLock) &&
      (!existsSync(runLock) || sha256File(srcLock) !== sha256File(runLock))
    ) {
      fail(`Parity mismatch on ${lockName} after sync.`);
    }
  }

  console.log(
    `[sync] ok (${runnerFs}) source=${sourceDir} -> runner=${runnerDir} copied=${copied} unchanged=${unchanged} removed=${removed}`,
  );
  return { sourceDir, runnerDir };
}

function hasIntegrationCredentials(runnerDir) {
  const previous = {
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    SUPABASE_SECRET_KEY: process.env.SUPABASE_SECRET_KEY,
    EP_TEST_USER_PASSWORD: process.env.EP_TEST_USER_PASSWORD,
  };
  const { loaded } = loadRunnerEnvFile(runnerDir);
  if (!loaded && !previous.NEXT_PUBLIC_SUPABASE_URL) {
    return false;
  }
  const ready =
    !isPlaceholderValue(process.env.NEXT_PUBLIC_SUPABASE_URL) &&
    Boolean(
      extractSupabaseProjectRef(process.env.NEXT_PUBLIC_SUPABASE_URL) ||
      process.env.NEXT_PUBLIC_SUPABASE_URL,
    ) &&
    classifySupabaseKey(resolvePublicSupabaseKey()) === "public" &&
    classifySupabaseKey(resolveServiceRoleKey()) === "privileged" &&
    !isPlaceholderValue(process.env.EP_TEST_USER_PASSWORD);

  // Restore caller process.env so runner never accidentally retains loaded secrets
  for (const [k, v] of Object.entries(previous)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  return ready;
}

function buildCleanRunnerEnv() {
  const cleanEnv = { ...process.env };
  for (const key of Object.keys(cleanEnv)) {
    if (
      key === "INIT_CWD" ||
      key.startsWith("npm_") ||
      key.startsWith("PNPM_") ||
      key.startsWith("pnpm_")
    ) {
      delete cleanEnv[key];
    }
  }
  return cleanEnv;
}

function runInRunner(runnerDir, command, args) {
  execFileSync(command, args, {
    cwd: runnerDir,
    stdio: "inherit",
    env: buildCleanRunnerEnv(),
  });
}

function isPortAvailable(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.once("listening", () => {
      server.close(() => resolve(true));
    });
    server.listen(port, "127.0.0.1");
  });
}

async function selectPort(preferred) {
  for (let port = preferred; port < preferred + 20; port++) {
    if (await isPortAvailable(port)) return port;
  }
  fail(`No free port available in range ${preferred}..${preferred + 19}`);
}

function isRunnerDevPidAlive(pid, runnerDir) {
  try {
    process.kill(pid, 0);
    const cmdline = readFileSync(`/proc/${pid}/cmdline`, "utf8").replace(/\0/g, " ");
    return cmdline.includes("next") || cmdline.includes(runnerDir);
  } catch {
    return false;
  }
}

async function startDev(detach) {
  const { runnerDir } = syncSourceToRunner();
  const pidPath = path.join(runnerDir, PID_FILE);
  if (existsSync(pidPath)) {
    const existingPid = Number.parseInt(readFileSync(pidPath, "utf8").trim(), 10);
    if (Number.isFinite(existingPid) && isRunnerDevPidAlive(existingPid, runnerDir)) {
      fail(
        `EnterprisePilot dev server already running (PID ${existingPid}). Run "pnpm run stop" first.`,
      );
    }
    rmSync(pidPath, { force: true });
  }

  const preferred = Number.parseInt(process.env.PORT ?? "3000", 10) || 3000;
  const port = await selectPort(preferred);

  if (detach) {
    const logPath = path.join(runnerDir, LOG_FILE);
    const logFd = openSync(logPath, "w");
    const child = spawn(
      "pnpm",
      ["exec", "next", "dev", "--hostname", "127.0.0.1", "--port", String(port)],
      {
        cwd: runnerDir,
        detached: true,
        stdio: ["ignore", logFd, logFd],
        env: buildCleanRunnerEnv(),
      },
    );
    closeSync(logFd);
    if (!child.pid) fail("Failed to capture detached dev server PID.");
    writeFileSync(pidPath, `${child.pid}\n`, "utf8");
    child.unref();
    console.log(
      `[dev] detached Next.js server started at http://127.0.0.1:${port} (PID ${child.pid})`,
    );
    return;
  }

  console.log(
    `[dev] starting Next.js server at http://127.0.0.1:${port} in ${runnerDir}`,
  );
  const child = spawn(
    "pnpm",
    ["exec", "next", "dev", "--hostname", "127.0.0.1", "--port", String(port)],
    {
      cwd: runnerDir,
      stdio: "inherit",
      env: buildCleanRunnerEnv(),
    },
  );
  writeFileSync(pidPath, `${child.pid}\n`, "utf8");

  const cleanup = (signal) => {
    try {
      if (child.pid && !child.killed) {
        child.kill(signal);
      }
    } finally {
      rmSync(pidPath, { force: true });
    }
  };
  process.on("SIGINT", () => cleanup("SIGINT"));
  process.on("SIGTERM", () => cleanup("SIGTERM"));

  child.on("exit", (code) => {
    rmSync(pidPath, { force: true });
    process.exit(code ?? 0);
  });
}

function stopDev() {
  const runnerDir = normalizeAbsolute(
    process.env.EP_RUNNER_DIR ?? DEFAULT_RUNNER_DIR,
    "Runner",
  );
  const pidPath = path.join(runnerDir, PID_FILE);
  if (!existsSync(pidPath)) {
    console.log("[stop] no tracked dev server PID file found.");
    return;
  }
  const pid = Number.parseInt(readFileSync(pidPath, "utf8").trim(), 10);
  if (!Number.isFinite(pid) || !isRunnerDevPidAlive(pid, runnerDir)) {
    rmSync(pidPath, { force: true });
    console.log("[stop] cleared stale dev server PID file.");
    return;
  }
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    process.kill(pid, "SIGTERM");
  }
  rmSync(pidPath, { force: true });
  console.log(`[stop] sent SIGTERM to EnterprisePilot dev server PID ${pid}.`);
}

function installDependencies(extraArgs) {
  const { sourceDir, runnerDir } = syncSourceToRunner();
  runInRunner(runnerDir, "pnpm", ["--dir", runnerDir, "install", ...extraArgs]);
  for (const file of ["package.json", "pnpm-lock.yaml"]) {
    const runFile = path.join(runnerDir, file);
    const srcFile = path.join(sourceDir, file);
    if (existsSync(runFile)) {
      copyFileSync(runFile, srcFile);
    }
  }
  for (const file of ["package.json", "pnpm-lock.yaml"]) {
    const srcFile = path.join(sourceDir, file);
    const runFile = path.join(runnerDir, file);
    if (
      existsSync(srcFile) &&
      (!existsSync(runFile) || sha256File(srcFile) !== sha256File(runFile))
    ) {
      fail(`Failed to synchronize ${file} back to source.`);
    }
  }
  syncSourceToRunner();
  console.log(
    "[install] dependencies installed in runner and manifest/lockfile synchronized cleanly.",
  );
}

async function main() {
  const [cmd = "status", ...rest] = process.argv.slice(2);
  switch (cmd) {
    case "status": {
      const { sourceDir, runnerDir, runnerFs } = validatePaths();
      console.log(`Source: ${sourceDir}`);
      console.log(`Runner: ${runnerDir} (${runnerFs})`);
      console.log(`Marker exists: ${existsSync(path.join(runnerDir, MARKER_FILE))}`);
      console.log(`Manifest exists: ${existsSync(path.join(runnerDir, MANIFEST_FILE))}`);
      break;
    }
    case "sync":
      syncSourceToRunner();
      break;
    case "install":
      installDependencies(rest);
      break;
    case "build": {
      const { runnerDir } = syncSourceToRunner();
      runInRunner(runnerDir, "pnpm", ["run", "runner:build"]);
      break;
    }
    case "check": {
      const { runnerDir } = syncSourceToRunner();
      runInRunner(runnerDir, "pnpm", ["run", "runner:lint"]);
      runInRunner(runnerDir, "pnpm", ["run", "runner:format:check"]);
      runInRunner(runnerDir, "pnpm", ["run", "runner:typecheck"]);
      runInRunner(runnerDir, "pnpm", ["run", "runner:test:unit"]);
      if (hasIntegrationCredentials(runnerDir)) {
        runInRunner(runnerDir, "pnpm", ["run", "runner:test:integration"]);
      } else {
        console.warn(
          `[check] INTEGRATION TESTS UNEXECUTED: hosted Supabase test credentials are not configured in ${path.join(runnerDir, ".env.local")}. Run "pnpm run test:integration" once configured.`,
        );
      }
      runInRunner(runnerDir, "pnpm", ["run", "runner:build"]);
      runInRunner(runnerDir, "pnpm", ["run", "runner:test:e2e"]);
      break;
    }
    case "exec": {
      const { runnerDir } = syncSourceToRunner();
      if (rest.length === 0) fail("Usage: runner.mjs exec <script-or-cmd> [args...]");
      runInRunner(runnerDir, rest[0], rest.slice(1));
      break;
    }
    case "dev":
      await startDev(rest.includes("--detach"));
      break;
    case "stop":
      stopDev();
      break;
    default:
      fail(
        `Unknown command "${cmd}". Expected: status | sync | install | dev | stop | build | check | exec`,
      );
  }
}

main().catch((err) => fail(err?.message ?? String(err)));
