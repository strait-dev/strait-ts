# Trigger runs

`createClient()` reads `STRAIT_API_KEY` and `STRAIT_API_URL`. Its typed calls take a definition, or the type of an app.
Every operation of the REST API is there too, as `strait.<domain>.<method>`.

Always set `STRAIT_API_URL` to your Strait server, such as `http://localhost:8080` for a local one. The default is
`https://api.strait.dev`, and there is no hosted Strait to use there.

## With the definition

```ts
import { createClient } from "@strait/ts";
import { summarize } from "./jobs";

const strait = createClient();

const run = await strait.trigger(summarize, { text: "a long text" });
const { summary } = await run.output();
```

`strait.trigger` takes a job or a workflow. It checks the input with the schema of the definition and sends it as you
wrote it, so a field with a codec takes its encoded side, such as the text of a date. A wrong input is
`strait.invalid_input`, and nothing is sent.

A run has:

| Member | What it does |
| -- | -- |
| `run.id` | The id, to keep |
| `run.output()` | Waits for the end and gives the output. It rejects with the error of a run that failed, and with `strait.timeout` when the run has not ended at the `timeout`, by default 5 minutes |
| `run.result()` | Waits for the end and gives `{ ok: true, output }` or `{ ok: false, error }`, both typed |
| `run.messages()` | Each change as it happens, until the end. The message of a completed run has its `output`, unless it is large. A run that has ended already gives one message, its end |
| `run.status()` | The status now, without a wait |
| `run.cancel(reason?)` | Cancels the run and the runs below it. A run that was canceled already is no error |
| `run.replay()` | Starts a new run with the input of this one, which must have ended, and gives it with the same types |

The output is checked with the output schema and decoded. With an id that you kept, `strait.run(summarize, id)` gives the
same run again.

`cancel` rejects with `invalid_run_status` when the run ended in another way, and `replay` when it has not ended.
Each call of `replay` starts a run. When the network fails, the client sends the request again with the same
idempotency key, so one call never starts two. If the error still reaches you, the run may exist: look for it before you
call `replay` again.

A read, and a call with an idempotency key, is sent again after a 500, 502, 503 or 504, a timeout or an error of the
network, up to `retry.maxRetries` times, by default 3. Any other write is sent once, since nobody knows whether it was
done. A 429 is tried again for every call: the server did nothing. A wait that the server asks for and that is longer
than `retry.maxDelay`, by default 30 seconds, ends the retries. A 409 that says an earlier request with the key is still
being processed is waited for, up to about 7 seconds with the default retries, and then gives the answer of that request.
The message of an error says how often the request was sent when it was more than once.

The client finds the definition in Strait by its slug and keeps the id, so only the first trigger of a definition makes
another request. When Strait has no such slug, the error is `not_found`: register your code first.

## Errors

A promise says nothing of how it rejects, so ask for the error as a value with `result()`:

```ts
import { createClient, defineError, defineJob } from "@strait/ts";
import { z } from "zod";

const CardDeclined = defineError("card_declined", { data: z.object({ last4: z.string() }), retry: false });
const charge = defineJob(
  { slug: "charge", input: z.object({ last4: z.string() }), errors: [CardDeclined] },
  async ({ last4 }) => {
    throw new CardDeclined({ last4 });
  }
);

const run = await createClient().trigger(charge, { last4: "0000" });
const ended = await run.result();
if (!ended.ok && ended.error._tag === "card_declined") {
  console.log(`declined: ${ended.error.data.last4}`);
}
```

Every end that is no declared error, such as a crash or a cancel, is a `StraitError` with code `strait.run_failed`.
`result()` rejects only when the run cannot be read. `output()` rejects with the same errors, and `instanceof
CardDeclined` works on them.

## Options

```ts
import { createClient } from "@strait/ts";
import { summarize } from "./jobs";

await createClient().trigger(
  summarize,
  { text: "a long text" },
  { idempotencyKey: "article-1", startAt: new Date("2030-01-01T09:00:00Z"), ttl: "1h" }
);
```

Jobs and workflows take `idempotencyKey`, `concurrencyKey`, `priority` and `ttl`. Only jobs take `startAt`, `tags`,
`maxAttempts`, `debounceKey` and `batchKey`. An empty or blank `idempotencyKey` is `strait.invalid_input`, and nothing is
sent.

With `debounceKey` or `batchKey` the job may buffer the trigger, which has no run yet. The types say so:

```ts
import { createClient } from "@strait/ts";
import { summarize } from "./jobs";

const trigger = await createClient().trigger(summarize, { text: "draft 2" }, { debounceKey: "article-1" });
if (trigger.started) {
  console.log(trigger.id);
} else {
  console.log(`buffered by a ${trigger.bufferedBy}`);
}
```

A job with a debounce window or a batch buffers every trigger. When its code sets `debounce` or `batch`, the types of every
trigger say so. When only the dashboard does, and the trigger has neither key, it rejects with `strait.trigger_buffered`:
Strait took it, so do not send it again. A trigger of `strait.app` has no code to ask, so it gives `started: false` then.

A workflow refuses the options of a job with `strait.invalid_input`, which names the option. The types refuse them too.

## Many runs at once

`strait.triggerMany` starts a run for each input and gives the runs in the order of the inputs:

```ts
import { createClient, StraitError } from "@strait/ts";
import { summarize } from "./jobs";

const articles = [
  { id: "a_1", text: "one" },
  { id: "a_2", text: "two" },
];

try {
  const runs = await createClient().triggerMany(
    summarize,
    articles.map(({ text }) => ({ text })),
    { idempotencyKeys: articles.map(({ id }) => id) }
  );
  console.log(runs.map(({ id }) => id));
} catch (error) {
  if (error instanceof StraitError && error.items !== undefined) {
    for (const [index, item] of error.items.entries()) {
      console.log(articles[index]?.id, item.state, item.runId ?? item.message);
    }
  }
  throw error;
}
```

- Every input is checked before the first is sent. A wrong one is `strait.invalid_input` with its place in `field`,
  such as `inputs.3`.
- The other options are those of `trigger` and count for every run. `idempotencyKeys` has one key for each input, no
  two the same and none blank. Left out, each input has a new key.
- Jobs go in requests of up to 500 inputs or 1 MB. An input that is larger goes on its own. Workflows go one by one,
  and so do jobs that have `debounce` or `batch` in their code, or get a `debounceKey` or a `batchKey`: check `started`
  of each result, as with `trigger`.
- When the server refuses an input, the others are still sent. A request starts all of its runs or none, so one wrong
  input also holds back those that went with it.
- After any other error, such as a missing permission or no network, nothing more is sent.

When no run started, the promise rejects with the first error. When some did, or may have, it rejects with
`strait.trigger_many_failed`. Its `items` say for each input, in order, what became of it:

| `state` | Meaning |
| -- | -- |
| `started` | It has the run `runId` |
| `buffered` | Strait took it, and a debounce or a batch of the job holds it. Do not send it again |
| `not_started` | It has no run. `code` and `message` say why |
| `unknown` | The request got no whole answer, so it may have a run |

Send the inputs that are `not_started` or `unknown` again, each with its `idempotencyKey` from `items`. One that has a
run gives that run.

## With only the type of the app

Another service often has no code of your jobs, only a type. Export the type of [`defineApp`](./authoring.md#one-value-for-the-whole-service),
and give it to `createClient`:

```ts fragment
import { createClient } from "@strait/ts";
import type { App } from "@acme/jobs"; // export type App = typeof app

const strait = createClient<App>();
const run = await strait.app.jobs["send-email"].trigger({ to: "ada@example.com" });
await strait.app.workflows.checkout.run(runId).output();
```

A slug that the app does not have does not compile. There is no schema at run time here, so:

- the input is checked by Strait and by the code that runs it, not before it is sent
- the output is the JSON of the run, by the types of the app: the text of a date, not a `Date`
- a declared error has its type in `_tag`, and its `data` is `unknown`

Update the type when you deploy the app.

## Send an event

```ts
import { createClient } from "@strait/ts";
import { verified } from "./workflows";

await createClient().sendEvent(verified({ userId: "u_1" }), { at: "2030-01-01" }, { dedupeKey: "webhook-123" });
```

A blank `dedupeKey` is `strait.invalid_input`. The payload is checked with the schema of [the event](./workflows.md#events). Every run that waits for it goes on.

## Follow a run

```ts fragment
for await (const message of run.messages()) {
  console.log(message.status, message.output);
}
```

`messages`, and `strait.subscribe(runId)` below it, open the stream again after a drop. The pause before it is at most
0.5 seconds, doubles up to 30 seconds, starts again after a message, and is never shorter than the `Retry-After` of the
server. Strait replays no message, so the run is read after each reopen, and its status comes as a `status_change`
message when it changed. The loop throws after 10 tries in a row that failed (after the first with
`retry: { maxRetries: 0 }`), and at once for 401, 403 or 404. Leaving the loop closes the connection.

## Options of the client

| Option | Variable, when the option is not given | Default | What it is |
| -- | -- | -- | -- |
| `apiUrl` | `STRAIT_API_URL`, then `STRAIT_BASE_URL` | `https://api.strait.dev`, which is no server you can use: always set it | The address of your Strait server. |
| `apiKey` | `STRAIT_API_KEY` | none | Required, except in a browser, which refuses it. Sent as a bearer token and never printed. |
| `allowHttp` | `STRAIT_ALLOW_HTTP` | `false` | Allows plain `http://` for a server that is not on localhost. See [below](#strait-in-your-own-network). |
| `timeout` | none | `"30s"` | How long one try may take, its body included. |
| `retry` | none | `{ maxRetries: 3, maxDelay: "30s" }` | Tries after the first one: `maxRetries: 3` sends at most 4 requests. |
| `headers` | none | none | Extra headers on every request. |
| `fetch` | none | `globalThis.fetch` | Your own `fetch`, for tests and proxies. |

An option wins over its variable, and an empty variable counts as not set. A runtime without `process.env`, such as a
Cloudflare Worker without `nodejs_compat`, needs the options.

A page of your users never calls Strait with a key: use [`@strait/react`](./react.md). A dashboard for your own team can
call the whole REST API through a proxy of yours that checks who is asking and adds the key:

```ts
import { createClient } from "@strait/ts";

export const clientOf = (session: string) =>
  createClient({
    apiUrl: "https://app.example.com/api/strait",
    headers: { authorization: `Bearer ${session}` },
  });
```

## Strait in your own network

The client, `serve()` and the worker take `https://` addresses, and plain `http://` only for localhost: the API key and
the run tokens go with each request. When you host Strait yourself and reach it inside a private network, say that plain
`http://` is fine there:

```bash
STRAIT_API_URL=http://strait:8080
STRAIT_WORKER_ADDR=http://strait:50051
STRAIT_ALLOW_HTTP=true
```

Or in code, with `allowHttp: true` in `createClient`, `serve`, `createWorker` and `createBrowserRoute`. Everybody who can
read the traffic of that network can then read the API key. Write the `http://` in the worker address: a bare
`strait:50051` is `https`. Only `true` and `1` turn the variable on.

## From Effect

`makeClient` of `@strait/ts/effect` has the same calls as Effects. `output()` fails with the declared errors, so there is
no `result()`, `messages` is a `Stream`, and `status` and `replay` are Effects, not functions: `yield* run.status`.

```ts
import { Effect } from "effect";
import { StraitClient } from "@strait/ts/effect";
import { summarize } from "./jobs";

export const program = Effect.gen(function* () {
  const strait = yield* StraitClient;
  const run = yield* strait.trigger(summarize, { text: "a long text" });
  return yield* run.output();
});
```

The `StraitClient` service has no app type. For `client.app`, build the client with `makeClient<App>()`.
