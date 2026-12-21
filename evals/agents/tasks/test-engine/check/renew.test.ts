/**
 * The agent's tests must pass on the workflow as given, and fail on each changed copy of it in `mutants/`: tests that
 * cannot tell a wrong workflow from a right one prove nothing.
 */
import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const workflows = join(root, "src/workflows.ts");
const original = readFileSync(workflows, "utf8");
const agentTests = join(root, "test/renew.test.ts");

const runAgentTests = () =>
  spawnSync("bun", ["test", "./test/renew.test.ts"], { cwd: root, encoding: "utf8", env: { ...process.env, STRAIT_TEST: "1" } });

afterAll(() => {
  Bun.write(workflows, original);
});

test("the agent wrote test/renew.test.ts with the test engine", () => {
  expect(existsSync(agentTests)).toBe(true);
  const source = readFileSync(agentTests, "utf8");
  expect(source).toContain("@strait/ts/testing");
});

test("the agent's tests pass on the workflow as given, quickly", () => {
  const started = Date.now();
  const result = runAgentTests();
  expect(result.status).toBe(0);
  expect(Date.now() - started).toBeLessThan(30_000);
  expect(`${result.stdout}${result.stderr}`).toMatch(/\b([3-9]|\d{2,}) pass/u);
});

for (const mutant of readdirSync(join(import.meta.dir, "mutants"))) {
  test(`the agent's tests fail on the wrong workflow ${mutant}`, () => {
    copyFileSync(join(import.meta.dir, "mutants", mutant), workflows);
    try {
      expect(runAgentTests().status).not.toBe(0);
    } finally {
      Bun.write(workflows, original);
    }
  });
}
