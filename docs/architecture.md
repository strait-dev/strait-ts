# Architecture

How the code of the SDK is laid out, for people who change it. To use the SDK, read [`AGENTS.md`](../AGENTS.md).

## The idea

One core in Effect does the work. Two thin entries give it to users: `@strait/ts` with Promises, and
`@strait/ts/effect` with the same names as Effects. A workflow, a job or a call therefore behaves the same in both, and
on `serve()`, on a worker and in the test engine.

```
your code
  |
  |  defineJob, defineWorkflow, defineApp          createClient
  v                                                    |
definitions (src/job, src/workflow, src/definition)    |
  |                                                    v
  |-- serve()          signed HTTPS calls  <---  Strait server  <---  REST API
  |-- createWorker()   one gRPC stream     --->        ^
  '-- testWorkflow()   no server at all                |
                                                       '-- saves of each step
```

## Where things are

| Folder of `src/` | Holds |
| -- | -- |
| `index.ts`, `effect/` | The two public entries |
| `definition/` | What jobs, workflows and events have in common: their types, settings and `defineApp` |
| `job/` | `defineJob`, the run context of a job, and the code that runs one attempt |
| `workflow/authoring/` | `defineWorkflow` and the calls of `step`, in both APIs |
| `workflow/core/` | The engine: reads the journal of a run, runs the next step, and saves it |
| `workflow/intake/` | How a workflow call comes in, over HTTPS and over the stream of a worker |
| `workflow/ports/`, `workflow/adapters/` | How the engine reaches Strait: over HTTPS, or a Strait in memory for tests |
| `serve/` | `serve()`, the signature check of a call, the describe call and the adapter of each host |
| `verify/` | Signatures of calls and webhooks |
| `worker/` | `createWorker()`: the stream, slots, heartbeats, reconnects and the drain |
| `client/` | The REST client. `_generated/` is made from the OpenAPI file, see [`contracts.md`](./contracts.md) |
| `trigger/`, `composition/` | Typed triggers, waiting for a run, following it, and reading lists |
| `register/` | `register`: compares the code with Strait and sends what changed |
| `check-deploy/` | `checkDeploy`: finds the open runs that new code would break |
| `testing/` | The test engine, which decides as the server does |
| `tools/`, `ai/`, `pipeline/` | Typed tools, the AI SDK middleware, `definePipeline` |
| `browser-route/` | The route that the hooks of `packages/react` call |
| `log/`, `otel.ts` | Logs without secrets, and traces |

## A workflow call

1. Strait sends a call: the run, its input, the code version, and the journal, which is the list of saved steps.
2. The intake checks the signature, the protocol version and the code version, and refuses what does not fit.
3. The engine runs the function from the start. A step that is in the journal gives its saved value. The first one that
   is not runs, and its result is saved at Strait before the code goes on.
4. The call ends when the code returns or fails, or when nothing can run before a wait ends. Strait calls again then.

The rules of the journal are in `contracts/protocol/workflow/v1`, and the tests run each of its vectors.

## A request of the client

`client.runs.get(...)` finds its operation in the generated table, encodes the input with its schema, adds the key,
sends the request, tries again where that is safe, and decodes the answer. Every failure is one class, `StraitError`,
with a stable `code`. The Promise entry runs the same Effect and rejects with that error.

## Further reading

- [`effect.md`](./effect.md): how the SDK is written in Effect.
- [`contracts.md`](./contracts.md): the pinned contracts of the server and the generated client.
- [`adr/`](https://github.com/strait-dev/strait-ts/tree/main/docs/adr): decisions and their reasons.
