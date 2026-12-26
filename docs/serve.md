# Serve

`serve({ jobs })` from `@strait/ts/serve` turns your jobs into one Web
handler, `(request: Request) => Promise<Response>`. Strait calls it with a
signed POST for each run attempt; the handler checks the signature, routes
to the job, runs it, and answers with the job's output.

```
Strait ──signed POST──► serve({ jobs })
                          1. verify X-Strait-Signature (300 s either way)
                          2. route: ?strait_job=<slug>, then X-Job-Id
                          3. decode and validate the input
                          4. run(input, ctx) until Strait-Deadline
                          ▼
                   200 output | declared error | 401 / 400 / 404 / 413
```

The handler uses WebCrypto and the Fetch API only, so the same code runs on
Node 22 or newer, Bun, Deno, Cloudflare Workers, Vercel Edge and Netlify.

## Mounting

Hosts that speak Web `Request` and `Response` mount `serve()` directly:

```ts
import { serve } from "@strait/ts/serve";
import { sendEmail } from "./jobs";

const strait = serve({ jobs: [sendEmail] });

// Next.js App Router (Node or Edge runtime), Netlify Functions 2.0:
export const POST = strait;

// Bun:
Bun.serve({ routes: { "/api/strait": { POST: strait } } });

// Deno: Deno.serve(strait);

// Hono, on any runtime: app.post("/api/strait", (c) => strait(c.req.raw));
```

Hosts with their own request shape get a small adapter:

| Host | Import | Usage |
| -- | -- | -- |
| Cloudflare Workers | `@strait/ts/serve/cloudflare` | `export default toCloudflareHandler((env) => ({ jobs, signingSecret: env.STRAIT_SIGNING_SECRET }))` |
| AWS Lambda | `@strait/ts/serve/lambda` | `export const handler = toLambdaHandler({ jobs })`: API Gateway REST and HTTP APIs, function URLs, base64 bodies |
| Express | `@strait/ts/serve/express` | `app.post("/api/strait", toExpressHandler({ jobs }))`, mounted before `express.json()` |
| Next.js Pages Router | `@strait/ts/serve/next-pages` | `export default toNextPagesHandler({ jobs })` with `export const config = { api: { bodyParser: false } }` |
| Fastify | `@strait/ts/serve/fastify` | `app.register(toFastifyPlugin({ jobs }), { prefix: "/api/strait" })`. The plugin reads calls up to 4 MiB; a larger `bodyLimit` of the app stays |
| SvelteKit | `@strait/ts/serve/sveltekit` | `export const POST = toSvelteKitHandler({ jobs })` |

The signature covers the exact bytes Strait sent. When a Node framework
parsed the body before the adapter saw it, the adapter does not serialize
it again (that would not match the signature): it answers 500
`strait.raw_body_missing` and logs the fix for that host.

## Signing

Every call carries:

| Header | Value |
| -- | -- |
| `X-Strait-Timestamp` | Unix seconds when Strait signed the call |
| `X-Run-Id` | The run id, which the signature covers |
| `X-Strait-Signature` | `v1=<64 lowercase hex>`: HMAC-SHA256 of `timestamp.run_id.body` |
| `X-Strait-Signature-Previous` | A second signature while Strait rotates its secret |

The handler accepts a call when any secret matches any signature and the
timestamp is within 300 seconds of now, either way. The compare is
WebCrypto's constant-time `verify`. There is no nonce store: a call sent
twice inside the window verifies twice, and both runs get the same
`ctx.idempotencyKey`, which is what a job uses to make its side effects
safe to repeat.

The secret is `options.signingSecret`, or `STRAIT_SIGNING_SECRET` from the
environment. Pass a list to rotate on your side:

```ts fragment
serve({ jobs, signingSecret: [process.env.STRAIT_SIGNING_SECRET_NEW!, process.env.STRAIT_SIGNING_SECRET_OLD!] });
```

With no secret, `serve()` throws `ServeConfigError` (`strait.missing_secret`)
at startup, except with `NODE_ENV=development`, where it logs a warning and
skips the check. An explicit empty secret or empty list always throws.

A refused call answers 401 with `{ error: { code, message } }`, where the
code is one of `strait.missing_signature`, `strait.malformed_signature`,
`strait.stale_signature`, `strait.bad_signature` or `strait.missing_run_id`.
No job code runs.

To check a signature outside `serve()`, use `verifyRequest`:

```ts
import { verifyRequest } from "@strait/ts/serve";

const verified = await verifyRequest(request, process.env.STRAIT_SIGNING_SECRET!);
// { runId, timestamp }, or throws SignatureRefusal
```

## Routing

1. `?strait_job=<slug>` in the endpoint URL. Register one endpoint URL per
   job, each with its slug, and serve them all from one route. `register`
   from `@strait/ts` writes these URLs (`jobEndpointUrl(url, slug)`).
2. `X-Job-Id`, matched against `job.id`.
3. A single job, when the handler serves one.

Otherwise the handler answers 404 `strait.unknown_job` and lists the slugs
it serves. Two jobs with one slug throw `ServeConfigError`
(`strait.duplicate_job`) at startup.

## The job context

The handler of `defineJob` gets the whole [run context](./authoring.md#the-run-context). These fields of it say something
about the call, and a plain `{ slug, run }` job gets only them:

| `ctx` field | From |
| -- | -- |
| `runId`, `attempt` | `X-Run-Id`, `X-Attempt` |
| `idempotencyKey` | `Strait-Idempotency-Key`, the same on every attempt of a run |
| `deadline`, `signal` | `Strait-Deadline`; `signal` aborts when the deadline passes |
| `secrets` | `X-Secret-<name>` headers, as a `{ name: value }` map |
| `previousError`, `lastCheckpoint`, `lastCheckpointAt` | `X-Previous-Error`, `X-Last-Checkpoint`, `X-Checkpoint-At` on retries |
| `trace` | `traceparent`, `tracestate`, `sentry-trace`, `baggage` |

The run context of a job (`ctx.data`, checkpoints, memory, logs) calls the
Strait API at `serve({ apiUrl })`, then `STRAIT_API_URL`, then
`STRAIT_BASE_URL`, then `https://api.strait.dev`, with the run token of the
call. A signed call always carries
`X-Run-Token`; when a proxy, load balancer or host in front of `serve()` drops
it, the first call of the run context fails with the declared error
`strait.missing_run_token`, which is not retried (422), so the data does not
vanish without a word. Forward every `X-*` and `Strait-*` header unchanged.
An unsigned local call (development with no secret) and no token runs on an
in-memory run API.

When the deadline has already passed, no job code runs. When it passes
while the job runs, `signal` aborts and the handler answers
`strait.deadline_exceeded`, which Strait retries.

## Answers

| The job | The answer |
| -- | -- |
| returns a JSON value up to 1 MiB | 200 `application/json` with the value |
| returns `undefined` | 200 with an empty body |
| returns more than 1 MiB | the value is uploaded to Strait and the answer is a value ref (`application/vnd.strait.value-ref+json`); above 10 MiB it is refused |
| returns something that is not JSON: a BigInt, NaN, Infinity, a cycle, a Map, a Set, a Promise or bytes | declared error `strait.not_json` with the place of the value (`output.items[0].total`), not retried |
| throws a declared error | `application/vnd.strait.error+json` with `{ type, message, retry, retry_after_ms, data }`: 422 when `retry: false`, 503 otherwise |
| throws anything else | 500 `strait.job_failed`, which Strait retries; a value that is no `Error` is written out in the message |
| gets input its schema rejects | declared error `strait.invalid_input`, not retried, with the failing paths (not the values) |

A payload over the inline limit arrives as a value ref; the handler reads
it from Strait with the run token and checks its size and SHA-256 before
the job sees it.

## The log

`serve()` logs one entry for each failed attempt of a job, a workflow call or a
step: run id, slug, attempt, step, code, the message and the stack. It goes to
the console, as text on a terminal and as one JSON object per line elsewhere.
`serve({ logger })` takes a level, a function that gets each entry, or `false`
for silence. Signing secrets, the run token, the `X-Secret-*` values and the
values of the input and the headers are cut out of every line; the rules are
those of [the log of a worker](./worker.md#the-log). A call that is refused
(401, 404) is not logged.

## Workflow calls

A call with content type `application/vnd.strait.workflow-call+json` is a
call of a [workflow](./workflows.md) run, not a job call. Pass the workflows of
`defineWorkflow`, of either API flavor, in `workflows`. A call of a workflow that is not
there is refused with `unknown_workflow`.

```ts
import { serve } from "@strait/ts/serve";
import { sendEmail } from "./jobs";
import { checkout } from "./workflows";

export const POST = serve({
  jobs: [sendEmail],
  workflows: [checkout],
  codeVersion: process.env.GIT_SHA,
});
```

Before any customer code runs, `serve()` checks the call in the order of the
protocol, and refuses it with `Strait-Refusal` and a JSON body
`{ protocol, refusal, message }`:

| Check | Refusal |
| -- | -- |
| the signature and its time window | 401 `invalid_signature`, `stale_signature` |
| the body is UTF-8 and a call; `X-Run-Id`, `Strait-Deadline` and `Strait-Idempotency-Key` are copies of its fields | 400 `invalid_call`, 401 `invalid_signature` |
| the protocol version is 1.0 | 400 `protocol_unsupported`, with `minimum_version` and `maximum_version` |
| the same claim of the run came within 10 minutes | 409 `duplicate_call` |
| the workflow is one of `workflows` | 404 `unknown_workflow` |
| the code version is the one of this deploy (below) | 410 `version_gone`, with the `code_version` that is there |

A call that passes runs against the Strait API (`apiUrl`, then
`STRAIT_API_URL`, then `STRAIT_BASE_URL`) with the run token of
`X-Run-Token`, and the answer is 200 with content type
`application/vnd.strait.workflow-outcome+json`. A refusal never echoes a
value of the call.

The code version of the deploy is the `codeVersion` option, else
`STRAIT_CODE_VERSION`, else the host's git commit (`VERCEL_GIT_COMMIT_SHA`,
`CF_PAGES_COMMIT_SHA`, `RENDER_GIT_COMMIT`, `RAILWAY_GIT_COMMIT_SHA`,
`COMMIT_REF`, `GITHUB_SHA`), else `sha256:` and the hex of the canonical JSON
of the job and workflow definitions, the same rule as the worker's (see
[`compatibility.md`](./compatibility.md#code-versions)). A workflow call for
another code version is refused as
`version_gone` (410) with `code_version` set to the one this deploy runs, and
Strait moves the run on or holds it as the workflow's `version_gone_policy`
says. Without `workflows`, a workflow call is refused with `unknown_workflow`,
or with `version_gone` when it asks for another code version. `serve()` throws
`ServeConfigError` at startup for a code version the protocol refuses
(`strait.invalid_code_version`) and for two workflows with one name
(`strait.duplicate_workflow`).

## The describe call

Strait asks a deploy what it runs with a signed describe call:
`POST <endpoint url>` with `X-Strait-Call: describe`, an `X-Run-Id` of the
form `dsc_<ulid>`, the body `{"type":"describe"}` and the usual
`X-Strait-Signature` over `ts.run_id.body`. `serve()` checks the signature
like any call and answers `200`:

```json
{
  "protocol": "1.0",
  "sdk": "@strait/ts@0.8.1",
  "code_version": "sha256:...",
  "url": "https://shop-git-ab12.vercel.app/api/strait",
  "workflows": [{ "slug": "checkout", "version_gone_policy": "hold" }],
  "jobs": [{ "slug": "send-email", "input_schema": {}, "result_schema": null }]
}
```

`workflows` has the shape of `POST /v2/workflows/register`: the slug of each
workflow, the JSON Schema of its `input` as `input_schema`, and the settings that
its code sets. A workflow with an `output` schema also has its JSON Schema as
`result_schema`, and one with schedules has `schedules`; registration has no field
for these two. A job has the settings that its code sets under the names of
`POST /v2/jobs`, such as `timeout_secs`, and its `schedules`. `strait sync` and
`strait deploy` apply all of it, as [`register`](./register.md#register-and-strait-sync)
does. `url` is the URL of this build: the `url` option,
else the host's (`VERCEL_URL`, `CF_PAGES_URL`, `DEPLOY_URL`,
`RENDER_EXTERNAL_URL`) with the path the call came in on, else `null`.

| Describe call | Answer |
| --- | --- |
| unsigned, or a bad signature | 401, nothing about the deploy |
| an `X-Run-Id` that does not start with `dsc_` | 400 `strait.invalid_call` (a job call sent again with the header) |
| a body that is not `{"type":"describe"}` | 400 `strait.invalid_call` |

`serve({ env })` gives the variables `serve()` reads (`STRAIT_SIGNING_SECRET`,
`STRAIT_ALLOW_HTTP`, `NODE_ENV`, `STRAIT_CODE_VERSION`, the host's commit and URL) instead of the
environment of the process; `toCloudflareHandler` passes the Worker's `env`.

## Notification webhooks

Strait signs a notification webhook like a job call, without the run id:
`X-Strait-Signature` is `v1=` and the hex of HMAC-SHA256 over the timestamp and
the body, joined by a dot. Verify it with `verifyRequest` and the webhook's
signing secret:

```ts
import { SignatureRefusal, verifyRequest } from "@strait/ts/serve";

export async function POST(request: Request) {
  try {
    await verifyRequest(request.clone(), process.env.WEBHOOK_SECRET ?? "");
  } catch (error) {
    if (error instanceof SignatureRefusal) return new Response(error.code, { status: 401 });
    throw error;
  }
  return Response.json(await request.json());
}
```

## See also

- `examples/serve-{vercel,cloudflare,lambda,netlify,express,hono,bun,sveltekit,fastify}/`: runnable starters.
- `test/serve/`: one suite per host, plus `edges.test.ts` for host quirks.
- `test/verify.test.ts`: the shared signing vectors in `contracts/testdata/signing-vectors.json`.
- `test/runtimes/`: the same core suite on Node, Bun, Deno, workerd and edge-runtime, the scan for `node:` imports, and the size budget of `serve()`. Deno, Miniflare 4 and edge-runtime are not dependencies: install them to run those three (`bun add --no-save miniflare@4 edge-runtime`), and set `STRAIT_RUNTIMES_REQUIRED=1` to fail instead of skip when one is missing.
- `bun run test:matrix`: the packed SDK in real host processes over sockets: Express, Fastify and Hono on Node 22, 24 and 26, `Bun.serve`, `Deno.serve`, and Hono and the Cloudflare adapter on workerd. It finds Node in `STRAIT_NODE_22` (24, 26) or the folders of nvm and fnm, and Deno in `STRAIT_DENO` or on `PATH`.
