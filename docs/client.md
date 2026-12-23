# Trigger runs

`createClient()` reads `STRAIT_API_KEY` and `STRAIT_API_URL`. Its typed calls take a definition, or the type of an app.
Every operation of the REST API is there too, as `strait.<domain>.<method>`.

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
| `run.output()` | Waits for the end and gives the output. It rejects with the error of a run that failed |
| `run.result()` | Waits for the end and gives `{ ok: true, output }` or `{ ok: false, error }`, both typed |
| `run.messages()` | Each change as it happens, until the end. The message of a completed run has its `output`, unless it is large |

The output is checked with the output schema and decoded. With an id that you kept, `strait.run(summarize, id)` gives the
same run again.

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
`maxAttempts`, `debounceKey` and `batchKey`.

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

A job with a debounce window or a batch buffers every trigger. Without one of the two keys, that trigger rejects with
`strait.trigger_buffered`: Strait took it, so do not send it again.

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

The payload is checked with the schema of [the event](./workflows.md#events). Every run that waits for it goes on.

## From Effect

`makeClient` of `@strait/ts/effect` has the same calls as Effects. `output()` fails with the declared errors, so there is
no `result()`, and `messages` is a `Stream`.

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
