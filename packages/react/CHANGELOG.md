# @strait/react

## 0.8.1

### Patch changes

- The package has a README, with a first example. The code did not change.

## 0.8.0

### Minor changes

Needs `@strait/ts` 0.8. `docs/react.md` of `@strait/ts` is the guide, and its `docs/migrate-0.8.md` has every old and new name.

- **`createHooks<typeof app>()`** gives `useTrigger(slug)`, `useRunStatus(slug, runId)`, `useLLMStream(slug, runId)` and `useTriggerJob()`. A
  wrong slug, a wrong input and a misspelled field of an output do not compile. Only the type of the app comes into the page.
- The hooks call a route of your server, made with `createBrowserRoute` of `@strait/ts/browser-route`. The API key stays there.
- **Breaking:** `useRealtimeTrigger(jobId)` is `useTrigger(slug)`. `useRunStatus` and `useTriggerJob` come from `createHooks`. `mutate` takes
  `{ job, input }`. The error of a run is `run.error`, and its output `run.output`.
- **Breaking:** `isStreaming`, `isConnected` and `connectionState` are one value, `connection`. `useStraitConnection` keeps `isConnected`, and its
  `intervalMs` is `pollInterval`.
- **Breaking:** `initialRetryDelay` and `maxRetryDelay` of `useSSE` take a duration, and `streams` of `StraitProvider` is `{ url, headers }`.
- Every hook gives its error as `StraitError | null` with `code`, `status` and `message`. It was `unknown`, and `undefined` when there was
  none. A stream address that answers no 2xx gives `strait.http_status`.
- The types of `useTriggerJob` and `useCancelRun` are right. They were `any` in a project with `skipLibCheck`.
- The stream hooks read every form of a server-sent event: data over several lines, CRLF lines, and `data:` without a space.
- A stream that the server ended is opened again, and shows `closed` when the run has ended. 401, 403 and 404 are not tried again. The
  hooks show the end of a run that had already ended.
- An `onMessage` that throws gets each message once. The error is printed and the stream goes on.

## 0.7.0

### Minor changes

- `@strait/react` moves to the v2 client of `@strait/ts` 0.7.
  - Data hooks call the v2 domains: `useJobs` and `useRuns` give one page as the v2 envelope
    (`{ data, has_more, next_cursor }`), `useRun`, `useTriggerJob` (`POST /v2/jobs/{job_id}/trigger`, with an
    optional `Idempotency-Key`) and `useCancelRun` (`POST /v2/runs/{run_id}/cancel`).
  - `useRunStatus`, `useWorkflowProgress` and `useRealtimeTrigger` follow a run through `client.subscribe`, so they need
    no URL or key of their own. `useRunStatus` gives `{ run, status, result, runError }`; `useWorkflowProgress` reads
    `GET /v2/runs/{run_id}/steps`.
  - `useLLMStream` reads `GET /v2/runs/{run_id}/chunk-stream` (optional `streamId`) and new `useRunLogs` reads
    `GET /v2/runs/{run_id}/log-stream`, at the `streams` setting of `StraitProvider`.
  - `useStraitConnection` checks `GET /health`.
  - Breaking: the v1 client (`operationsPromise`, `getAuthHeaders`) is gone; `tokenCount`, `logs`, `progress` and
    `cost` are gone from the results, as v2 does not send them on those streams. The peer dependency is
    `@strait/ts` 0.7 or later.

  `create-strait` templates now use `@strait/ts` 0.7: jobs with `defineJob(spec, run)` and zod in `src/jobs.ts`, a
  `register` script for the serve templates, a worker on worker protocol 1.0, and an `AGENTS.md` in each.
