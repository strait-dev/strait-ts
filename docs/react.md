# Runs in a React page

`@strait/react` starts your jobs and workflows from a page and follows their runs live. There are two parts:

- a **browser route** on your server, `createBrowserRoute()` of `@strait/ts/browser-route`. It holds the API key and
  decides who may do what;
- the **hooks** in the page, made by `createHooks<App>()`. They have the type of your app, so a wrong slug, a wrong
  input and a misspelled field of an output do not compile.

```
page ──cookie or token──► browser route ──API key──► Strait
useTrigger("send-welcome-email")    allow, authorize, input schema
```

## The route of your server

```ts
// app/api/strait/browser/route.ts (Next.js App Router)
import { createBrowserRoute } from "@strait/ts/browser-route";
import { sendWelcomeEmail, summarize } from "./jobs";

/** Reads the session of your app: with Better Auth, Clerk, Auth.js or your own cookie. */
declare const userOf: (request: Request) => Promise<{ readonly id: string } | null>;
declare const mayRead: (userId: string, runId: string) => Promise<boolean>;

const route = createBrowserRoute({
  allow: [sendWelcomeEmail, summarize],
  authorize: async (call) => {
    const user = await userOf(call.request);
    if (user === null) {
      return false;
    }
    if (call.slug === "send-welcome-email") {
      // The input says whose it is.
      return call.input.userId === user.id;
    }
    // The input of a summary names nobody: everybody may start one, and who started it may read it.
    return call.action === "trigger" || (await mayRead(user.id, call.runId));
  },
});

export { route as GET, route as POST };
```

It is one Web `(request: Request) => Promise<Response>`, for `GET` and `POST` on one path:

```ts fragment
Bun.serve({ routes: { "/api/strait/browser": route } });
app.on(["GET", "POST"], "/api/strait/browser", (c) => route(c.req.raw)); // Hono
export default { fetch: route }; // Cloudflare Workers, with nodejs_compat for STRAIT_API_KEY
```

This route is not the one of `serve()`: Strait calls that one, with a signature, and your users call this one.

| Option | Default | What it does |
| -- | -- | -- |
| `allow` | required | The jobs and workflows a browser may use. Each needs an input schema. |
| `authorize` | required | Decides on each trigger and each read. Only `true` allows. |
| `origins` | none | Other origins that may call the route, such as `https://www.example.com`. |
| `maxBodyBytes` | `262144` | The longest body of a trigger. A longer one is answered 413. |
| `logger` | the console, from `"info"` | Where the reasons go that the browser is not told. |
| `apiKey`, `apiUrl`, `allowHttp`, `fetch` | `STRAIT_API_KEY`, `STRAIT_API_URL`, `STRAIT_ALLOW_HTTP` | As for `createClient`. |

Always set `STRAIT_API_URL` or `apiUrl` to your Strait server: the default, `https://api.strait.dev`, is no hosted
service.

### What `authorize` gets

| Field | Value |
| -- | -- |
| `action` | `"trigger"`, or `"read"` for the status, the output and the text of a run |
| `slug` | The job or the workflow, one of `allow`. Check it, and `input` has its type. |
| `input` | What the run is started with, or was started with. It fits the input schema, in the form it was sent. |
| `runId` | The run to read. There is none before a trigger. |
| `request` | The request, for its cookies and headers. |

The input comes from the browser, so it is what the user **wants**, not who the user **is**. Compare it with the session.
`authorize: () => true` opens the jobs of `allow`, and each of their runs whose id is known, to everybody.

There are two ways to say whose a run is:

- **By the input.** Put the id of the user in the input, and compare it. The route reads the input of the run from Strait
  for every read, so this works for triggers and reads.
- **By the id of the run.** When the input names nobody, keep the run ids of a user in your own table. A trigger from the
  browser gives its id to the page and not to `authorize`, so start such a run in a route of your own with
  `strait.trigger`, save `run.id` with the user, and give the page the id for `useRunStatus`.

### What it refuses

- A job that is not in `allow`: a trigger is 403, as one that `authorize` refuses.
- A run of a job that is not in `allow`, a run that `authorize` refuses and a run that does not exist: the same 404.
- An input that does not fit the schema: 422, before `authorize` is asked. The log says why; the browser gets no
  values and no field names.
- A run whose input does not fit the schema of today: 404, because `authorize` could not trust its input.

An error of a run goes to the browser only when the definition [declares](./authoring.md) it: its type, its message
and its data, so put nothing there that the user may not read. Every other failure is `strait.run_failed` with no
reason. An output is checked with the output schema before it is sent, and is sent whole: declare in `output` only what
the user may see. An output with no schema goes as it is.

`authorize` decides again when a stream opens. A stream lasts at most 15 minutes, then the hook opens it again. So a user
whose access you take away may see a run they already follow for up to 15 minutes.

The route has no rate limit. A user who may trigger may do it often: put the limit of your framework or host in front
of it, or a limit on the job.

### Requests of other sites

A browser adds the cookies of your user to a request that another site makes. The route refuses such a request before
it does anything else: it takes one only from its own origin, by the `Sec-Fetch-Site` header that every current browser
sends and no page can change, or by `Origin` in an older one. A trigger must also be `application/json`, which a form
cannot send. You need no CSRF token for this route.

When the page is on another origin than the route, list it in `origins`, and let the framework answer the CORS
preflight: the route sends no CORS headers. Prefer a token in a header there:

```tsx
import { createHooks } from "@strait/react";
import type { App } from "./app";

declare const getToken: () => Promise<string>;

export const hooks = createHooks<App>({
  url: "https://api.example.com/strait/browser",
  headers: async () => ({ authorization: `Bearer ${await getToken()}` }),
});
```

A request with neither header comes from a server or a script, which has no cookie of your user. It is not refused for
that, and `authorize` decides.

## The hooks

```tsx
// hooks.ts
import { createHooks } from "@strait/react";
import type { App } from "./app";

export const { useTrigger, useRunStatus, useLLMStream, useTriggerJob } = createHooks<App>();
```

`App` is `typeof app` of [`defineApp`](./authoring.md#one-value-for-the-whole-service). Import it with `import type`: then
no code of a job and no schema comes into the page. The hooks call `/api/strait/browser` unless `url` says another
address.

```tsx
import { createHooks } from "@strait/react";
import type { App } from "./app";

const { useTrigger } = createHooks<App>();

export const Summarize = ({ text }: { readonly text: string }) => {
  const { trigger, run, isLoading, error } = useTrigger("summarize");
  if (error !== null) {
    return <p>{error.message}</p>;
  }
  if (run?.error) {
    return <p>The summary failed. Try again.</p>;
  }
  return (
    <button disabled={isLoading} onClick={() => trigger({ text })} type="button">
      {run?.output?.summary ?? run?.status ?? "Summarize"}
    </button>
  );
};
```

| Hook | Gives |
| -- | -- |
| `useTrigger(slug)` | `trigger(input)`, `runId`, `run`, `isLoading`, `connection`, `error` |
| `useRunStatus(slug, runId)` | `run`, `isLoading`, `connection`, `error`. `null` for the id follows nothing. |
| `useLLMStream(slug, runId, { streamId? })` | `text`, `chunks`, `isDone`, `connection`, `error`: what the run sends with `ctx.chunk` |
| `useTriggerJob()` | A mutation of TanStack Query: `mutate({ job, input })`, and `data.id`. It needs a `QueryClientProvider`. |

- `run` is `{ id, status, attempt, output, error }`. `output` is the JSON of the output: a `Date` is a string.
- `error` says that a request failed, such as `forbidden` or `not_found`. `run.error` says that the run failed: its
  `type` is one of the declared errors, `strait.run_failed` or `strait.invalid_output`.
- `connection` is `"idle"`, `"connecting"`, `"connected"`, `"reconnecting"`, `"error"` or `"closed"`. After a drop the
  hook opens the stream again and shows the run as it is then. It is `"closed"` when the run has ended.
- A trigger is sent once. When its answer is lost, `error` says so and the run may have started: a browser sets no
  idempotency key. Start what must not happen twice on your server, with `idempotencyKey`.
- The text of `useLLMStream` is not stored: the hook shows what was sent while it was open. Return the whole text as the
  output too.

## A dashboard of a whole project

`StraitProvider`, with a client of `@strait/ts`, has hooks for a page that shows every run of a project: `useJobs`,
`useRuns`, `useRun`, `useCancelRun`, `useWorkflowProgress`, `useRunLogs`, `useStraitConnection` and
`useLLMStream(runId)`. They call the REST API through a proxy of your own that adds the key. That proxy can do
all that its key can, so let only your team in, and never use it for the pages of your users.
