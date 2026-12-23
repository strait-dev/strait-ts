# Type gates

`bun run check:types` proves that the types of the SDK hold from end to end. It packs `@strait/ts` and
`@strait/react`, puts them in a new directory as an app would have them, and compiles the files here and
`examples/shop` against them. It takes about 10 seconds.

| Gate | What it checks | Where |
| -- | -- | -- |
| T1 | What a user declares keeps its exact type, and is never `any` | `//=>` comments in `examples/shop` |
| T2 | Wrong code does not compile, and correct code next to it does | `misuse/` |
| T3 | No public type shows `any`; `unknown` only with a reason | `public-unknown.json` |
| T4 | What a caller sends, the code gets and a reader gets, with four schema libraries | `schemas/`, `test/schema-sides.test.ts` |
| T5 | A wrong value from the network gives a typed error | `test/wire-values.test.ts` |
| T6 | No cast, `any` or `@ts-` comment in the guides, templates, examples and agent tasks | `scripts/types/files.ts` |
| T7 | Every entry compiles in strict projects with `skipLibCheck: false` and `declaration: true`, on the oldest and the newest TypeScript | `entries/`, `examples/shop` |
| T8 | 300 jobs in one app typecheck in 1 second, and 12 common mistakes give a short error | `scripts/types/speed.ts`, `messages/` |

T4 and T5 at run time are part of `bun test`.

## Write a case

An exact type is a comment under the value. The gate turns it into a check on the same line:

```ts fragment
const receipt = await step.invoke("send", sendReceipt, input);
//=> [step.invoke.job] receipt: { receiptId: string }
//=> [job.sent] type InputOf<typeof sendReceipt> is { orderId: string }
```

A misuse names the error code, marks where the error starts with `/*!*/`, and has a twin that must compile:

```ts fragment
//! [promise.step.sleep.wrong-duration] TS2345
await step.sleep("a", /*!*/"3 days");
//= twin
await step.sleep("a", "3d");
```

## Known failures

`known-failures.json` lists what does not hold today, how it fails, why, and the phase of 0.8.0 that removes it. The
list may only get shorter: a new failure fails the gate, and so does an entry that holds now or fails in another way.
0.8.0 ships with an empty list. In `bun test` the same is `test.failing`.

`bun run check:types --write` saves the error texts of `messages/mistakes.ts` in `messages/saved.md`. Read the diff.

## The oldest TypeScript

5.7. The declarations of the SDK itself compile from 5.0, but those of `effect` 4 need the generic `Uint8Array` of
5.7, and those of Zod 4 need the `NoInfer` of 5.4. With `skipLibCheck: true` an app compiles from 5.0.
`@strait/ts/ai` needs `skipLibCheck: true` on every version: the declarations of the AI SDK do not compile with
`exactOptionalPropertyTypes`.

A machine slower than the reference (Apple M1 Pro) sets `STRAIT_TYPES_LIMIT_MS`.
