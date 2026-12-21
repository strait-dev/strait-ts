This project uses Strait, through `@strait/ts` (already installed). Read its docs in node_modules/@strait/ts before you start.

`src/workflows.ts` has a workflow `renew-subscription` (exported as `renewSubscription`). It has no tests. Write tests in `test/renew.test.ts` with the SDK's test engine, without waiting real time and without a Strait server, that prove:

1. When the card works (`cardOk: true`), the workflow returns `{ status: "renewed" }`.
2. When the card is refused on all three tries (`cardOk: false`), the workflow returns `{ status: "cancelled" }`, after waiting a day between tries.
3. When the event `subscription.cancelled` for that subscription arrives while it waits between tries, the workflow returns `{ status: "cancelled_by_user" }`.

Do not change `src/workflows.ts`. Make sure `bun test` and `bunx tsc --noEmit -p .` pass.
