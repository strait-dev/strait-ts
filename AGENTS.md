# @strait/ts for coding agents

You are using `@strait/ts`, the TypeScript SDK of [Strait](https://strait.dev), in someone's project. Strait is an open
source, self-hosted durable execution engine: it saves each step of a workflow, so a run continues after a crash. Read this file whole:
it has the rules and an example of each task. A guide in `docs/`, next to this file, has more on one task. Working on the
SDK's own repository instead? Read [`CONTRIBUTING.md`](./CONTRIBUTING.md).

- **Job**: a function that Strait runs once per attempt. **Workflow**: a durable function made of **steps**; Strait calls
  it again after each wait, and a saved step gives its value without running.
- Your code runs on your servers, behind an HTTPS route (`serve`) or on a long-lived **worker** (`createWorker`).
- ESM only: `"type": "module"`. With `"moduleResolution": "nodenext"` write `"./jobs.js"` where an example has `"./jobs"`.
  Node 22 or later, Bun, Deno, Cloudflare Workers, Vercel Edge, Netlify.
- Every public export has an example in its types: hover it, or read `dist/**/*.d.ts`.

## Install

Use the package manager of the project: `pnpm-lock.yaml` is pnpm, `bun.lock` is Bun, `package-lock.json` is npm.

| | npm | pnpm | Bun |
|---|---|---|---|
| Add | `npm install @strait/ts zod` | `pnpm add @strait/ts zod` | `bun add @strait/ts zod` |
| Typecheck | `npx tsc --noEmit` | `pnpm exec tsc --noEmit` | `bunx tsc --noEmit` |
| Test | `npx vitest run` | `pnpm exec vitest run` | `bun test` |

- Add each package that your own code imports. pnpm finds no package that only `@strait/ts` depends on, `effect` too.
- A schema is Zod, Valibot, ArkType or an Effect Schema, given as it is. For an Effect Schema add `effect@4.2.1`, the exact
  version of the SDK, and import `Schema` from `effect`.
- A worker needs `@bufbuild/protobuf @connectrpc/connect @connectrpc/connect-node` too.

| Import | What |
|---|---|
| `@strait/ts` | Everything below that names no other entry. Promises only. |
| `@strait/ts/worker` | `createWorker` |
| `@strait/ts/testing` | `testWorkflow`, `testJob`, `testTool`, `testWorker`: no server, no key |
| `@strait/ts/serve/cloudflare`, `/lambda`, `/express`, `/fastify`, `/sveltekit`, `/next-pages` | Adapters. Next.js App Router, Bun, Deno, Hono, Netlify and Vercel Edge need none |
| `@strait/ts/browser-route`, `@strait/react` | Runs in a page |
| `@strait/ts/ai` | Text, tool calls and costs of the Vercel AI SDK |
| `@strait/ts/node` | `runCheckDeploy`, `registerFromEnv`, `readStraitEnv`: for scripts and CI |
| `@strait/ts/effect` | The same names, returning Effects |

## A job

```ts
// src/jobs.ts
import { defineError, defineJob } from "@strait/ts";
import { z } from "zod";

export const InvalidEmail = defineError("invalid_email", { retry: false });

export const sendWelcomeEmail = defineJob(
  {
    slug: "send-welcome-email",
    input: z.object({ userId: z.string(), email: z.string() }),
    output: z.object({ sent: z.boolean() }),
    errors: [InvalidEmail],
    retry: { maxAttempts: 5, initialDelay: "2s" },
  },
  async (input, ctx) => {
    if (!input.email.includes("@")) throw new InvalidEmail();
    ctx.log.info("sending", { userId: input.userId });
    return { sent: true };
  }
);
```

- The input is checked before the handler runs. Return JSON; nothing is `null`.
- `output` must go both ways: `z.codec`, not `transform`. List each error the job throws in `errors`.
- `retry: false` on an error stops retries. Any other throw is tried again by the `retry` of the job.
- `ctx`: `runId`, `attempt`, `signal` (pass it to `fetch`), `deadline`, `idempotencyKey` (the same on every attempt: pass it to
  a payment API), `secrets`, `log`, `progress`, `heartbeat`, `checkpoint` and `lastCheckpoint`, `data` (of the run), `memory`
  (of the job), `saveOutput(key, value)`, `chunk`, `reportCost`, `spawn(job, input)` (starts a child, does not wait) and
  `continueAsNew(input)` (starts the next run; return after it).
- **A job has no waits.** To wait for time, an event or a child, write a workflow.
- A duration is `"30s"`, `"5m"`, `"1d"`. A number is in milliseconds.

## A workflow

```ts
// src/workflows.ts
import { defineEvent, defineWorkflow } from "@strait/ts";
import { z } from "zod";
import { sendWelcomeEmail } from "./jobs";

export const verified = defineEvent("user.{userId}.verified", z.object({ at: z.string() }));

export const onboardUser = defineWorkflow(
  { slug: "onboard-user", input: z.object({ userId: z.string(), email: z.string() }) },
  async ({ userId, email }, step) => {
    const { accountId } = await step.run("create-account", () => ({ accountId: `acc_${userId}` }));
    await step.invoke("welcome", sendWelcomeEmail, { userId, email }); // waits for the job
    const answer = await step.waitForEvent("verified", verified({ userId }), { timeout: "3d" });
    if (answer === null) {
      await step.sleep("cool-off", "1d");
      await step.run("send-reminder", () => ({ sent: userId }));
      return { status: "reminded", accountId };
    }
    return { status: "verified", accountId };
  }
);
```

1. **Code outside a step runs again on every call.** Every side effect, and everything that changes between calls (the
   clock, random values, network reads), goes inside `step.run`.
2. **Same steps, same order**, for the same input and saved steps. To change a workflow that has open runs, use
   `if (await step.patched("new-way")) { ... } else { ... }`. Else they end `dead_letter` with `code_changed`.
3. **A step runs at least once.** The one that ran during a crash can run again; a saved one does not. Give calls that must
   not repeat an idempotency key.
4. **Await every step.** A run that ends with a step nobody awaited fails with `strait.step_not_awaited`.
5. **Parallel steps go through `step.all`, `step.race` or `step.select`**, never `Promise.all`. Each branch gets its own
   `step`, and uses only that one:

   ```ts
   const { charge } = await step.all("charge-and-reserve", {
     charge: (s) => s.invoke("charge", chargeCard, { orderId }),
     stock: (s) => s.invoke("reserve", reserveStock, { orderId }),
   });
   ```

6. **Give definitions, not names**: the job to `step.invoke`, the event to `step.waitForEvent`.
7. A declared error of a child is thrown by `step.invoke`: catch it with `instanceof`. `waitForEvent` gives `null` on timeout.
8. A saved value is JSON: a `Date` comes back as text, unless you pass `schema` in the options of the step.
9. A step has its own retries: `step.run(name, fn, { retry: { maxAttempts: 5, initialDelay: "2s" } })`. It
   replaces the policy of the workflow as a whole.
10. To send an event or start a run without waiting, call the client inside `step.run((info) => ...)`, with
    `info.idempotencyKey` as `dedupeKey` or `idempotencyKey`. A loop of more than about 1,000 steps goes on in a new run the
    same way.

The [lint rules](./docs/lint.md) for ESLint and Biome find breaks of rules 1 and 4. Every step: `docs/workflows.md`.

## One value for the app

```ts
// src/app.ts
import { defineApp } from "@strait/ts";
import { sendWelcomeEmail } from "./jobs";
import { onboardUser, verified } from "./workflows";

export const app = defineApp({ jobs: [sendWelcomeEmail], workflows: [onboardUser], events: [verified] });
export type App = typeof app;
```

## Run it: serve

`serve()` gives one `(request: Request) => Promise<Response>` for every job and workflow.

```ts
// app/api/strait/route.ts in Next.js. For Bun and Deno: export default { fetch: serve(...) }
import { serve } from "@strait/ts";
import { app } from "../../../src/app";

export const POST = serve({ jobs: app.jobs, workflows: app.workflows });
```

```ts
// Cloudflare Worker: the secret is a binding, not process.env
import { toCloudflareHandler } from "@strait/ts/serve/cloudflare";
import { app } from "./app";

type Env = { readonly STRAIT_SIGNING_SECRET: string };
export default toCloudflareHandler((env: Env) => ({
  jobs: app.jobs,
  workflows: app.workflows,
  signingSecret: env.STRAIT_SIGNING_SECRET,
}));
```

It reads `STRAIT_SIGNING_SECRET` and does not start without it, except with `NODE_ENV=development`. The signature covers the
raw bytes: mount the route before a body parser such as `express.json()`, and forward every `X-*` and `Strait-*` header.
Every host: `docs/serve.md`.

## Run it: a worker

```ts
// src/worker.ts
import { createWorker } from "@strait/ts/worker";
import { app } from "./app";

// Reads STRAIT_API_KEY (scope workers:connect) and STRAIT_WORKER_ADDR.
await createWorker({ jobs: app.jobs, workflows: app.workflows, queues: ["default"], slots: 4 }).run();
```

`run()` is the whole process: it connects, drains on SIGTERM and SIGINT, and sets the exit code. In a process that does other
work use `start()` and `drain()`. A canceled job keeps its slot until its code returns, so pass `ctx.signal` on. More:
`docs/worker.md`.

## Test without a server

```ts
// test/onboard.test.ts. In Node with Vitest, import from "vitest" instead.
import { expect, test } from "bun:test";
import { testJob, testWorkflow } from "@strait/ts/testing";
import { InvalidEmail, sendWelcomeEmail } from "../src/jobs";
import { onboardUser, verified } from "../src/workflows";

const input = { userId: "u_1", email: "ada@example.com" };

test("a user who verifies", async () => {
  const run = testWorkflow(onboardUser, input);
  expect(await run.drive()).toMatchObject({ status: "waiting" });
  await run.resolveInvoke("welcome", sendWelcomeEmail, { output: { sent: true } });
  expect(await run.sendEvent(verified({ userId: "u_1" }), { at: "2026-01-02" })).toMatchObject({
    status: "completed",
    output: { status: "verified" },
  });
});

test("a user who never verifies gets a reminder", async () => {
  const run = testWorkflow(onboardUser, input);
  await run.drive();
  await run.resolveInvoke("welcome", sendWelcomeEmail, { output: { sent: true } });
  await run.advance("3d");
  expect(await run.advance("1d")).toMatchObject({ status: "completed", output: { status: "reminded" } });
  expect(run.journal().map((row) => row.name)).toContain("send-reminder");
});

test("a welcome email that cannot be sent", async () => {
  const run = testWorkflow(onboardUser, input);
  await run.drive();
  expect(await run.resolveInvoke("welcome", sendWelcomeEmail, { error: new InvalidEmail() })).toMatchObject({
    status: "failed",
  });
});

test("the job", async () => {
  expect(await testJob(sendWelcomeEmail, input)).toMatchObject({ status: "completed", output: { sent: true } });
});
```

- The clock moves only with `advance()`. A child run waits until the test calls `resolveInvoke`.
- `testJob` also gives `logs`, `data`, `memory`, `spawned` and `streamed`. `testTool` and `testWorker` test a tool and a worker.
- Never call a paid model in a test: put a fake one in its place, as in `docs/agents.md`. More: `docs/testing.md`.

## Trigger runs and send events

```ts
// src/trigger.ts
import { createClient } from "@strait/ts";
import { sendWelcomeEmail } from "./jobs";
import { onboardUser, verified } from "./workflows";

const client = createClient(); // reads STRAIT_API_KEY and STRAIT_API_URL

const run = await client.trigger(sendWelcomeEmail, { userId: "u_1", email: "ada@example.com" });
const { sent } = await run.output(); // waits; rejects when the run failed

const started = await client.trigger(
  onboardUser,
  { userId: "u_2", email: "bob@example.com" },
  { idempotencyKey: "onboard-u_2" }
);
const ended = await started.result(); // { ok: true, output } | { ok: false, error }

await client.sendEvent(verified({ userId: "u_2" }), { at: "2030-01-01" });
```

- A run also has `id`, `status()`, `messages()`, `cancel(reason)` and `replay()`. `client.run(definition, id)` gives it again.
- `client.triggerMany(definition, inputs)` starts a run for each input. When only some got through it rejects with
  `strait.trigger_many_failed`: send the others again, each with its `idempotencyKey` from `error.items`.
- With `debounceKey` or `batchKey` there may be no run yet: check `run.started` before `run.id`.
- Code that has only the type of the app: `createClient<App>().app.jobs["send-welcome-email"].trigger(input)`.
- Every REST operation is a method too: `client.runs.list({ query })`. Ids and fields keep the snake_case of the API, and
  `client.paginate` walks a list.
- Every error is a `StraitError` with a stable `code`. The client tries 429, 500 and 502 to 504 again where that is safe, never running a job twice.
- An API key is never in a page: `createClient({ apiKey })` throws in a browser. More: `docs/client.md`.

## Runs in a React page

```ts
// app/api/strait/browser/route.ts: the server. It holds the API key.
import { createBrowserRoute } from "@strait/ts/browser-route";
import { sendWelcomeEmail } from "../../../../src/jobs";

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
// The page. Only `import type` for the app: a value import puts the code of your jobs in the page.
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

`authorize` decides on every trigger and every read: compare the input or the `runId` with the user of the request. More:
`docs/react.md`.

## Settings, register and deploys

Settings are options of the definition, never calls of the REST API. A job takes `retry`, `attemptTimeout`, `runTimeout`,
`ttl`, `queue`, `concurrency`, `rateLimit`, `debounce` or `batch`, and `schedules`. A workflow takes `retry`, `budget`,
`callTimeout`, `runTimeout`, `versionGonePolicy` and `schedules`:
`schedules: { nightly: { cron: "0 3 * * *", timezone: "Europe/Lisbon", input: { full: true } } }`.

```ts
// scripts/deploy.ts: run it after each deploy
import { createClient, register } from "@strait/ts";
import { app } from "../src/app";

await register(createClient(), app, {
  url: "https://shop.example.com/api/strait",
  signingSecret: process.env.STRAIT_SIGNING_SECRET,
});
```

- For an app on a worker pass `{ worker: true }`. The same code a second time writes nothing; `dryRun: true` says what would
  change. A setting that the code leaves out stays as it is in Strait. The handler of a job with `batch` gets a list.
- A run stays on the code version it started on: the `codeVersion` option, else `STRAIT_CODE_VERSION`, else the git commit
  of the host, else a hash of the definitions. Set `STRAIT_CODE_VERSION` on workers.
- Before a deploy that keeps the code version, `await runCheckDeploy(createClient(), app)` of `@strait/ts/node` prints the
  open runs that the new code would break, and sets exit code 1. More: `docs/register.md`, `docs/check-deploy.md`.

## An agent, or any call of a model

Make each turn of the model a job, with `withStrait(model, ctx)` of `@strait/ts/ai`, and call it with `step.invoke`: only a job
can stream text and report a cost. Wait for a person with `step.waitForEvent`. The whole agent: `docs/agents.md`.

## Environment

| Variable | Used by |
|---|---|
| `STRAIT_API_KEY` | `createClient()`, the worker |
| `STRAIT_API_URL` | The address of the Strait server of the project, such as `http://localhost:8080`. Always set it: there is no default, and without it the client, the worker and a `serve()` with workflows do not start |
| `STRAIT_ALLOW_HTTP` | `true` allows plain `http://` for a self-hosted Strait in a private network |
| `STRAIT_SIGNING_SECRET` | `serve()`: the signing secret of the endpoint |
| `STRAIT_WORKER_SIGNING_SECRET` | The worker: the signing secret of workers. With it, only workflow calls that Strait signed run. Needs Strait server 2.1.0 or later: update the server first |
| `STRAIT_WORKER_ADDR` | The gateway of the worker, `localhost:50051` for a local server |
| `STRAIT_CODE_VERSION` | The code version |

Never print or commit the key or a secret.

## When something fails

The message of an error says the fix and ends with a link to its page. The ones that need more:

| You see | Do |
|---|---|
| 401 `strait.bad_signature` | The secret is not the one of the endpoint, or a body parser changed the body. |
| `strait.unsigned`, `strait.invalid_signature` | `STRAIT_WORKER_SIGNING_SECRET` is set on the worker, and Strait has no secret or another one for the environment of its key: `docs/worker.md`. |
| 500 `strait.raw_body_missing` | Mount the route of Strait before the JSON body parser. |
| `strait.missing_run_token` | A proxy dropped `X-Run-Token`: forward the headers unchanged. |
| `strait.invalid_step` | Two steps at once on one branch, the outer `step` in a branch, or a bad name or duration. |
| `strait.invalid_result` | A saved result, a payload or the output of a child does not fit its schema. The message names the field. |
| `strait.run_failed` | The run ended without an output. Declare its error to get it typed. |
| `strait.trigger_buffered` | The job has a debounce window or a batch that its code does not set. Set it on the job, and do not trigger again. |
| `strait.workflow_not_registered` | A schedule needs a workflow of a worker that never connected. Start the worker, then `register` again. |
| `code_changed` | The message names the steps that differ. Use `step.patched()`, or deploy a new code version. |
| `Cannot find module '@bufbuild/protobuf'` | Install the packages of a worker. |

Moving from 0.7? Follow `docs/migrate-0.8.md`. From an earlier version? `docs/migrate-0.7.md` first.
