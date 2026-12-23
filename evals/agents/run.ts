/**
 * The agent gate: each task of `tasks/` goes to Claude Code in headless mode, in a fresh project that has only the
 * packed `@strait/ts` and its docs. After the agent stops, the task's hidden tests are copied in and run with the
 * project's own typecheck. A task passes when both exit 0.
 *
 * The gate before a publish is 3 rounds of every task, with at least 7 of 8 tasks passing in every round.
 *
 *   bun evals/agents/run.ts --help                     # every flag; starts nothing
 *   bun evals/agents/run.ts --yes                      # 3 rounds of every task
 *   bun evals/agents/run.ts --yes --rounds 1 add-job   # one round of one task
 *
 * The agents cost money, so none starts without `--yes`. To check the tasks at no cost, run `prove.ts`: this file is
 * the only one that starts an agent.
 *
 * With ANTHROPIC_API_KEY set, Claude Code runs with `--bare`, so no setting, hook, plugin or CLAUDE.md of this
 * machine reaches the agent. Without it, it runs with project settings only and no MCP server.
 */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readArgs } from "./args";
import { grade, makeProject, OUT, pack, run, TASKS } from "./project";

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

const asked = readArgs(process.argv.slice(2), TASKS);
if (asked.kind === "help") {
  console.log(asked.text);
  process.exit(0);
}
if (asked.kind === "refused") {
  console.error(asked.text);
  process.exit(2);
}
const { keep, model, rounds, tarball: givenTarball, tasks } = asked;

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

const runTask = async (task: string, round: number, tarball: string): Promise<TaskResult> => {
  const dir = await makeProject(task, tarball);
  const prompt = await readFile(join(import.meta.dir, "tasks", task, "task.md"), "utf8");
  const agent = await run(agentCommand(prompt), dir);
  let costUsd: number | undefined;
  try {
    costUsd = (JSON.parse(agent.out) as { total_cost_usd?: number }).total_cost_usd;
  } catch {
    costUsd = undefined;
  }

  const { typecheck, tests } = await grade(task, dir);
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
  await mkdir(OUT, { recursive: true });
  const tarball = await pack(givenTarball);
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

  const full = tasks.length === TASKS.length;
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
