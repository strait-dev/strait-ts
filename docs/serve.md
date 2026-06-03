# Serve handler

`createServeHandler({ signingSecret, jobs })` returns a framework-agnostic
handler that processes Strait HTTPS push deliveries.

```
Strait API ──HTTPS POST──► your handler
                                │
                                │  1. extract HMAC + timestamp headers
                                │  2. verify HMAC-SHA256(`${ts}.${rawBody}`, secret)
                                │  3. enforce 5-minute replay window
                                │  4. match job slug → call run(payload, ctx)
                                ▼
                          { result | error } → 200 / 400 / 401
```

The core handler is wire-shape agnostic: it accepts a `ServeRequest`
(method, url, headers, raw body) and returns a `ServeResponse` (status,
body, headers). Adapters do nothing more than translate the
framework-native request/response into that shape and back.

## HMAC signing

Per delivery the API sends:

| Header | Value |
| -- | -- |
| `Strait-Signature` | `sha256=<hex digest>` |
| `Strait-Timestamp` | `<unix epoch seconds>` |

The handler computes:

```
HMAC-SHA256(signingSecret, `${timestamp}.${rawBody}`)
```

and rejects mismatches (401) and timestamps older than 5 minutes (400).
Use a constant-time comparison; `createServeHandler` already does.

## Run context from push headers

Beyond `runId`/`attempt`, the server stamps additional headers that the
handler surfaces on `ctx` so a `run(payload, ctx)` handler can use them:

| Header(s) | `ctx` field | Notes |
| -- | -- | -- |
| `X-Secret-*` | `ctx.secrets` | One header per job secret, surfaced as a `{ name: value }` map (names are lowercased — HTTP header names are case-insensitive). |
| `X-Previous-Error` | `ctx.previousError` | The prior attempt's error message (retries only). |
| `X-Last-Checkpoint` / `X-Checkpoint-At` | `ctx.lastCheckpoint` / `ctx.lastCheckpointAt` | The last checkpoint state + ISO timestamp, so a retry can resume instead of restarting. Malformed JSON is ignored. |
| `traceparent` / `tracestate` / `sentry-trace` / `baggage` | `ctx.trace` | Inbound distributed-tracing context. |

When `@opentelemetry/api` is installed, the handler also runs inside the
extracted trace context, so spans created in `run` link back to the
server trace automatically.

## Routing

Routing precedence:

1. `X-Job-Slug` → look up the registered job by slug (the long-term contract).
2. `X-Job-ID` → match a job that was `register()`-ed in this process (so its
   server id is known). This unblocks multi-job endpoints before the server
   ships `X-Job-Slug`; `defineJob(...).jobId` exposes the id after registration.
3. Single registered job → dispatch to it.
4. Otherwise → `400`.

For multi-process deployments (jobs registered in a separate process from the
one serving), pass an explicit `jobIds` map so `X-Job-ID` can still route:

```ts
createServeHandler({
  jobs: [jobA, jobB],
  jobIds: { job_aaa: "job-a-slug", job_bbb: "job-b-slug" },
  signingSecret,
});
```

## Notification webhooks

The serve handler above is for the orchestration/push path (2-part HMAC,
routes to jobs). Strait *notification* webhooks (subscription deliveries) use
a distinct 3-part signing scheme — `HMAC-SHA256(secret,
"${timestamp}.${deliveryId}.${body}")` with header
`X-Strait-Signature: t=<ts>,d=<id>,v1=<hex>`. Verify them with
`verifyNotificationWebhook` from `@strait/ts/node`:

```ts
import { verifyNotificationWebhook } from "@strait/ts/node";

const ok = verifyNotificationWebhook({
  payload: rawBody, // raw bytes — do NOT re-serialise
  signatureHeader: req.headers["x-strait-signature"],
  timestamp: req.headers["x-strait-timestamp"],
  deliveryId: req.headers["x-strait-delivery-id"], // optional; falls back to d=
  secret: process.env.WEBHOOK_SECRET,
});
```

## Adapters

```ts
import { createServeHandler } from "@strait/ts/serve";

const handler = createServeHandler({ signingSecret, jobs: [job1, job2] });

// Pick the adapter for your framework:
import { toVercelHandler }     from "@strait/ts/serve/vercel";
import { toCloudflareHandler } from "@strait/ts/serve/cloudflare";
import { toLambdaHandler }     from "@strait/ts/serve/lambda";
import { toNetlifyHandler }    from "@strait/ts/serve/netlify";
import { toExpressHandler }    from "@strait/ts/serve/express";
import { toHonoHandler }       from "@strait/ts/serve/hono";
import { toBunHandler }        from "@strait/ts/serve/bun";
import { toSvelteKitHandler }  from "@strait/ts/serve/sveltekit";
import { toFastifyHandler }    from "@strait/ts/serve/fastify";
```

Each adapter is < 30 lines: it decodes the request body, calls
`handler(serveRequest)`, and re-encodes the response.

### Authoring a new adapter

The shape is always:

```ts
import type { ServeHandler } from "@strait/ts/serve";

export const toMyFrameworkHandler =
  (opts: { handler: ServeHandler }) =>
  async (frameworkRequest: MyReq): Promise<MyRes> => {
    const rawBody = /* read raw bytes; do NOT JSON.parse */;
    const response = await opts.handler({
      method: frameworkRequest.method,
      url: frameworkRequest.url,
      headers: extractHeaders(frameworkRequest),
      body: rawBody,
    });
    return /* convert ServeResponse → MyRes */;
  };
```

The raw body is critical — HMAC verification fails if the body is
re-serialised by the framework (different whitespace, key order,
escape sequences). Adapters that go through `JSON.parse` then
`JSON.stringify` will break signing.

## Replay window

Default: 300 seconds. Configurable via
`createServeHandler({ replayWindowSec })`. Test deliveries from the
dashboard "send test" button are within this window in practice; CI
fixtures usually need a stub clock.

## See also

- `examples/serve-{vercel,cloudflare,lambda,netlify,express,hono,bun,sveltekit,fastify}/` — runnable starters.
- `test/serve-adapters*.test.ts` — wire-shape coverage per adapter.
