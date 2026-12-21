/**
 * The agent gate: each task of `tasks/` goes to Claude Code in headless mode, in a fresh project that has only the
 * packed `@strait/ts` and its docs. After the agent stops, the task's hidden tests are copied in and run with the
 * project's own typecheck. A task passes when both exit 0.
 *
 * The gate before a publish is 3 rounds of every task, with at least 7 of 8 tasks passing in every round.
 *
 *   bun evals/agents/run.ts                      # 3 rounds of every task
 *   bun evals/agents/run.ts --rounds 1 add-job   # one round of one task
 *   bun evals/agents/run.ts --tarball strait-ts-0.7.0.tgz
 *
 * With ANTHROPIC_API_KEY set, Claude Code runs with `--bare`, so no setting, hook, plugin or CLAUDE.md of this
 * machine reaches the agent. Without it, it runs with project settings only and no MCP server.
 */
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../..");
const HERE = import.meta.dir;
const OUT = join(HERE, ".out");
const MIN_PASSING = 7;

interface TaskResult {
  readonly task: string;
  readonly round: number;
  readonly passed: boolean;
  readonly typecheck: number;
  readonly tests: number;
  readonly agentExit: number;
  readonly costUsd: number | undefined;
  readonly dir: string;
  readonly log: string;
}

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const at = args.indexOf(name);
  if (at === -1) {
    return undefined;
  }
  const value = args[at + 1];
  args.splice(at, 2);
  return value;
};
const rounds = Number(flag("--rounds") ?? "3");
const model = flag("--model") ?? "opus";
const givenTarball = flag("--tarball");
const keep = args.includes("--keep");
// `--reference` copies each task's `reference/` answer in place of running the agent: it proves the hidden tests
// pass on a right answer, at no cost.
const reference = args.includes("--reference");
const only = args.filter((arg) => !arg.startsWith("--"));

const run = async (
  cmd: readonly string[],
  cwd: string,
  env: Record<string, string | undefined> = {}
): Promise<{ readonly code: number; readonly out: string }> => {
  const proc = Bun.spawn([...cmd], {
    cwd,
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { code: await proc.exited, out: `${out}${err}` };
};

const pack = async (): Promise<string> => {
  if (givenTarball !== undefined) {
    return resolve(givenTarball);
  }
  await mkdir(OUT, { recursive: true });
  const built = await run(["bun", "run", "build"], ROOT);
  if (built.code !== 0) {
    throw new Error(`bun run build failed:\n${built.out}`);
  }
  const packed = await run(["bun", "pm", "pack", "--destination", OUT, "--quiet"], ROOT);
  if (packed.code !== 0) {
    throw new Error(`bun pm pack failed:\n${packed.out}`);
  }
  const name = packed.out.match(/[\w.@-]+\.tgz/u)?.[0];
  if (name === undefined) {
    throw new Error(`bun pm pack named no tarball:\n${packed.out}`);
  }
  return resolve(OUT, name);
};

const agentCommand = (prompt: string): string[] => {
  const base = [
    "claude",
    "-p",
    prompt,
    "--model",
    model,
    "--permission-mode",
    "bypassPermissions",
    "--output-format",
    "json",
    "--no-session-persistence",
    "--max-budget-usd",
    "5",
  ];
  return process.env.ANTHROPIC_API_KEY
    ? [...base, "--bare"]
    : [...base, "--setting-sources", "project", "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}'];
};

/** Copies a task's reference answer in, and adds the packages its `.deps` file lists, as an agent would. */
const placeReference = async (taskDir: string, dir: string): Promise<{ readonly code: number; readonly out: string }> => {
  await cp(join(taskDir, "reference"), dir, { recursive: true });
  const deps = await readFile(join(dir, ".deps"), "utf8").catch(() => "");
  const names = deps.split(/\s+/u).filter((name) => name !== "");
  if (names.length === 0) {
    return { code: 0, out: "reference" };
  }
  await rm(join(dir, ".deps"));
  return run(["bun", "add", ...names], dir);
};

const runTask = async (task: string, round: number, tarball: string): Promise<TaskResult> => {
  const taskDir = join(HERE, "tasks", task);
  const dir = await mkdtemp(join(tmpdir(), `strait-eval-${task}-`));
  await cp(join(HERE, "start"), dir, { recursive: true });
  await cp(join(taskDir, "start"), dir, { recursive: true }).catch(() => undefined);
  const manifest = await readFile(join(dir, "package.json"), "utf8");
  await writeFile(join(dir, "package.json"), manifest.replace("__TARBALL__", tarball));
  const installed = await run(["bun", "install"], dir);
  if (installed.code !== 0) {
    throw new Error(`bun install failed in ${dir}:\n${installed.out}`);
  }
  await run(["git", "init", "-q"], dir);

  const prompt = await readFile(join(taskDir, "task.md"), "utf8");
  const agent = reference ? await placeReference(taskDir, dir) : await run(agentCommand(prompt), dir);
  let costUsd: number | undefined;
  try {
    costUsd = (JSON.parse(agent.out) as { total_cost_usd?: number }).total_cost_usd;
  } catch {
    costUsd = undefined;
  }

  // The hidden tests arrive only after the agent stops, so it cannot read or change them.
  await rm(join(dir, ".strait-eval"), { recursive: true, force: true });
  await cp(join(taskDir, "check"), join(dir, ".strait-eval"), { recursive: true });
  await cp(join(HERE, "shared"), join(dir, ".strait-eval", "shared"), { recursive: true });
  const typecheck = await run(["bunx", "tsc", "--noEmit", "-p", "."], dir);
  const tests = await run(["bun", "test", "./.strait-eval"], dir, { STRAIT_TEST: "1" });
  const log = join(OUT, `${task}.round${round}.log`);
  await writeFile(
    log,
    [
      `# ${task}, round ${round}, ${dir}`,
      "## agent",
      agent.out,
      "## typecheck",
      typecheck.out,
      "## hidden tests",
      tests.out,
    ].join("\n\n")
  );
  const passed = typecheck.code === 0 && tests.code === 0;
  if (passed && !keep) {
    await rm(dir, { recursive: true, force: true });
  }
  return {
    task,
    round,
    passed,
    typecheck: typecheck.code,
    tests: tests.code,
    agentExit: agent.code,
    costUsd,
    dir,
    log,
  };
};

const main = async () => {
  const all = (await readdir(join(HERE, "tasks"))).sort();
  const tasks = only.length === 0 ? all : all.filter((task) => only.includes(task));
  if (tasks.length === 0) {
    throw new Error(`No task matches ${only.join(", ")}. Tasks: ${all.join(", ")}`);
  }
  const tarball = await pack();
  console.log(`Tarball: ${tarball}\nTasks: ${tasks.join(", ")}\nRounds: ${rounds}, model: ${model}`);

  const results: TaskResult[] = [];
  for (let round = 1; round <= rounds; round++) {
    // Tasks of one round run at once; each has its own project.
    const done = await Promise.all(tasks.map((task) => runTask(task, round, tarball)));
    results.push(...done);
    const passing = done.filter((result) => result.passed).length;
    console.log(`Round ${round}: ${passing} of ${done.length} passed`);
    for (const result of done) {
      console.log(
        `  ${result.passed ? "pass" : "FAIL"} ${result.task} (typecheck ${result.typecheck}, tests ${result.tests}, agent ${result.agentExit}, $${result.costUsd?.toFixed(2) ?? "?"})${result.passed ? "" : ` log: ${result.log}`}`
      );
    }
  }
  await writeFile(join(OUT, "results.json"), `${JSON.stringify(results, null, 2)}\n`);

  const full = tasks.length === all.length;
  const gate = Array.from({ length: rounds }, (_, index) =>
    results.filter((result) => result.round === index + 1 && result.passed).length
  ).every((passing) => passing >= Math.min(MIN_PASSING, tasks.length));
  console.log(
    full
      ? `Gate (at least ${MIN_PASSING} of ${tasks.length} in each of ${rounds} rounds): ${gate ? "PASS" : "FAIL"}`
      : "Not every task ran, so this is not the gate."
  );
  process.exit(gate ? 0 : 1);
};

await main();
