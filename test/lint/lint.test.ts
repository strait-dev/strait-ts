/** The rules for workflows of `@strait/ts/eslint` and of `biome-manifest.json`, on the same code. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Linter } from "eslint";
import strait from "../../src/eslint";
import type { Rule } from "./cases";
import { right, wrong } from "./cases";

const ROOT = resolve(import.meta.dir, "../..");

describe("ESLint", () => {
  const linter = new Linter();
  const lint = (code: string) =>
    linter
      .verify(code, [strait.configs.workflows])
      .map(({ message, ruleId }) => ruleId ?? message);

  test.each(wrong)("reports %s", (_name, rule, code) => {
    expect(lint(code)).toEqual([`strait/${rule}`]);
  });

  test.each(right)("leaves %s alone", (_name, code) => {
    expect(lint(code)).toEqual([]);
  });

  test("goes by the name that the workflow gives its step", () => {
    expect(
      lint(
        'defineWorkflow({ slug: "a" }, async (input, steps) => { steps.run("a", () => 1); });'
      )
    ).toEqual(["strait/await-step"]);
  });

  test("the message names the value and the fix", () => {
    const [problem] = linter.verify(
      'defineWorkflow({ slug: "a" }, async () => Date.now());',
      [strait.configs.workflows]
    );
    expect(problem?.message).toBe(
      "Strait runs this code again on each call, so Date.now() changes. Read it inside step.run, which saves it."
    );
  });
});

/** Biome reads the rules from the package, as a project that installed it does. One call checks every case. */
describe("Biome", () => {
  const MESSAGES: Readonly<Record<string, Rule>> = {
    "Strait runs this code again": "no-clock-or-random",
    "Await this step": "await-step",
  };
  const found = new Map<string, Rule[]>();
  let dir = "";

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "strait-lint-"));
    await mkdir(join(dir, "node_modules/@strait"), { recursive: true });
    await symlink(ROOT, join(dir, "node_modules/@strait/ts"));
    await writeFile(
      join(dir, "biome.json"),
      JSON.stringify({
        plugins: ["@strait/ts/presets/workflows"],
        linter: { rules: { recommended: false } },
      })
    );
    const files = [
      ...wrong.map(([, , code], at) => [`wrong-${at}.js`, code] as const),
      ...right.map(([, code], at) => [`right-${at}.js`, code] as const),
    ];
    await Promise.all(
      files.map(([name, code]) => writeFile(join(dir, name), code))
    );
    const { stderr, stdout } = spawnSync(
      join(ROOT, "node_modules/.bin/biome"),
      ["lint", "--reporter=json", "--max-diagnostics=none", "."],
      { cwd: dir, encoding: "utf8" }
    );
    const report: {
      readonly diagnostics: readonly {
        readonly message: string;
        readonly location: { readonly path: string };
      }[];
      readonly summary: { readonly unchanged: number };
    } = JSON.parse(stdout.trim() || `"${stderr}"`);
    expect(report.summary.unchanged).toBeGreaterThanOrEqual(files.length);
    for (const { location, message } of report.diagnostics) {
      const rule = Object.entries(MESSAGES).find(([start]) =>
        message.startsWith(start)
      )?.[1];
      if (rule !== undefined) {
        const name = location.path;
        found.set(name, [...(found.get(name) ?? []), rule]);
      }
    }
  });

  afterAll(() => rm(dir, { recursive: true, force: true }));

  test.each(wrong.map(([name, rule], at) => [name, rule, at] as const))(
    "reports %s",
    (_name, rule, at) => {
      expect(found.get(`wrong-${at}.js`)).toEqual([rule]);
    }
  );

  test.each(right.map(([name], at) => [name, at] as const))(
    "leaves %s alone",
    (_name, at) => {
      expect(found.get(`right-${at}.js`)).toBeUndefined();
    }
  );
});
