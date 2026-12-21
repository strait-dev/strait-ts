# Contributing to @strait/ts

Thanks for taking the time to contribute. Read [`AGENTS.md`](./AGENTS.md)
first — it is the primary operating guide. This file fills in the
contributor workflow specifics.

## Prerequisites

| Tool | Version | Notes |
| -- | -- | -- |
| [Bun](https://bun.sh) | 1.3+ | Test runner, package manager, scripts. |
| [TypeScript 7](https://github.com/microsoft/typescript-go) | run through `@effect/tsgo` (`effect-tsgo tsc`) | Native compiler with the Effect language service diagnostics. |
| [buf](https://buf.build/docs/installation) | 1.50+ | Required only when editing proto stubs. |
| Node | 22+ | Consumers run on Node; we smoke-test ESM resolution against it. |

## Getting started

```bash
bun install
bun run run-all          # format + lint + typecheck
bun test                 # SDK tests
cd packages/react && bun test
```

## Development workflow

1. Make your changes in `src/`.
2. Add or update tests in `test/`.
3. Run `bun run run-all` (this is `biome:format && biome:write &&
   biome:fix:unsafe && biome:lint && typecheck`).
4. Run `bun test`.
5. If the change is user-visible, add a changeset:
   ```bash
   bunx changeset
   ```
   See [`docs/release.md`](./docs/release.md) for the version-bump policy.

## Regenerating contracts

When the Strait OpenAPI spec changes:

```bash
bun run generate:contracts
```

This fetches <https://api.strait.dev/reference/openapi.json> and rewrites:

- `src/internal/contracts/_generated/contracts.ts`
- `src/internal/schema/_generated/schema.ts`
- `src/internal/types/_generated/operations.ts`

After regenerating:

1. If new domains appeared, update `src/domains/index.ts`.
2. Run `bun run typecheck` and `bun test`.
3. Update fixtures or tests if response schemas changed.

For the strict-mode CI check (fails when the prune block still has work
to do), see [`docs/contracts.md`](./docs/contracts.md):

```bash
STRICT_OPENAPI=1 bun run generate:contracts
```

## Regenerating proto stubs

The worker package depends on protobuf stubs in
`src/worker/_generated/`, generated from the proto pinned in `contracts/`
(see [`docs/contracts.md`](./docs/contracts.md#pinned-server-contracts)):

```bash
bun run check:contracts   # verifies contracts/ against contracts/pin.json
bun run generate:proto    # cd proto && buf generate
```

## Code style

- Biome + ultracite handle formatting and linting (`bun run lint`).
- Never edit files in `_generated/` directories — change the generator.
- Two public APIs: `@strait/ts` (Promise) and `@strait/ts/effect` (Effect). Write Effect as [`docs/effect.md`](./docs/effect.md) says.
- Prefer `readonly` on every type field.
- No emojis in code, comments, logs, docs, or commits.

## Pull requests

- Keep PRs focused on a single change.
- Include tests for new functionality.
- Ensure `bun run run-all`, `bun test`, and (if you touched
  `packages/react`) `cd packages/react && bun test` all pass before
  requesting review.
- Conventional commit messages (`feat(scope): …`, `fix(scope): …`).
- Don't add `Co-Authored-By` lines or AI attribution.

## Release process

See [`docs/release.md`](./docs/release.md). Maintainers cut releases
from the changesets bot's "Version Packages" PR — contributors only
need to remember to add a changeset.
