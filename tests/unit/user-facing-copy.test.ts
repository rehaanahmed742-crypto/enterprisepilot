import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const FORBIDDEN = [
  "PostgreSQL RLS",
  "Stages 0",
  "service_role",
  "plannedStage",
  "Operational modules activate",
  "Module Scheduled",
  "Planned Scope",
];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.(ts|tsx)$/.test(entry.name) ? [full] : [];
  });
}

describe("user-facing copy audit (P0-1)", () => {
  it("ships no developer/roadmap/privileged-key strings in app or component sources", () => {
    const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
    const files = [
      ...sourceFiles(join(root, "src/app")),
      ...sourceFiles(join(root, "src/components")),
    ];
    expect(files.length).toBeGreaterThan(0);

    const offenders = files.flatMap((file) => {
      const text = readFileSync(file, "utf8");
      return FORBIDDEN.filter((token) => text.includes(token)).map(
        (token) => `${file} :: ${token}`,
      );
    });
    expect(offenders).toEqual([]);
  });
});
