---
"@strait/ts": minor
"@strait/react": minor
---

React hooks with the types of your app, and the route of your server that they call. `docs/react.md` is the guide.

- `createHooks<typeof app>()` of `@strait/react` gives `useTrigger(slug)`, `useRunStatus(slug, runId)`, `useLLMStream(slug, runId)` and `useTriggerJob()`. A wrong slug, a wrong input and a misspelled field of an output do not compile. Only the type of the app comes into the page.
- `createBrowserRoute({ allow, authorize })` of the new entry `@strait/ts/browser-route` is the route they call. It holds the API key, takes only the jobs and workflows you list, and asks your function on every trigger and every read. It refuses requests of other sites and checks inputs and outputs with your schemas.

**Breaking** in `@strait/react`. `docs/migrate-0.8.md` has every name.

- `useRealtimeTrigger(jobId)` is `useTrigger(slug)`, and `useRunStatus` and `useTriggerJob` come from `createHooks`. `mutate` takes `{ job, input }`.
- The error of a run is `run.error`, and its output `run.output`.
- `isStreaming`, `isConnected` and `connectionState` are one value, `connection`. `useStraitConnection` keeps `isConnected`.
- `initialRetryDelay` and `maxRetryDelay` of `useSSE` take a duration, and `streams` of `StraitProvider` is `{ url, headers }`.
