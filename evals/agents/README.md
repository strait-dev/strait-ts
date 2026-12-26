# The agent gate

`@strait/ts` is built for coding agents: a customer should be able to point an agent at the package and say "do it".
This gate checks that before each publish. Each task in `tasks/` goes to Claude Code in headless mode, in a fresh
project that has only the packed `@strait/ts` and its docs. When the agent stops, the task's hidden tests are copied
in and run with the project's typecheck. The agent never sees them.

The gate: 3 rounds of all 8 tasks, with at least 7 of 8 passing in every round. A failure goes back into the docs and
the types, not into the task.

| Task | What the agent must do |
|---|---|
| `add-job` | A job with an Effect Schema input and a declared error, served with `serve()` on Bun, with a test |
| `workflow-sleep-event` | A workflow with a step, a sleep and an event wait with a timeout, tested on the engine |
| `workflow-all-declared-error` | Two child workflows run at once with `step.all`, a declared error caught by the parent |
| `serve-next` | A job served from a Next.js App Router route |
| `serve-cloudflare` | A job served from a Cloudflare Worker, with the secret from a binding |
| `worker` | A long-lived worker with a queue, slots and a drain on SIGTERM |
| `test-engine` | Tests for a given workflow on the engine; they must fail on three broken copies of it |
| `migrate-v1` | A 0.6 project moved to 0.8, with the same slugs, inputs and outputs |

## Run it

```sh
bun evals/agents/prove.ts                          # proves the checks; free, starts no agent
bun evals/agents/run.ts --help                     # every flag; starts nothing
bun evals/agents/run.ts --yes                      # the gate: 3 rounds of every task
bun evals/agents/run.ts --yes --rounds 1 add-job   # one task once
bun evals/agents/run.ts --yes --tarball path.tgz   # a tarball already packed
```

The agents cost money, so none starts without `--yes`. An unknown flag or task is refused before anything starts.

| Run | Agents | Expected | At most |
|---|---|---|---|
| The gate: 8 tasks, 3 rounds | 24 | about $11, say $10 to $20 | $120 |
| One round | 8 | about $4 | $40 |

The expected cost is an estimate from an earlier set of tasks, about $0.45 a task. Run `--rounds 1` first and read the
real cost in `results.json`. The upper limit is the cap of $5 on each agent.

Before a paid run:

1. `bun evals/agents/prove.ts` ends with 0.
2. `claude --version` works, and the account or `ANTHROPIC_API_KEY` is the one that should pay.
3. Run one round, read the logs of the tasks that failed, then run the gate.

Without `--tarball`, the runner builds and packs the repo. Logs and `results.json` go to `evals/agents/.out/`; a
failed task keeps its project directory, named in its log. With `ANTHROPIC_API_KEY` set, Claude Code runs with
`--bare`, so no setting, hook, plugin or `CLAUDE.md` of the machine reaches the agent. Without the key, it runs with
project settings only and no MCP server. The agents use the model `opus`, or the one of `--model`.

## A task

- `task.md`: the prompt, written as a customer would ask, with the file and export names the checks need.
- `start/`: files the project starts with, over the shared `start/` at this level (optional).
- `check/`: the hidden tests. `shared/` is copied in next to them: signed job calls and a fake run API.
- `reference/`: a right answer. A `.deps` file lists packages the answer adds, as an agent would.

`prove.ts` must pass before a change to a task is merged. For each task it checks that the project as it starts fails the
hidden tests, that the reference answer passes them and the typecheck, and that the hidden tests compile without a cast.
It takes about 10 seconds after the build.
