/**
 * Proves the hidden checks of the agent gate, at no cost and without an agent: this file cannot start one.
 *
 *   bun evals/agents/prove.ts                     # every task
 *   bun evals/agents/prove.ts --tarball a.tgz worker
 *
 * For each task, the project as it starts must fail the grade, and the reference answer must pass it. The checks are
 * typechecked against the reference answer too, so they need no cast.
 */
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { grade, makeProject, pack, placeReference, run, TASKS } from "./project";

const AT_ONCE = 3;

const args = process.argv.slice(2);
const at = args.indexOf("--tarball");
const given = at === -1 ? undefined : args.splice(at, 2)[1];
const unknown = args.filter((name) => !TASKS.includes(name));
if (unknown.length > 0 || (at !== -1 && given === undefined)) {
  console.error(`Usage: bun evals/agents/prove.ts [--tarball <path>] [task ...]. Tasks: ${TASKS.join(", ")}`);
  process.exit(2);
}
const tarball = await pack(given);

/** Why a task is not proven; empty when it is. */
const prove = async (task: string): Promise<readonly string[]> => {
  const dir = await makeProject(task, tarball);
  const problems: string[] = [];
  const untouched = await grade(task, dir);
  if (untouched.tests.code === 0) {
    problems.push("the hidden checks pass on the project as it starts");
  }
  await rm(join(dir, ".strait-eval"), { recursive: true });
  await placeReference(task, dir);
  const { typecheck, tests } = await grade(task, dir);
  if (typecheck.code !== 0) {
    problems.push(`the reference answer does not compile:\n${typecheck.out}`);
  }
  if (tests.code !== 0) {
    problems.push(`the reference answer fails the hidden checks:\n${tests.out}`);
  }
  await writeFile(
    join(dir, "tsconfig.checks.json"),
    JSON.stringify({ extends: "./tsconfig.json", include: [".strait-eval/*.ts", ".strait-eval/shared/*.ts"] })
  );
  const checks = await run(["bunx", "tsc", "-p", "tsconfig.checks.json"], dir);
  if (checks.code !== 0) {
    problems.push(`the hidden checks do not compile:\n${checks.out}`);
  }
  await rm(dir, { recursive: true, force: true });
  return problems;
};

const waiting = args.length === 0 ? [...TASKS] : args;
let failed = 0;
const next = async (): Promise<void> => {
  const task = waiting.shift();
  if (task === undefined) {
    return;
  }
  const problems = await prove(task);
  failed += problems.length === 0 ? 0 : 1;
  console.log(problems.length === 0 ? `proven ${task}` : `NOT PROVEN ${task}: ${problems.join("\n")}`);
  return next();
};
await Promise.all(Array.from({ length: AT_ONCE }, next));
process.exit(failed === 0 ? 0 : 1);
