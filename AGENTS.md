# @strait/ts for coding agents

You are using `@strait/ts`, the TypeScript SDK of [Strait](https://strait.dev), in someone's project. This file tells
you how to do the common tasks right the first time. Working on the SDK's own repository instead? Read
[`CONTRIBUTING.md`](./CONTRIBUTING.md).

- It needs a **Strait v2 server**. Versions below 0.7.0 speak v1 and are deprecated.
- ESM only, Node 22 or later, Bun, Deno, Cloudflare Workers, Vercel Edge, Netlify.
- Every public export has TSDoc with an example: hover it, or read `dist/**/*.d.ts`.
- The guides are in `docs/` next to this file; `llms-full.txt` holds all of them in one file.

## Words

| Word | Meaning |
|---|---|
| Job | A function Strait runs once per attempt: `defineJob`. Retries are Strait's. |
| Workflow | A durable function made of steps: `defineWorkflow`. Strait calls it again after each wait; saved steps return their saved value without running. |
| Step | One saved unit of a workflow: `step.run`, `step.sleep`, `step.waitForEvent`, ... |
| Endpoint | Your HTTPS route that `serve()` answers. Strait signs each call with the endpoint signing secret. |
| Worker | A long-lived process that takes runs over a gRPC stream: `createWorker`. No public URL needed. |
| Event | A key and a payload that a run waits for and other code sends: `defineEvent`. |
| Declared error | An error type you define with `defineError`; Strait records its type and data and knows whether to retry. |

## Imports

| Import | What |
|---|---|
| `@strait/ts` | `defineJob`, `defineWorkflow`, `defineEvent`, `defineError`, `defineTool`, `defineApp`, `serve`, `createClient`, `register`, `checkDeploy`, schemas. Promises only. |
| `@strait/ts/serve/cloudflare`, `/lambda`, `/express`, `/fastify`, `/sveltekit`, `/next-pages` | Host adapters. Next.js App Router, Bun, Deno, Hono, Netlify and Vercel Edge need none. |
| `@strait/ts/worker` | `createWorker`. Also install `@bufbuild/protobuf @connectrpc/connect @connectrpc/connect-node`. |
| `@strait/ts/testing` | `testWorkflow`, `testJob`, `testTool`, `testWorker`: offline, no server, no key. |
| `@strait/ts/node` | `runCheckDeploy`, `registerFromEnv`, `resolveCodeVersion`: for scripts and CI. |
| `@strait/ts/effect` | The same names returning Effects, for Effect code. |
| `@strait/ts/ai` | Cost tracking for the Vercel AI SDK. |

Schemas: pass an Effect Schema (`Schema.Struct(...)`) or any Standard Schema (Zod, Valibot, ArkType) directly.

## A job

```ts
// src/jobs.ts
import { defineError, defineJob } from "@strait/ts";
import { Schema } from "effect";

export const InvalidEmail = defineError("invalid_email", { retry: false });

export const sendWelcomeEmail = defineJob(
  { slug: "send-welcome-email", input: Schema.Struct({ userId: Schema.String, email: Schema.String }) },
  async (input, ctx) => {
    if (!input.email.includes("@")) throw new InvalidEmail();
    await ctx.checkpoint({ step: "validated" });
    return { sent: true, email: input.email };
  }
);
```

- The input is checked before the handler runs; a bad input never reaches it.
- Give `output` a schema when other code reads the result. It must go both ways: `z.codec` or an Effect Schema, not a
  `transform`. List the errors the job throws in `errors`, so a workflow that invokes it gets them typed.
- Return JSON. A handler that returns nothing has the output `null`.
- A thrown `defineError` class is a declared error: `retry: false` stops retries. Any other throw is retried by the
  job's policy in Strait.
- `ctx` is the run: `ctx.log`, `ctx.progress`, `ctx.heartbeat()`, `ctx.checkpoint()`, `ctx.lastCheckpoint` (on a
  retry), `ctx.idempotencyKey` (the same on every attempt: pass it to a payment API), `ctx.deadline` (a `Date` or
  `undefined`), `ctx.data` (run data), `ctx.memory` (job memory), `ctx.spawn(job, input)` (starts a child by its definition, never its slug, and does not wait), `ctx.continueAsNew(input)` (starts the next run of this job; this one goes on, so return after it), `ctx.saveOutput(key, value)`, `ctx.secrets`, `ctx.signal` (aborted at the
  deadline, or when Strait ended the run: pass it to `fetch`).
- A job has no waits. To wait for an event or for the output of a child, write a workflow.

## Serve jobs and workflows over HTTPS

`serve({ jobs, workflows })` returns one `(request: Request) => Promise<Response>`. It reads `STRAIT_SIGNING_SECRET`
and refuses to start without it, except with `NODE_ENV=development`. Strait routes by `?strait_job=<slug>`.

```ts
// Next.js App Router: app/api/strait/route.ts
import { serve } from "@strait/ts";
import { sendWelcomeEmail } from "../../../src/jobs";

export const POST = serve({ jobs: [sendWelcomeEmail] });
```

```ts
// Bun: src/server.ts
import { serve } from "@strait/ts";
import { sendWelcomeEmail } from "./jobs";

export default { fetch: serve({ jobs: [sendWelcomeEmail] }) };
```

```ts
// Cloudflare Worker: the secret is a binding, not process.env
import { toCloudflareHandler } from "@strait/ts/serve/cloudflare";
import { sendWelcomeEmail } from "./jobs";

type Env = { readonly STRAIT_SIGNING_SECRET: string };
export default toCloudflareHandler((env: Env) => ({ jobs: [sendWelcomeEmail], signingSecret: env.STRAIT_SIGNING_SECRET }));
```

Express: mount the route before `express.json()`; the signature covers the raw bytes. See `docs/serve.md` for every
host. Never parse and re-serialize the body before `serve()`, and forward every `X-*` and `Strait-*` header.

## A worker

```ts
// src/main.ts
import { createWorker } from "@strait/ts/worker";
import { transcodeVideo } from "./jobs";

// Reads STRAIT_API_KEY (scope workers:connect) and STRAIT_WORKER_ADDR.
export const makeWorker = () => createWorker({ queues: ["media"], slots: 4, jobs: [transcodeVideo] });

if (import.meta.main) {
  await makeWorker().run();
}
```

A canceled job keeps its worker slot until its code returns: pass `ctx.signal` to `fetch` and check it in long loops.

`run()` makes the worker the whole process: it drains on SIGTERM and SIGINT, a second signal ends it at once, and the exit
code is 0 after a drain and 1 after an error, which is in the log. It never rejects. In a process that does other work, use
`start()`, `drain()` and `closed`. `drain()` finishes the calls in hand and takes no new ones. A refusal that reconnecting cannot fix (a bad or ended key, a protocol version
or worker id the gateway refuses, a quota, a broken option) stops the worker with a `WorkerError` whose `code` says
which; everything else reconnects. `start()` rejects with `worker_stopped` when the worker ends before it connected.
The worker and `serve()` log each failed attempt (message and stack, never secrets, inputs, outputs or headers) to the
console; `logger` takes a level, a function or `false`. Set `STRAIT_CODE_VERSION` on workers (see code versions below).

## A workflow

```ts
import { defineError, defineEvent, defineWorkflow } from "@strait/ts";
import { Schema } from "effect";

export const verified = defineEvent("user.{userId}.verified", Schema.Struct({ at: Schema.String }));

export const CardDeclined = defineError("card_declined", {
  data: Schema.Struct({ last4: Schema.String }),
  retry: false,
});

export const onboardUser = defineWorkflow(
  { slug: "onboard-user", errors: [CardDeclined] },
  async (input: { userId: string }, step) => {
    const { accountId } = await step.run("create-account", () => ({ accountId: `acc_${input.userId}` }));
    await step.sleep("wait-a-day", "1d");
    const answer = await step.waitForEvent("verified", verified({ userId: input.userId }), { timeout: "3d" });
    if (answer === null) {
      await step.run("send-reminder", () => ({ sent: input.userId }));
      return { status: "reminded", accountId };
    }
    return { status: "verified", accountId };
  }
);
```

The rules that matter:

1. **Code outside a step runs again on every call.** Strait calls the function again after each sleep, event and
   child run. Put every side effect (writes, emails, payments) and everything that changes between calls (the clock,
   random numbers, network reads) inside `step.run`. The value a step returns is saved and given back on later calls.
2. **Same steps, same order.** For the same input and the same saved steps, the function must call the same step
   names in the same order. A run whose saved steps no longer fit the code ends `dead_letter` with `code_changed`. To
   change a running workflow, use `if (await step.patched("new-way")) { ... } else { ... }`.
3. **Parallel work goes through `step.all`, `step.race` or `step.select`.** Each branch gets its own `step`:

   ```ts
   const { charge } = await step.all("charge-and-reserve", {
     charge: (s) => s.invoke("charge", chargeCard, { orderId }),
     stock: (s) => s.invoke("reserve", reserveStock, { orderId }),
   });
   ```

   `Promise.all([step.run(...), step.run(...)])` throws `strait.invalid_step`, and so does using the outer `step`
   inside a branch.
4. **Await every step.** A run that ends with a step nobody awaited fails with `strait.step_not_awaited`, also when
   the step worked. `step.defer` and the losers of `step.race` are fine.
5. **A step has a retry policy.** `step.run(name, fn, { retry: { maxAttempts: 5, initialDelay: "2s", maxDelay: "5m" } })`.
   Write the unit: a number is in milliseconds.
6. **Declared errors cross runs.** A child that throws `CardDeclined` makes `step.invoke` in the parent throw
   `CardDeclined`; catch it with `instanceof`. In Effect code, `Effect.catchTag("card_declined", ...)`.
6. **Values are JSON.** A step's value is what JSON makes of it: a `Date` comes back as a string unless you pass
   `options.schema`.
7. **Give definitions, not names.** `step.invoke`, `step.select` and `ctx.spawn` take the job or workflow, and a wait
   takes an event of `defineEvent`: `verified({ userId })`. The compiler then checks the input, the output and the
   payload. Never write an event key by hand in two places.
8. `waitForEvent` gives `null` on timeout. Its `filter` is `{ eq: [["path", "value"]], ne: [...], has: ["path"] }`.
9. Step names: 1 to 255 characters.
10. The third argument, `ctx`, has `runId` and `idempotencyKey`, the same in every call. Inside a step use
    `info.idempotencyKey` for calls to other services.
11. To send an event or start a run that nobody waits for, use the client inside `step.run`, with `info.idempotencyKey`
    as `dedupeKey` or `idempotencyKey`. A loop of more than about 1,000 steps goes on in a new run the same way: see "A loop that
    is long" in `docs/workflows.md`.

Every step: `docs/workflows.md`.

## One value for the whole service

```ts
// src/app.ts
import { defineApp } from "@strait/ts";
import { sendWelcomeEmail } from "./jobs";
import { onboardUser, verified } from "./workflows";

export const app = defineApp({ jobs: [sendWelcomeEmail], workflows: [onboardUser], events: [verified] });
export type App = typeof app;
```

Give `app.jobs` and `app.workflows` to `serve()` and `createWorker()`, and the app itself to `register()`. Two definitions with one slug do not
compile.

## Test without a server

```ts
import { expect, test } from "bun:test";
import { testJob, testWorkflow } from "@strait/ts/testing";
import { onboardUser, verified } from "../src/workflows";
import { sendWelcomeEmail } from "../src/jobs";

test("a user who never verifies gets a reminder", async () => {
  const run = testWorkflow(onboardUser, { input: { userId: "u_1" } });
  expect((await run.drive()).status).toBe("waiting");
  await run.advance("1d");
  expect(await run.advance("3d")).toMatchObject({ status: "completed", output: { status: "reminded" } });
  expect(run.journal().map((row) => row.name)).toContain("send-reminder");
});

test("an event ends the wait", async () => {
  const run = testWorkflow(onboardUser, { input: { userId: "u_1" } });
  await run.drive();
  await run.advance("1d");
  expect(await run.sendEvent(verified({ userId: "u_1" }), { at: "2026-01-02" })).toMatchObject({ status: "completed" });
});

test("a job", async () => {
  expect(await testJob(sendWelcomeEmail, { userId: "u_1", email: "a@b.co" })).toMatchObject({ status: "completed" });
});
```

The clock moves only with `advance()`, so a 3-day wait takes no real time. A child run of `step.invoke` waits until
the test calls `run.resolveInvoke(stepName, child, { output })` or `{ error: new CardDeclined({ last4 }) }`, where `child`
is the job or workflow the step invokes. `error.data` of an outcome has the type of the declared errors. A failing
expectation prints the whole outcome, including what the run waits for.

- `testJob` gives what the job did next to its output: `logs`, `data`, `memory`, `spawned`, `streamed` and `calls`. Give
  it `data` and `memory` that earlier runs kept, `signal` to cancel the run, or `timeout`.
- `testTool(tool, input)` calls a tool with both of its schemas.
- `testWorker({ jobs, tools })` runs them on a real worker without a server, to test slots, a drain or
  `dropConnection()`.
- `testWorkflow(workflow, { runTimeout })` ends the run `timed_out`; `run.dropConnection()` loses the answer of a save.
- A test never calls a paid model: put a fake one in its place, as in `docs/agents.md`. More: `docs/testing.md`.

## An agent, or any call of a model

A step of a workflow has no `chunk`, `log` or `reportCost`: only a job has them. Make each turn of the model a job, with
`withStrait(model, ctx)` from `@strait/ts/ai`, and call it with `step.invoke`. Wait for a person with
`step.waitForEvent`. The whole agent, in less than 60 lines: `docs/agents.md`.

## Call the API

```ts
import { createClient } from "@strait/ts";
import { sendWelcomeEmail } from "./jobs";
import { onboardUser, verified } from "./workflows";

const client = createClient(); // reads STRAIT_API_KEY and STRAIT_API_URL

// Trigger a job or a workflow with its definition, then wait for the output.
const run = await client.trigger(sendWelcomeEmail, { userId: "u_1", email: "ada@example.com" });
const { sent } = await run.output();

// Or the output and the error as values, or each change as it happens.
const started = await client.trigger(onboardUser, { userId: "u_2" }, { idempotencyKey: "onboard-u_2" });
const ended = await started.result(); // { ok: true, output } | { ok: false, error }
for await (const message of started.messages()) console.log(message.status);

// The status now, without a wait. `started.cancel("reason")` and `started.replay()` are there too.
const status = await started.status();

// A run for each input, in the order of the inputs.
const runs = await client.triggerMany(onboardUser, [{ userId: "u_3" }, { userId: "u_4" }], {
  idempotencyKeys: ["onboard-u_3", "onboard-u_4"],
});

// Send an event to the runs that wait for it.
await client.sendEvent(verified({ userId: "u_2" }), { at: "2030-01-01" });
```

- Pass the definition, never its slug. Code with only the type of the app uses
  `createClient<App>().app.jobs["send-welcome-email"].trigger(input)`.
- With `debounceKey` or `batchKey` there may be no run yet: check `trigger.started` before `trigger.id`.
- `triggerMany` rejects with `strait.trigger_many_failed` when only some inputs got through: `error.items` has the `state`,
  the `runId` and the `idempotencyKey` of each. Do not send all of them again without those keys.
- Only jobs take `startAt`, `tags`, `maxAttempts`, `debounceKey` and `batchKey`; a workflow refuses them.
- `client.run(sendWelcomeEmail, runId)` gives a run again from its id.
- More: `docs/client.md`.

Every REST operation is a method: `client.<domain>.<method>({ path, query, body })`. Lists return
`{ data, has_more, next_cursor }`; `client.paginate` walks them. Errors are one `StraitError` with `code`, `message`,
`field`, `requestId`, `status`. The client retries 429 and 503 and adds an idempotency key to operations that take
one, so a retry never runs a job twice. Ids are checked before they go into a path; a
wrong one is `strait.invalid_input`. An error of the network says why in its message and keeps the error of
the runtime as `cause`; the stack starts at your line. `client.subscribe` connects again after a drop, reads the run
for what it missed, and throws after 10 tries in a row that failed. Never put an API key in browser code: `createClient({ apiKey })` throws there. Pages use the route
and the hooks below.

## Use runs in a React page

```ts
// app/api/strait/browser/route.ts: the server. It holds the API key.
import { createBrowserRoute } from "@strait/ts/browser-route";
import { sendWelcomeEmail } from "./jobs";

declare const userOf: (request: Request) => Promise<{ readonly id: string } | null>;

const route = createBrowserRoute({
  allow: [sendWelcomeEmail],
  authorize: async ({ request, input }) => {
    const user = await userOf(request);
    return user !== null && user.id === input.userId;
  },
});
export { route as GET, route as POST };
```

```tsx
// The page. It imports only the type of the app.
import { createHooks } from "@strait/react";
import type { App } from "./app";

const { useTrigger } = createHooks<App>();

export const Welcome = ({ userId, email }: { readonly userId: string; readonly email: string }) => {
  const { trigger, run, error, isLoading } = useTrigger("send-welcome-email");
  return (
    <button disabled={isLoading} onClick={() => trigger({ userId, email })} type="button">
      {error?.message ?? run?.error?.message ?? run?.status ?? "Send"}
    </button>
  );
};
```

- `authorize` decides on every trigger and every read. Always compare the input or the `runId` with the user of the
  request; `authorize: () => true` opens the jobs of `allow` to everybody.
- `import type` for the app: a value import would put the code of your jobs in the page.
- `error` is a request that failed; `run.error` is why the run failed. More: `docs/react.md`.

## Register and code versions

Settings are options of the definition, never calls of the REST API:

```ts
import { defineJob } from "@strait/ts";
import { z } from "zod";

export const syncOrders = defineJob(
  {
    slug: "sync-orders",
    input: z.object({ full: z.boolean() }),
    retry: { maxAttempts: 5, initialDelay: "2s" },
    attemptTimeout: "10m",
    concurrency: { total: 20, perKey: 1 },
    schedules: { nightly: { cron: "0 3 * * *", timezone: "Europe/Lisbon", input: { full: true } } },
  },
  async (input) => ({ full: input.full })
);
```

- A job takes `retry`, `attemptTimeout`, `runTimeout`, `ttl`, `queue`, `concurrency`, `rateLimit`, `debounce` or `batch`
  (one of them), and `schedules`. A workflow takes `retry`, `budget`, `callTimeout`, `runTimeout`, `versionGonePolicy` and
  `schedules`.
- The handler of a job with a `batch` gets a list of inputs.
- After a deploy run `register(createClient(), app, { url, signingSecret })`, or `{ worker: true }` for an app on
  `createWorker()`. The same code a second time writes nothing. `dryRun: true` says what would change.
- A setting that the code leaves out stays as it is in Strait, also one that you delete from the code.
- `strait sync` and `strait deploy` of the CLI do not apply the settings of jobs or schedules yet. `register` does.
- Start a worker once before you register the schedule of one of its new workflows. More: `docs/register.md`.
- The code version comes from the running code: the `codeVersion` option or `STRAIT_CODE_VERSION`, else the host's
  git commit (Vercel, Cloudflare Pages, Render, Railway, Netlify, GitHub Actions), else a hash of the definitions.
  Runs are pinned to the version they started on.

## Check a deploy

Before a deploy that keeps the code version, find the open runs the new code would break:

```ts
import { createClient } from "@strait/ts";
import { runCheckDeploy } from "@strait/ts/node";
import { app } from "./app";

// prints each run that breaks with its step; exit code 1 when one breaks or could not be checked
await runCheckDeploy(createClient(), app);
process.exit();
```

- It needs `runs:read` and `workflows:read`, writes nothing and runs no step. Code between steps does run.
- `checkDeploy(client, app)` of `@strait/ts` gives the answer as data. Only `result: "ok"` means safe: `not_checked` does not.
- `testWorkflow.fromRun(workflow, { client, runId })` checks one run in a test, or a saved one with `{ journal, input }`.
- More: `docs/check-deploy.md`.

## Environment

| Variable | Used by |
|---|---|
| `STRAIT_SIGNING_SECRET` | `serve()`: the endpoint signing secret. Required outside `NODE_ENV=development`. |
| `STRAIT_API_KEY` | `createClient()`, `registerFromEnv()`, the worker (scope `workers:connect`) |
| `STRAIT_API_URL` | `createClient()`, `registerFromEnv()`, the run API of `serve()` and the worker; default `https://api.strait.dev` |
| `STRAIT_WORKER_ADDR` | the worker gateway |
| `STRAIT_CODE_VERSION` | the code version, above the host's commit |

Never print or commit `STRAIT_API_KEY` or `STRAIT_SIGNING_SECRET`.

## When something fails

| You see | Do |
|---|---|
| `strait.missing_secret` at start | Set `STRAIT_SIGNING_SECRET`, or `serve({ signingSecret })`. |
| 401 `strait.bad_signature` | The secret is not the endpoint's; or a body parser changed the body. |
| 500 `strait.raw_body_missing` | Mount Strait's route before the JSON body parser. |
| `strait.not_json` | The output holds a BigInt, NaN, Infinity, a cycle, a Map or a Set: the message says where. |
| `worker_config_invalid` | The message names the option and the environment variable to fix. |
| `strait.missing_run_token` | A proxy dropped `X-Run-Token`: forward headers unchanged. |
| `strait.invalid_step` | Two steps at once on one branch, the outer `step` in a branch, or a bad name or duration. |
| `strait.run_failed` | The run ended without an output: the message says why. Declare the error to get it typed. |
| `strait.trigger_buffered` | The job buffers its triggers, with a debounce window or a batch that its code does not set. Set `debounce` or `batch` on the job, or pass `debounceKey` or `batchKey`, and do not trigger again. |
| `strait.workflow_not_registered` | A schedule waits for a workflow of a worker that never connected. Start the worker, then run `register` again. |
| `strait.trigger_many_failed` | Some inputs of `triggerMany` have a run and some do not. Read `error.items` and send the others again, each with its `idempotencyKey` from there. |
| `strait.step_not_awaited` | `await` the step the message names, or give parallel steps to `step.all`. |
| `strait.invalid_result` | A saved result, an event payload or the output of a child does not fit its schema. The message names the step and the field. |
| `code_changed` | The message names the steps that differ. Move clocks and random values into `step.run`, use `step.patched()` for a change, or deploy it as a new code version. |
| `Cannot find module '@bufbuild/protobuf'` | Install the worker's peers (see Imports). |

Each error code has a page at `https://docs.strait.dev/errors/<code>`. Moving from 0.7? Read `docs/migrate-0.8.md`.
From an earlier version? Read `docs/migrate-0.7.md` first.
