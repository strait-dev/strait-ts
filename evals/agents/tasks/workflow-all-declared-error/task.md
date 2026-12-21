This project uses Strait, through the `@strait/ts` package (already installed). Read its docs in node_modules/@strait/ts before you start.

Build a checkout with Strait workflows:

- A declared error `card_declined` with data `{ last4: string }`, exported as `CardDeclined` from `src/errors.ts`. Strait must not retry it.
- A workflow `charge-card` with input `{ orderId: string, last4: string }`. When `last4` is `"0000"` it fails with `CardDeclined`; otherwise it returns `{ chargeId: "ch_" + orderId }`.
- A workflow `reserve-stock` with input `{ orderId: string }` that returns `{ reserved: true }`.
- A workflow `checkout` with input `{ orderId: string, last4: string }` that runs `charge-card` and `reserve-stock` as child workflows at the same time. If the charge fails with `CardDeclined`, `checkout` catches it and returns `{ status: "declined", last4 }`. Otherwise it returns `{ status: "paid", chargeId }`.
- Export the three workflows as `chargeCard`, `reserveStock` and `checkout` from `src/workflows.ts`.
- Add tests with the SDK's test engine for both outcomes, and make sure `bun test` and `bunx tsc --noEmit -p .` pass.
