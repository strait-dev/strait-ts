# @strait/react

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
