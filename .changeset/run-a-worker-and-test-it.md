---
"@strait/ts": minor
---

A worker that runs with one line, test helpers for a job, a tool and a worker, and an agent in the docs.

- **`await worker.run()`** runs a worker as the whole process. It starts, drains on SIGTERM and SIGINT within `drainTimeout`, and sets the exit code: 0 after a drain, 1 after an error, which is in the log. A second signal ends the process at once. `start()`, `drain()` and `stop()` stay for a worker inside another process.
- **`testWorker({ jobs, tools })`** starts the real core of the worker against a gateway in memory: slots, drain, reconnect and cancel are the real ones. `worker.dropConnection()` breaks its connection. `testTool(tool, input)` calls one tool, with both of its schemas.
- `testJob` takes `data` and `memory` that earlier attempts and runs kept, `signal` to cancel the run and `timeout`. Its result has `data`, `memory`, `logs`, `spawned` and `streamed`, and a new status, `canceled`.
- **`testJob` sends the input and the output through JSON**, as Strait does. An output that is not JSON fails with `strait.not_json`, and an input that is not rejects with `strait.test_not_json`. Before, both passed in the test and failed in production.
- `testWorkflow` takes `runTimeout` and ends the run `timed_out` when its clock passes it. `run.dropConnection()` loses the answer of a save, or the save.
- `@strait/ts/ai`: a streamed model call logs its tool calls, as one without a stream does: the name and the size of the input, and the input only with `logToolInputs: true`. Before, it logged none.
- `docs/agents.md` shows an agent that streams, calls a tool and waits for a person, and says what a step of a workflow cannot send.
