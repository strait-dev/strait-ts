# Generated contracts

The SDK derives most of its type system from the live Strait OpenAPI
spec at <https://api.strait.dev/reference/openapi.json>. Generation is
deterministic — running `bun run generate:contracts` against the same
spec twice produces byte-identical output.

## Pipeline

```
api.strait.dev/reference/openapi.json
        │
        ▼
scripts/generate-contracts.ts
        │
        ├─ parse spec → ParsedOperation[]
        ├─ prune managed-mode artifacts (see below)
        ├─ name resolution (scripts/_naming.ts)
        │
        ├─► src/internal/contracts/_generated/contracts.ts
        ├─► src/internal/schema/_generated/schema.ts
        └─► src/internal/types/_generated/operations.ts
```

| Generated file | Drives |
| -- | -- |
| `contracts.ts` | Operation metadata: `id`, `tag`, `method`, `path`, `functionName`, `domainName`, `pathParamNames`. |
| `schema.ts` | Effect `Schema.Struct` per operation request / response body. |
| `operations.ts` | TypeScript types for path / query / header params, plus the operation-id keyed maps. |

Everything else (domains, the high-level API, branded ID maps, the
Promise variants) is derived at compile time via mapped types over those
three files.

## Regeneration workflow

```bash
bun run generate:contracts        # fetch and write
bun run typecheck                 # confirm no type breaks
bun test                          # confirm no behavioral breaks
bun run validate:contracts        # optional: wire-shape sanity
```

If anything fails, the generator script is the source of truth — fix
its rendering, not the generated file. Generated files live in
`_generated/` and are rewritten on every regen.

## Strict mode

By default the generator logs a warning if it finds managed-mode
artifacts (a transitional state — Strait pivoted to orchestration-only,
the upstream spec still emits a few legacy fields). Set
`STRICT_OPENAPI=1` to fail the script when it has anything to prune;
CI uses this so that the prune block stays in sync with the upstream
spec. Once upstream ships the cleaned spec, the prune block becomes
dead code and CI catches its removal.

```bash
STRICT_OPENAPI=1 bun run generate:contracts
```

## When the spec changes

1. Bump the dep / pin (if relevant).
2. Run `bun run generate:contracts`.
3. Inspect the diff against `_generated/`. If it's noisy across many
   operations (e.g. a global rename), regenerate the schemas in a
   dedicated commit so reviews stay readable.
4. Update consumers: any function rename (`functionName`) or domain
   move (`domainName`) needs a release note.
5. Add a test in `test/` for new operations that materially change the
   surface (status code mapping, new error class, etc.).

## Proto stubs

`@strait/ts/worker/transport` depends on a separate codegen pipeline
under `proto/`. Run `bun run generate:proto` after editing
`proto/strait/worker/v1/worker.proto`. `bun run check:proto` verifies
the committed `_generated/` output matches the proto definitions.
