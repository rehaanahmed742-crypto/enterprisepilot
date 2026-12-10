import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
  readFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const RUNNER_SCRIPT = path.resolve(process.cwd(), "scripts", "runner.mjs");
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createFixtureSource(root: string): void {
  mkdirSync(path.join(root, "docs"), { recursive: true });
  mkdirSync(path.join(root, "src"), { recursive: true });
  mkdirSync(path.join(root, ".git"), { recursive: true });
  writeFileSync(path.join(root, "AGENTS.md"), "# Fixture AGENTS\n");
  writeFileSync(path.join(root, "docs", "ROADMAP.md"), "- [x] **01.** Fixture\n");
  writeFileSync(path.join(root, ".env.example"), "PORT=3000\n");
  writeFileSync(path.join(root, ".env.local"), "SECRET=do-not-copy\n");
  writeFileSync(path.join(root, ".git", "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(path.join(root, "src", "keep.ts"), "export const v = 1;\n");
  writeFileSync(path.join(root, "src", "remove-me.ts"), "export const stale = true;\n");
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Stage 04 runner sync & safety guards (no business logic tests yet)", () => {
  it("syncs source files, preserves .env.example, excludes .git/.env.local/node_modules, and deletes removed files", () => {
    const base = makeTempDir("ep-sync-test-");
    const sourceDir = path.join(base, "usb-src");
    const runnerDir = path.join(base, "ext4-runner");
    createFixtureSource(sourceDir);

    // Pre-populate protected runtime artifacts inside runner
    mkdirSync(path.join(runnerDir, "node_modules", "fake-pkg"), { recursive: true });
    writeFileSync(path.join(runnerDir, "node_modules", "fake-pkg", "index.js"), "");
    writeFileSync(path.join(runnerDir, ".env.local"), "RUNTIME_SECRET=preserve-me\n");
    writeFileSync(
      path.join(runnerDir, ".enterprisepilot-runner-marker"),
      JSON.stringify({ project: "EnterprisePilot", sourceDir }),
    );

    const env = {
      ...process.env,
      EP_SOURCE_DIR: sourceDir,
      EP_RUNNER_DIR: runnerDir,
      EP_EXPECTED_MOUNT: "/run/media/irfan/NON_MATCHING_MOUNT",
    };

    execFileSync("node", [RUNNER_SCRIPT, "sync"], { env, encoding: "utf8" });

    expect(existsSync(path.join(runnerDir, "src", "keep.ts"))).toBe(true);
    expect(existsSync(path.join(runnerDir, "src", "remove-me.ts"))).toBe(true);
    expect(existsSync(path.join(runnerDir, ".env.example"))).toBe(true);
    expect(existsSync(path.join(runnerDir, ".git"))).toBe(false);
    expect(readFileSync(path.join(runnerDir, ".env.local"), "utf8")).toBe(
      "RUNTIME_SECRET=preserve-me\n",
    );
    expect(existsSync(path.join(runnerDir, "node_modules", "fake-pkg", "index.js"))).toBe(
      true,
    );

    // Remove source file and add new file -> verify exact propagation without touching protected artifacts
    rmSync(path.join(sourceDir, "src", "remove-me.ts"));
    writeFileSync(path.join(sourceDir, "src", "added.ts"), "export const added = 2;\n");

    execFileSync("node", [RUNNER_SCRIPT, "sync"], { env, encoding: "utf8" });

    expect(existsSync(path.join(runnerDir, "src", "remove-me.ts"))).toBe(false);
    expect(existsSync(path.join(runnerDir, "src", "added.ts"))).toBe(true);
    expect(readFileSync(path.join(runnerDir, ".env.local"), "utf8")).toBe(
      "RUNTIME_SECRET=preserve-me\n",
    );
    expect(existsSync(path.join(runnerDir, "node_modules", "fake-pkg", "index.js"))).toBe(
      true,
    );
  });

  it("refuses unavailable USB mount paths, forbidden system roots, and unmarked non-empty directories", () => {
    const base = makeTempDir("ep-guard-test-");
    const sourceDir = path.join(base, "usb-src");
    createFixtureSource(sourceDir);

    const unrelatedDir = path.join(base, "unrelated-nonempty");
    mkdirSync(unrelatedDir, { recursive: true });
    writeFileSync(path.join(unrelatedDir, "important.txt"), "keep");

    expect(() =>
      execFileSync("node", [RUNNER_SCRIPT, "sync"], {
        env: {
          ...process.env,
          EP_SOURCE_DIR: "/run/media/irfan/MISSING-USB/EnterprisePilot",
          EP_RUNNER_DIR: path.join(base, "runner"),
        },
        stdio: "pipe",
      }),
    ).toThrow();

    expect(() =>
      execFileSync("node", [RUNNER_SCRIPT, "sync"], {
        env: {
          ...process.env,
          EP_SOURCE_DIR: "/",
          EP_RUNNER_DIR: path.join(base, "runner"),
        },
        stdio: "pipe",
      }),
    ).toThrow();

    expect(() =>
      execFileSync("node", [RUNNER_SCRIPT, "sync"], {
        env: {
          ...process.env,
          EP_SOURCE_DIR: sourceDir,
          EP_RUNNER_DIR: unrelatedDir,
          EP_EXPECTED_MOUNT: "/run/media/irfan/NON_MATCHING_MOUNT",
        },
        stdio: "pipe",
      }),
    ).toThrow();
    expect(readFileSync(path.join(unrelatedDir, "important.txt"), "utf8")).toBe("keep");
  });
});
