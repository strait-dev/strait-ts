---
"@strait/ts": minor
"@strait/react": minor
---

One name and one form for every option.

**Breaking.** The old names do not compile, and at run time an error says the new one. The table with every name is in `docs/migrate-0.8.md`.

- Every length of time takes milliseconds or a duration such as `"30s"`, `"5m"` or `"7d"`, and its name has no `Ms`: `timeout`, `pollInterval`, `maxDelay`, `heartbeatInterval`, `drainTimeout`, `initialDelay`.
- `createClient`: `baseUrl` is `apiUrl`, and `retry.attempts` is `retry.maxRetries`.
- `serve({ secret })` is `serve({ signingSecret })`, as on the worker.
- A workflow of `register`: `budgetMs`, `timeoutMs` and `runTimeoutMs` are `budget`, `callTimeout` and `runTimeout`. A value the server refuses is refused before the call.
- `defineTool`: `describe` is `description`. `defineTool` and its types are only in `@strait/ts`.
- The messages of `client.subscribe` have `runId` and `eventId`.
- `createClientFromEnv` is gone: `createClient()` reads the environment.
- `verifyRequest`, its types and `SIGNATURE_TOLERANCE_SECONDS` are only in `@strait/ts/serve`. `errorLink`, `RunMeta` and the `ClientOptions` of the root are gone.
- `@strait/react`: `useStraitConnection({ intervalMs })` is `useStraitConnection({ pollInterval })`.

What is sent to Strait, the step keys and the code version do not change.
