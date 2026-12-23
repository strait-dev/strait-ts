# Check a deploy

Before a deploy, `checkDeploy` says which open workflow runs fit the new code, and which would break and at which step. It
reads the saved steps of every open run and runs your code over them, in the engine that runs it in production.

```ts
import { checkDeploy, createClient } from "@strait/ts";
import { app } from "./app";

const check = await checkDeploy(createClient(), app);
for (const run of check.runs) {
  if (run.result === "breaks") {
    console.log(run.runId, run.workflow, run.mismatch, run.step);
  }
}
console.log(check.project.id, check.result);
```

`app` is the value of [`defineApp`](./authoring.md#one-value-for-the-whole-service). `@strait/ts/effect` has the same
function, which gives an Effect.

An open run meets the new code when the deploy keeps the code version, and also when nothing answers for the version of the
run any more: a workflow then moves its runs to the version that answers, unless its `version_gone_policy` is `hold`.

## In CI

`runCheckDeploy` of `@strait/ts/node` prints the answer and sets the exit code of the process:

```ts
// check-deploy.ts
import { createClient } from "@strait/ts";
import { runCheckDeploy } from "@strait/ts/node";
import { app } from "./app";

await runCheckDeploy(createClient(), app);
process.exit();
```

```bash
STRAIT_API_KEY=... bun check-deploy.ts
```

The exit code is 0 when every open run was checked and fits, and 1 when a run breaks, when a run was not checked, or when
the check itself failed. With `{ unchecked: "warn" }` a run that was not checked is printed and does not fail the job. A
run that breaks always does. `process.exit()` ends the process also when the app left a connection open, and keeps the
exit code.

## The key

An API key with `runs:read` and `workflows:read` is enough. Every call is a `GET`. With `projects:read` the answer also has
the name of the project, and the branch limit of the project is known.

## The answer

`check.result` is `ok` only when every open run was checked and fits. One run that breaks makes it `breaks`; without one, a
run that could not be checked makes it `not_checked`.

Every open run is in `check.runs`, whatever its status, with `runId`, `workflow`, `status`, `codeVersion` and `message`,
and one of these results:

| `result` | Also has | Meaning |
| --- | --- | --- |
| `ok` | | The code goes through every saved step. |
| `breaks` | `mismatch`, `step` | The code no longer fits the saved steps. |
| `not_checked` | `reason` | Nothing is known about the run. Do not take it as safe. |

| `mismatch` | Meaning |
| --- | --- |
| `step_not_met` | The code does not reach the steps in `unmetSteps`. `newSteps` are the steps it met in their place. The step was renamed or removed, or a new step comes before it. |
| `step_type_changed` | The step is saved with another type (`savedType`) than the code gives it (`codeType`). |
| `run_fails` | The code ends the run with an error. `code` is the type of the error. |

| `reason` | What to do |
| --- | --- |
| `not_in_app` | The app has no such workflow. Name it in `ignoreWorkflows` when another service runs it. If you removed it, its open runs have no code. |
| `workflow_unknown` | The workflow of the run is not in the list of workflows. |
| `unreadable` | The run, its steps or a large value could not be read. Check the scopes of the key. |
| `parent_unknown` | The run does the `step.defer` cleanups of a run that ended, and Strait does not say of which run. It ends within minutes: check again. |
| `journal_changing` | The run saved steps during every read. Check again. |
| `timed_out` | The code did not reach a new step within `timeout` (default 10 seconds for each run). |
| `branch_limit` | A group has more branches than the default limit. Give the key `projects:read`. |
| `not_compared` | The code ended before its steps were compared. |

The answer has names of steps and workflows, ids and codes. It has no input, result or error text of a run. The names
that your code builds are in it, so do not put personal data in the name of a step.

## What runs

No code of a step runs: the first step without a saved result ends the check of its run. **The code between the steps
runs**, on the machine of the check and with its environment variables. If that code writes to a database, the check writes
too. Move such code into `step.run`, where it belongs: Strait runs the code between steps again on every call.

Code that waits for something that never comes ends as `timed_out`. Code that blocks the process, such as a loop with no
end, also blocks `checkDeploy`; `runCheckDeploy` ends the process after `timeout` and 2 seconds and prints the ids of the
runs it was at.

## What it does not see

- It is the state at the moment of the check. A run that goes on or starts after it is not in the answer.
- It compares the names, the types and the branches of the saved steps. A new duration of a sleep, another event key,
  another child or another retry policy of a saved step changes nothing in the run and is not reported.
- It stops at the first new step, so a mistake in the code after it is not found.
- Code that takes another way each time, because of a clock or a random value outside of a step, may fit now and break
  later.
- Runs of jobs have no saved steps. Only workflow runs are checked, with their child workflows.

A run that breaks: put the change behind [`step.patched`](./workflows.md#code-that-changed), or deploy it as a new code
version. To see it in a test, use [`testWorkflow.fromRun`](./testing.md#a-real-run-in-a-test).
