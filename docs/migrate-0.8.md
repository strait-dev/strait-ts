# Move from 0.7 to 0.8

0.8 gives every option one name and one form in the whole SDK. The old names are gone: there is no alias. The server
does not change, nor does what the SDK sends to it, so the two can move at different times. REST names stay as they
are: `path: { job_id }`, `run.started_at`.

1. Install 0.8 of `@strait/ts`, and of `@strait/react` with it.
2. Run `tsc`. An old name does not compile.
3. Rename it by the table below.
4. Start the app once. In JavaScript, and in options the compiler does not see, an old name is refused at run time:
   `createClient`, `createWorker`, `serve`, `register`, `defineTool`, `waitForRun`, `triggerAndWait` and
   `useStraitConnection` give an error that says the new name.

A coding agent can do this move: point it at this file and the root `AGENTS.md`.

## Every name that changed

### Options

| Where | Before | Now |
| -- | -- | -- |
| `createClient`, `makeClient`, `clientLayer` | `baseUrl: "https://..."` | `apiUrl: "https://..."` |
| | `timeoutMs: 30_000` | `timeout: "30s"` |
| | `retry: { attempts: 3 }` | `retry: { maxRetries: 3 }` |
| | `retry: { maxDelayMs: 30_000 }` | `retry: { maxDelay: "30s" }` |
| `client.waitForRun`, `client.triggerAndWait` | `timeoutMs: 60_000` | `timeout: "1m"` |
| | `intervalMs: 1000` | `pollInterval: "1s"` |
| `serve` and its adapters | `secret: "..."` | `signingSecret: "..."` |
| `createWorker` | `heartbeatIntervalMs: 10_000` | `heartbeatInterval: "10s"` |
| | `drainTimeoutMs: 30_000` | `drainTimeout: "30s"` |
| | `reconnect: { initialDelayMs: 250 }` | `reconnect: { initialDelay: "250ms" }` |
| | `reconnect: { maxDelayMs: 30_000 }` | `reconnect: { maxDelay: "30s" }` |
| `defineTool` | `describe: "Finds an order."` | `description: "Finds an order."` |
| | `timeoutMs: 30_000` | `timeout: "30s"` |
| `register`, `registerWorkflows`: a workflow | `budgetMs: 10_000` | `budget: "10s"` |
| | `timeoutMs: 60_000` | `callTimeout: "1m"` |
| | `runTimeoutMs: 3_600_000` | `runTimeout: "1h"` |
| `useStraitConnection` of `@strait/react` | `intervalMs: 30_000` | `pollInterval: "30s"` |

### Fields

| Where | Before | Now |
| -- | -- | -- |
| A message of `client.subscribe` | `message.run_id` | `message.runId` |
| | `message.event_id` | `message.eventId` |
| `error` of every hook of `@strait/react` | `unknown`, and `undefined` for none | `StraitError` or `null` |

### Imports and names

| Before | Now |
| -- | -- |
| `createClientFromEnv()` of `@strait/ts/node` | `createClient()` of `@strait/ts` |
| `defineTool`, `Tool`, `AnyTool`, `ToolContext`, `ToolOptions`, `ToolSchema` of `@strait/ts/worker` | the same names of `@strait/ts` |
| `SchemaInput`, `SchemaOutput` of `@strait/ts/worker` | gone; `ToolSchema` of `@strait/ts` is the type of a schema of a tool |
| `verifyRequest`, `Verified`, `SignatureRefusal`, `SignatureRefusalReason`, `SIGNATURE_TOLERANCE_SECONDS` of `@strait/ts` | the same names of `@strait/ts/serve` |
| `ClientOptions` of `@strait/ts` | `CreateClientOptions` of `@strait/ts` |
| `errorLink(code)` | gone; the link is at the end of `error.message` |
| `RunMeta` | gone; read the fields on `ctx` |
| `zodSchema(schema)`, `valibotSchema(schema)`, `standardSchema(schema)` | `schema`, as it is; see [the trap](#a-removed-wrapper-can-change-the-code-version) |
| `isStandardSchema(value)`, `ZodSchemaLike` | gone; `"~standard" in value` |
| `StandardSchemaValidationError` | the `StraitError` of code `strait.invalid_input` |
| `straitError(code, message)` | `new StraitError({ code, message })` |
| `detachedRunContext()` | `testJob` of `@strait/ts/testing` |
| `createRunContextFromClient(...)`, `CreateRunContextOptions`, `StraitClientLike` | gone; the handler gets its `ctx` |
| `createPipelineRequest(...)` of `@strait/ts` | `registerPipeline`, or `createPipelineRequest` of `@strait/ts/effect` |
| `resolveCodeVersion` of `@strait/ts` | `resolveCodeVersion` of `@strait/ts/node` |

## Durations

Every option that is a length of time takes a number of milliseconds, or a number and `ms`, `s`, `m`, `h` or `d`:
`"1.5s"`, `"30s"`, `"7d"`. A number means what it meant before, so `timeoutMs: 30_000` may become `timeout: 30_000`.
A wrong text such as `"3 days"` does not compile, and at run time the error names the option.

```ts
import { createClient } from "@strait/ts";

const client = createClient({ timeout: "10s", retry: { maxRetries: 5, maxDelay: "1m" } });
```

`maxRetries` counts what `attempts` counted: the tries after the first. `maxRetries: 3`, the default, sends at most 4
requests.

## The client from the environment

`createClient()` reads `STRAIT_API_KEY` and `STRAIT_API_URL`, and `STRAIT_BASE_URL` when there is no `STRAIT_API_URL`.
It does not read `STRAIT_TIMEOUT_MS`, which `createClientFromEnv()` did. If you set that variable, pass it:

```ts
import { createClient } from "@strait/ts";
import { readStraitEnv } from "@strait/ts/node";

const { timeoutMs } = readStraitEnv();
const client = createClient(timeoutMs === undefined ? {} : { timeout: timeoutMs });
```

`createClient({ apiKey })` throws in a browser, where every visitor can read the key. Set `apiUrl` to a route of your
server that adds the key.

## The three times of a workflow

`register` had `timeoutMs` and `runTimeoutMs`, and it was easy to take one for the other. The names say now what each
time ends:

| Option | From, to | What happens when it is over |
| -- | -- | -- |
| `budget` | `"1s"` to `"1d"` | The call starts no new step and answers. Nothing is stopped; the next call goes on. |
| `callTimeout` | `"1s"` to `"1d"` | Strait ends this call. The run goes on with another call. |
| `runTimeout` | `"1s"` to `"30d"` | The run ends. |

`register` checks these ranges before it sends anything.

## A removed wrapper can change the code version

A job whose `input` was `zodSchema(schema)` sent no JSON Schema of it. With `input: schema` it does, so `register`
updates the job once. When your app sets no `codeVersion` and no `STRAIT_CODE_VERSION`, and its host gives no git
commit, the code version is a hash of the definitions, and it changes too. Deploy this change as you deploy any change
of a definition: keep the old build up until its runs have ended. To keep the old hash, write
`customSchema((input) => schema.parse(input))`. More in [`schema-adapters.md`](./schema-adapters.md).

The renames of this page change no code version, no step key and nothing that is saved: runs in flight go on.

## Also new in 0.8

- A run that ends with a step nobody awaited fails with `strait.step_not_awaited`. Add the `await` before you upgrade
  or with it. See "Await every step" in [`workflows.md`](./workflows.md).
