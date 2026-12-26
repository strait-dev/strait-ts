# Generated contracts

The REST client of `@strait/ts` is generated from the pinned server contract,
`contracts/openapi.json`. Generation is deterministic: the same spec gives
byte-identical files.

## Pipeline

```
contracts/openapi.json
        |
        v
scripts/generate-contracts.ts
        |
        +-> src/client/_generated/types.ts
        +-> src/client/_generated/schemas.ts
        +-> src/client/_generated/operations.ts
        +-> src/client/_generated/domains.ts
        +-> src/client/_generated/effect-domains.ts
```

| Generated file | Holds |
| -- | -- |
| `types.ts` | A plain TypeScript type for every component schema, and `Operations`, the input and output of every operation. It imports nothing from Effect, so the Promise API can name these types. They are exported as the `Api` namespace. |
| `schemas.ts` | An Effect Schema for every component, typed by `types.ts`. |
| `operations.ts` | The operation table: method, path, domain, method name, and the schemas of each part. |
| `domains.ts` | `PromiseDomains`, one method per operation, with its summary as TSDoc. |
| `effect-domains.ts` | `EffectDomains`, the same for the Effect API. A file of its own, so the Promise entry names no Effect type. |

Names come from the spec. A domain is the first tag in camel case
(`Job Groups` is `jobGroups`). A method is the `operationId` with the
domain's noun taken out (`list-run-events` in Runs is `runs.listEvents`).
Path, query and body fields that hold a public id get the branded id type of
`src/client/ids.ts`. Tags that are not part of the SDK are listed, with the
reason, in `PRUNED_TAGS` in the script.

## Regeneration workflow

```bash
bun run generate:contracts           # write src/client/_generated
bun run generate:contracts --check   # fail when the committed files differ
bun run typecheck
bun test
```

Fix the generator, never a generated file. CI runs the `--check` form, and
`test/generated.test.ts` does the same check, so the files never drift from
the contract.

## When the spec changes

The pin moves only with a release, because `compatibility.json` records the strait commit that a release was tested
against, and `bun run check:compat` fails when the newest row names another commit than the pin (see
[`release.md`](./release.md)).

1. Move the pin with `bun run sync:contracts --update <sha>` (see below).
2. Run `bun run generate:contracts` and read the diff of `_generated/`.
3. A renamed method or moved domain is a breaking change: add a changeset.
4. Add a test in `test/` for an operation that changes the behavior of the
   client (a new error code, a new retry rule).

## Pinned server contracts

`contracts/` holds the server files the SDK is written against, copied byte
for byte from one strait commit:

| File | From strait |
| -- | -- |
| `openapi.json` | `apps/docs/api-reference/openapi.json` |
| `proto/worker/v1/worker.proto` | `apps/strait/proto/worker/v1/worker.proto` |
| `protocol/**` | `apps/strait/protocol/**` (workflow v1 schemas, vectors, examples, `errors.json`, `limits.json`; worker v1 README and examples; `shapes.json`), without the server's Go tests |
| `testdata/protocol/1.0/**` | `apps/strait/testdata/protocol/1.0/**` |
| `testdata/signing-vectors.json` | `apps/strait/testdata/signing-vectors.json` |
| `schemas/strait.json` | `apps/strait/schemas/strait.json`, served at `GET /schemas/v1/strait.json` |

`contracts/pin.json` records the commit and the SHA-256 of each file. Never
edit `contracts/` by hand.

```bash
bun run check:contracts                # verify contracts/ against the pin; with ~/strait, report drift from origin/master
bun run sync:contracts --update <sha>  # copy strait <sha> into contracts/ and rewrite the pin
```

The script reads a local strait checkout (`~/strait`, or `STRAIT_REPO`) with
`git rev-parse`, `git ls-tree` and `git show` only. When origin/master changes a
pinned file, `check:contracts` fails and names the files: move the pin and
update the SDK to match.

## Proto stubs

`src/worker/_generated/` holds the protobuf stubs. `bun run generate:proto`
(`cd proto && buf generate`, with the local protoc-gen-es 2) regenerates them
from `contracts/proto/worker/v1/worker.proto`.
