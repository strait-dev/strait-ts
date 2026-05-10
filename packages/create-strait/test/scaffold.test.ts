import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { scaffold } from "../src/index";

describe("scaffold", () => {
  let workdir: string;

  beforeEach(() => {
    workdir = mkdtempSync(join(tmpdir(), "create-strait-test-"));
  });

  afterEach(() => {
    rmSync(workdir, { recursive: true, force: true });
  });

  test("creates a runnable worker template with rewritten package name", () => {
    const target = join(workdir, "my-app");
    scaffold({ target, template: "worker", projectName: "my-app" });

    expect(existsSync(join(target, "package.json"))).toBe(true);
    expect(existsSync(join(target, "src/main.ts"))).toBe(true);
    expect(existsSync(join(target, "tsconfig.json"))).toBe(true);
    expect(existsSync(join(target, ".gitignore"))).toBe(true);

    const pkg = JSON.parse(
      readFileSync(join(target, "package.json"), "utf-8")
    ) as { name: string; dependencies: Record<string, string> };
    expect(pkg.name).toBe("my-app");
    expect(pkg.dependencies["@strait/ts"]).toBeDefined();
  });

  test("scaffolds each known template", () => {
    const templates = [
      "worker",
      "serve-vercel",
      "serve-cloudflare",
      "serve-bun",
      "serve-hono",
    ] as const;

    for (const template of templates) {
      const target = join(workdir, template);
      scaffold({ target, template, projectName: `app-${template}` });
      expect(existsSync(join(target, "package.json"))).toBe(true);
      expect(existsSync(join(target, "README.md"))).toBe(true);
    }
  });

  test("rejects non-empty target directory", () => {
    const target = join(workdir, "occupied");
    scaffold({ target, template: "worker", projectName: "occupied" });

    expect(() =>
      scaffold({ target, template: "worker", projectName: "occupied" })
    ).toThrow(/not empty/);
  });
});
