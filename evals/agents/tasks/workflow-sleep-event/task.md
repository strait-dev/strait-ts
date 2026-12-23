This project uses Strait, through the `@strait/ts` package (already installed). Read its docs in node_modules/@strait/ts before you start.

Write a durable workflow with the slug `onboard-user`. Its input is `{ userId: string }`, checked with Effect Schema. It must:

1. Run a step `create-account` that returns `{ accountId: "acc_" + userId }`.
2. Sleep for 1 day.
3. Wait up to 3 days for the event `user.{userId}.verified` of that user, whose payload is `{ at: string }`. If the event arrives, return `{ status: "verified", accountId }`. If the wait times out, run a step `send-reminder` and return `{ status: "reminded", accountId }`.

- Export the workflow as `onboardUser` and the event as `verified` (made with `defineEvent`) from `src/workflows.ts`.
- Add tests in `test/workflows.test.ts` with the SDK's test engine, covering both the verified and the timeout path, without waiting real time.
- Make sure `bun test` and `bunx tsc --noEmit -p .` pass.
