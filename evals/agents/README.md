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
| `migrate-v1` | A 0.6 project moved to 0.7, with the same slugs, inputs and outputs |

## Run it

```sh
bun evals/agents/run.ts --help                     # every flag; starts nothing
bun evals/agents/run.ts --reference                # the reference answers instead of the agent: proves the checks
bun evals/agents/run.ts --yes                      # the gate: 3 rounds of every task
bun evals/agents/run.ts --yes --rounds 1 add-job   # one task once
bun evals/agents/run.ts --yes --tarball path.tgz   # a tarball already packed
```

The agents cost money, up to 5 dollars each, so none starts without `--yes`. An unknown flag or task is refused before
anything starts.

Without `--tarball`, the runner builds and packs the repo. Logs and `results.json` go to `evals/agents/.out/`; a
failed task keeps its project directory, named in its log. With `ANTHROPIC_API_KEY` set, Claude Code runs with
`--bare`, so no setting, hook, plugin or `CLAUDE.md` of the machine reaches the agent. Each agent run is capped at
$5.

## A task

- `task.md`: the prompt, written as a customer would ask, with the file and export names the checks need.
- `start/`: files the project starts with, over the shared `start/` at this level (optional).
- `check/`: the hidden tests. `shared/` is copied in next to them: signed job calls, a fake run API and a helper
  that runs child workflows on the engine.
- `reference/`: a right answer. `--reference` must pass on every task before a change to a check is merged.
  A `.deps` file lists packages the answer adds, as an agent would.
