# Settings and registration

Everything about a job or a workflow is written next to its handler. After a deploy, one `register` brings Strait in line
with the code.

## The settings of a job

```ts
import { defineJob } from "@strait/ts";
import { z } from "zod";

export const syncOrders = defineJob(
  {
    slug: "sync-orders",
    input: z.object({ since: z.string(), full: z.boolean() }),
    retry: { maxAttempts: 5, initialDelay: "2s", maxDelay: "5m" },
    attemptTimeout: "10m",
    runTimeout: "2h",
    ttl: "1d",
    queue: "imports",
    concurrency: { total: 20, perKey: 1 },
    rateLimit: { limit: 100, per: "1m" },
    schedules: {
      nightly: {
        cron: "0 3 * * *",
        timezone: "Europe/Lisbon",
        overlapPolicy: "skip",
        input: { since: "yesterday", full: true },
      },
    },
  },
  async (input, ctx) => {
    ctx.log.info("syncing", { since: input.since });
    return { synced: true };
  }
);
```

| Setting | What it does |
| -- | -- |
| `retry` | How often a failed attempt is tried again, and the wait before each try. The same `RetryPolicy` as `step.run`. |
| `attemptTimeout` | How long one attempt may take, `"1s"` to `"1d"`. Then it is stopped, and tried again by `retry`. |
| `runTimeout` | How long a run may take with all its attempts and the waits between them, `"1s"` to `"30d"`. Then the run ends. |
| `ttl` | A run that did not start within this time ends as `expired`, `"1s"` to `"30d"`. |
| `queue` | The queue of the runs. A worker takes the runs of its own `queues` only, so give it this one. |
| `concurrency` | How many runs go at once: `total`, and `perKey` for those with one `concurrencyKey` of the trigger. |
| `rateLimit` | How many runs start in a window of time. |
| `debounce` | Waits this long for a newer trigger and runs only the last one, `"1s"` to `"1d"`. |
| `batch` | Collects the triggers of a `window` into one run, whose handler gets a list. |
| `schedules` | When Strait starts a run by itself, each with a name. |

- A setting that you leave out is not sent: Strait keeps what it has, so a value of the dashboard stays. This also holds
  for one field of `retry`.
- **A setting that you delete from the code stays at its last value.** Set the value you want, or change it in the
  dashboard.
- Durations are texts such as `"30s"`, or milliseconds. Strait counts whole seconds here: part of a second is rounded up.
- A wrong value does not compile where the types can say it. Else `defineJob` throws `strait.invalid_config`, and `field`
  names the setting, such as `rateLimit.per` or `schedules.nightly.cron`.

### A debounce window or a batch

A job has one of the two. A trigger of such a job may give no run yet, and its type says so: read `started` first.

```ts
import { createClient, defineJob } from "@strait/ts";
import { z } from "zod";

export const indexPages = defineJob(
  { slug: "index-pages", input: z.object({ url: z.string() }), batch: { window: "10s", maxSize: 100 } },
  async (inputs) => ({ indexed: inputs.map((input) => input.url) })
);

const triggered = await createClient().trigger(indexPages, { url: "https://example.com" });
if (!triggered.started) {
  console.log(`waits in a ${triggered.bufferedBy}`);
}
```

The handler of a batch always gets a list. A run of a schedule or of `step.invoke` has one input, so its list has one. An
input that does not fit fails the whole run, and the message names its place, such as `items.1.url`.

### Schedules

`cron` has five fields, or is `"@hourly"`, `"@daily"`, `"@weekly"`, `"@monthly"`, `"@yearly"` or `"@every 10m"`. `input`
has the type that a trigger sends, and may be left out only when the schema takes `undefined`. Without a `timezone` the
schedule follows the time zone of the project.

In Strait the name of a schedule made by code starts with `code:`. `register` creates, updates and deletes only those. One
that you made in the dashboard or by the API is never touched, so do not start its name with `code:`.

The code owns the whole schedule. So, unlike a setting of a job, a field that you delete from the code goes back to its
default: `timezone` to the one of the project, `overlapPolicy` to `"allow"`, and `input` to none. A change of one of
these in the dashboard lasts until the next `register`.

## The settings of a workflow

```ts
import { defineWorkflow } from "@strait/ts";
import { z } from "zod";

export const closeMonth = defineWorkflow(
  {
    slug: "close-month",
    description: "Closes the books",
    input: z.object({ company: z.string() }),
    retry: { maxAttempts: 5, initialDelay: "2s" },
    budget: "30s",
    callTimeout: "1m",
    runTimeout: "7d",
    versionGonePolicy: "hold",
    schedules: { monthly: { cron: "0 6 1 * *", input: { company: "all" } } },
  },
  async (input, step) => step.run("close", () => ({ closed: input.company }))
);
```

`retry` is the policy of a step that has none of its own. The three times are explained in
[the move from 0.7](./migrate-0.8.md#the-three-times-of-a-workflow). `versionGonePolicy` says what happens to a run when no
deploy has its code version any more: `move_on` pins it to the version that answers, `hold` pauses it.

## Register an app

Run it once after each deploy, with an API key of the project and `STRAIT_API_URL` set to your Strait server:

```ts
import { createClient, register } from "@strait/ts";
import { app } from "./app";

const result = await register(createClient(), app, {
  url: "https://shop.example.com/api/strait",
  signingSecret: process.env.STRAIT_SIGNING_SECRET,
});
for (const job of result.jobs) {
  console.log(job.slug, job.status, job.changes);
}
```

It looks up each job by its slug, creates it or sends only what differs, sends the workflows with their code version, and
brings the schedules in line. The same code a second time writes nothing. `registerFromEnv(app, { url })` of
`@strait/ts/node` does the same with `STRAIT_API_KEY`, `STRAIT_API_URL` and `STRAIT_SIGNING_SECRET`.

The key needs these permissions:

| For | Permissions |
| -- | -- |
| Jobs | `jobs:read`, `jobs:write` |
| Workflows | `workflows:read`, and `workflows:write` for those behind `serve()` |
| Every app, with or without schedules | `schedules:read`, to find the ones that left the code |
| An app that has schedules, or had them | `schedules:write`, and `jobs:trigger` or `workflows:trigger` for what they start |
| A new URL or signing secret for workflows that exist | `secrets:write` |
| A new URL for a job that has secrets | `secrets:write` |
| A workflow whose `versionGonePolicy` is `"hold"` | `runs:read`, to see whether a run is held |

The first `register` of a new app does not read the schedules, so a key without `schedules:read` fails only at the second one,
with `forbidden`.

| Option | What it does |
| -- | -- |
| `url` | The public URL of the `serve()` handler. |
| `worker: true` | In place of `url`: the app runs on `createWorker()`. |
| `dryRun: true` | Reads and compares and writes nothing. The result says what would change. |
| `signingSecret` | The secret of `serve()` or the worker, 32 to 4096 characters. Default: `STRAIT_SIGNING_SECRET`. For `serve()` one is needed when a job, or the URL of the workflows, is new in Strait. |
| `codeVersion` | The code version of the workflows, by default the one `serve()` reports ([rule](./compatibility.md#code-versions)). |
| `activate: true` | Makes a code version that was registered before current again, for a rollback. Sends the workflows and the URL of each job also when nothing changed. |
| `environmentId` | The environment of the jobs, for a key that reaches more than one. By default the one of the key. |

The result has a `status` for each job, workflow and schedule, and the `changes` with the value before and after. It never
holds a secret, and a URL is shown without its password and its query values.

**A new secret.** A job that exists keeps its secret. Give it yours with
`client.jobs.update({ path: { job_id }, body: { endpoint_signing_secret } })`, or let Strait make a new one with
`client.jobs.updateEndpoint` and `rotate_signing_secret: true`. The secret of the workflows is sent with a new code version, or with `activate: true`.

**A rollback.** Registering an older code version leaves the newest one current, and the result says `current: false`. Pass
`activate: true` to go back to it.

**A new URL.** Strait shows only the scheme and the host of a job's URL, since the rest may hold a token. So `register` sees
a new host by itself, and a new path when a workflow of the app was registered at the old one. When only the path changed
and the app has no workflows, run it once with `activate: true`, which sends the URL of each job.

**A slug of another environment.** The slug of a job is unique in the project, so two environments cannot each have a job
`charge`. When a job of another environment has the slug, `register` fails with `conflict`, names both environments and
writes nothing. A key that is bound to an environment may not see that job: then Strait refuses the new job, and the
`conflict` comes at that write, after the jobs before it. Give each environment its own slugs, or its own project.

**A job that left the app** is not deleted, and neither are its schedules, since `register` cannot know of it. Delete it in
the dashboard or with `client.jobs.delete`.

### An app on a worker

```ts
import { createClient, register } from "@strait/ts";
import { app } from "./app";

await register(createClient(), app, { worker: true });
```

The jobs are created for a worker, without a URL. The signing secret is optional here, because the worker opens the
connection itself, with its API key. Do the same on both sides:

- **No secret.** Leave `STRAIT_SIGNING_SECRET` unset for `register` and for the worker. The worker then runs its calls
  without a check of the signature, and its log says so once, as `unsigned_calls`.
- **One secret.** Set `STRAIT_SIGNING_SECRET` to the same value, 32 characters or more, for `register` and for the worker,
  before the first `register`. A new job gets the secret then, and the worker checks each call with it.

A worker that has a secret refuses a job that was registered without it, or with another one, with `strait.bad_signature`:
Strait made a secret for that job that nobody else knows. `register` does not change the secret of a job that exists. See
**A new secret** above.

A worker registers its workflows with their settings itself when it connects. So start it once before you register the
schedule of a new workflow. Until then `register` does all the rest and ends with `strait.workflow_not_registered`, which
names the workflow. A dry run shows such a workflow as `not_registered`.

### `register` and `strait sync`

The CLI asks a deploy what it runs with the [describe call](./serve.md#the-describe-call), which has the schemas, the
settings of each job and the schedules. `strait sync` brings all of them in line, by the same rules as `register`: a
setting that the code leaves out is not touched, and only schedules of the code are changed or deleted. Use one of the
two for an app behind `serve()`. An app on a worker has no describe call: use `register`.

## Settings and the code version

An app that sets no code version, on a host that gives no git commit, has a hash of its definitions as its code version. A
setting is in the hash only when the code sets it. So a definition without settings keeps its hash, and a new setting is a
new code version, as any change of a definition is.
