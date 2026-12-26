# Contributing to @strait/ts

Operating guide for contributors, people and coding agents, working on this repository. (The `AGENTS.md` at the
root is for coding agents that use the published package.)

**Read this document before making any change.** When instructions
conflict, use this priority order:

1. Direct user request
2. Repository conventions in this file
3. Existing code patterns
4. Personal preference

---

## What this project is

- **Project**: Strait TypeScript SDK
- **Package**: `@strait/ts`
- **Language**: TypeScript (strict mode)
- **Runtime**: Bun (package manager, test runner, scripts); consumers run Node 22 or later, Bun, Deno, Cloudflare Workers, Vercel Edge
- **Effect**: 4.2.1, pinned exactly; scripts use `@effect/platform-bun`
- **Compiler**: TypeScript 7.1 through `@effect/tsgo` (`effect-tsgo tsc`), with the Effect language service
- **Linter**: Biome + ultracite
- **Build**: tsdown, ESM only, to `dist/`

The SDK has four pillars:

1. **Generated typed client** for the Strait REST API (273+ operations across 31 domains).
2. **Authoring DSL**: `defineJob`.
3. **Serve handler**: HTTPS push receiver with HMAC verification + framework adapters.
4. **Worker package**: long-lived gRPC bidi-stream worker.

Two public APIs share one core: `@strait/ts` gives Promises and names no Effect type; `@strait/ts/effect`
gives the same names as Effects.

Read first:

- [`contracts/protocol/sdk/GLOSSARY.md`](./contracts/protocol/sdk/GLOSSARY.md): the words that every Strait SDK shares, and
  [`GLOSSARY.md`](./GLOSSARY.md): those of this one. Use them in code, docs and commits.
- [`docs/effect.md`](./docs/effect.md): how we write Effect, and what `bun run typecheck` enforces.
- [`docs/adr/`](./docs/adr/): decisions and why.

For internals, see the topic deep-dives under [`docs/`](./docs/).

---

## Ecosystem

| Component | Language | Repository |
|-----------|----------|------------|
| **Platform** (server) | Go | [strait-dev/strait](https://github.com/strait-dev/strait) |
| **CLI** | Go | [strait-dev/cli](https://github.com/strait-dev/cli) |
| **MCP server** | TypeScript | [strait-dev/mcp](https://github.com/strait-dev/mcp) |
| **TypeScript SDK** (this) | TypeScript | [strait-dev/strait-ts](https://github.com/strait-dev/strait-ts) |
| **Python SDK** | Python | [strait-dev/strait-python](https://github.com/strait-dev/strait-python) |
| **Go SDK** | Go | [strait-dev/strait-go](https://github.com/strait-dev/strait-go) |
| **Ruby SDK** | Ruby | [strait-dev/strait-ruby](https://github.com/strait-dev/strait-ruby) |
| **Rust SDK** | Rust | [strait-dev/strait-rust](https://github.com/strait-dev/strait-rust) |
| **Docs** | MDX | [strait-dev/docs](https://github.com/strait-dev/docs) |

- Website: <https://strait.dev>
- Docs: <https://docs.strait.dev>
- API reference: <https://api.strait.dev/reference/openapi.json>

---

## Topic deep-dives

| Doc | When to read |
| -- | -- |
| [`docs/architecture.md`](./docs/architecture.md) | Layering, request lifecycle, dual API surfaces, error/tracing model. |
| [`docs/effect.md`](./docs/effect.md) | How we write Effect; the typecheck rules and the legacy list. |
| [`docs/authoring.md`](./docs/authoring.md) | `defineJob`, `RunContext`, execution modes. |
| [`docs/schema-adapters.md`](./docs/schema-adapters.md) | Bringing your own validator (Zod, Effect Schema, Standard Schema, custom). |
| [`docs/serve.md`](./docs/serve.md) | HTTPS push handler, HMAC verification, framework adapters. |
| [`docs/worker.md`](./docs/worker.md) | gRPC worker, dispatch, reconnect, OTel hooks. |
| [`docs/workflows.md`](./docs/workflows.md) | Code-first workflows: steps, declared errors, the Effect API, serve and worker. |
| [`docs/testing.md`](./docs/testing.md) | `@strait/ts/testing`: the test engine for workflows and jobs, and the HTTP recorder. |
| [`docs/lint.md`](./docs/lint.md) | The rules for workflows of ESLint (`src/eslint.ts`) and Biome (`lint/`), on the cases of `test/lint/cases.ts`. |
| [`docs/contracts.md`](./docs/contracts.md) | Pinned server contracts in `contracts/`, OpenAPI codegen pipeline, regen workflow. |
| [`docs/release.md`](./docs/release.md) | Release process, changesets, versioning policy. |

---

## Local setup

```bash
bun install                      # the root and the packages/* workspaces
bun run run-all                  # format + lint + typecheck
bun test                         # SDK tests
bun run test:packages            # @strait/react and create-strait tests
bun run check                    # lint + typecheck (SDK and React) + all tests
```

`packages/react` and `packages/create-strait` are Bun workspaces: they
resolve `@strait/ts` to this repo, not to npm.

Always run `bun install` after a `git pull` or branch switch: the lock file
may have changed. (`bun test` does not run the `pretest` install hook; only
`bun run test` does.)

Opt-in live integration tests need the local Docker stack up (REST/SSE on
`:8080`, gRPC on `:50051`): `STRAIT_TEST_INTEGRATION=1 bun test test/integration`.
On Linux with Go and Docker, `test/integration/gateway.sh` builds and starts a server for them and runs them.

Frequent commands:

| Goal | Command |
| -- | -- |
| Build | `bun run build` (tsdown, ESM only, to `dist/`, then `check:docs`) |
| Doc coverage | `bun run check:docs`: every public export has TSDoc and an `@example`, and every example compiles with tsgo |
| Type gates | `bun run check:types`: the packed packages in strict projects, `examples/shop`, misuse, casts, error texts and speed; see [`type-tests/README.md`](./type-tests/README.md) |
| Typecheck | `bun run typecheck` (`effect-tsgo tsc`; Effect diagnostics fail it) |
| Lint | `bun run lint` (biome) |
| Test | `bun test` |
| Runtime matrix | `bun run test:matrix`: the packed SDK on Node 22, 24 and 26, Bun, Deno and workerd |
| Templates | `bun run test:templates`: each template of `create-strait` with npm, pnpm and Bun, installed with the packed SDK, tested, started and called (about 90 seconds) |
| Regen contracts | `bun run generate:contracts` |
| Regen proto stubs | `bun run generate:proto` (from `contracts/proto`) |
| Check pinned server contracts | `bun run check:contracts` |
| Check the compatibility table | `bun run check:compat` (`--write` writes `docs/compatibility.md`) |
| Coverage gate | `bun run check:coverage`: 95% of lines and functions per package, 80% per file; what is below is held in `test/gates/coverage.json` (`--write` updates it) and may only go up |
| Exports without a test | `bun run check:exports`: every public function and class is called by a test |
| Known bugs | `bun run check:known`: each bug in `test/known-failures.json` has its test, and the list only gets shorter |
| Planted faults | `bun run mutants [area]`: breaks the code on purpose, one fault of `test/gates/faults.ts` at a time, and a test must notice (about a minute) |
| Move the contracts pin | `bun run sync:contracts --update <sha>` |
| Test `@strait/react` in Chromium | `bun test test/browser` (skipped without a browser; `STRAIT_BROWSER_REQUIRED=1` makes that fail) |
| Record runs of 0.7.2 for the upgrade test | `bun run record:upgrade` (`--check` compares; only for a new scenario in `test/upgrade`) |
| Bench | `bun run bench` |
| Import time on Node | `bun run build && bun run bench/import-time.ts` |
| Prove the checks of the agent gate | `bun evals/agents/prove.ts`: every reference answer passes and every untouched project fails, with no agent and at no cost |
| API docs | `bun run docs` (TypeDoc → `docs/api/`) |

---

## Engineering rules (non-negotiable)

- **No emojis** in code, comments, logs, docs, or commits.
- **Never edit `_generated/` files by hand**: change the generator.
- **Conventional commits**: `type(scope): summary` (feat / fix / chore / docs / refactor / test / build).
- **No `Co-Authored-By` lines, no AI attribution** in commits or PRs.
- **PR descriptions** describe what was actually worked on: substantive,
  not boilerplate.
- **Effect** everywhere it can be, as [`docs/effect.md`](./docs/effect.md) says. Two public
  APIs: `@strait/ts` (Promise, no Effect type in any public type) and `@strait/ts/effect`
  (the same names, returning Effects). Promises exist only in the Promise API adapter and
  the host adapters of `serve`.
- **The legacy list** in `tsconfig.json` names older files that later PRs rewrite, each with the
  PR that removes it. Never add an entry: new code passes every Effect diagnostic.
- **Schema adapters** bridge external validators to the SDK's internal
  `SchemaAdapter` interface; see [`docs/schema-adapters.md`](./docs/schema-adapters.md).
- **`src/domains/index.ts`** must re-export every domain from the
  generated contracts.

---

## Validation before merge

```bash
bun run run-all                          # format + lint + typecheck
bun run check                            # lint + typecheck + all tests
bun run build && node dist/index.js      # raw Node ESM resolution
bun pack --dry-run                       # confirm tarball contents
```

For changes touching contracts:

```bash
bun run generate:contracts && git diff src/internal
STRICT_OPENAPI=1 bun run generate:contracts   # CI-style strict prune
```

---

## DOs and DON'Ts

### DO
- Write tests alongside any new behaviour.
- Prefer editing existing files over creating new ones.
- Use `Effect.withSpan` for any new operation that hits the wire.
- Add a `defineJob`-level example to `examples/` when adding a
  user-visible feature.
- File a follow-up issue rather than expanding the scope of a PR.

### DON'T
- Don't add features, refactors, or abstractions beyond what the task
  requires.
- Don't introduce backwards-compatibility hacks (renamed `_unused`,
  `// removed` comments, dead re-exports). If something is unused,
  delete it.
- Don't write multi-paragraph docstrings or planning files.
- Don't bypass safety checks (`--no-verify`, `--no-gpg-sign`): fix the
  underlying issue.

---

## Definition of done

A change is done when:

1. The new behaviour has tests and they pass.
2. `bun run run-all` is clean.
3. `bun run test:all` (root and `packages/*`) is clean.
4. If the change is user-visible, a changeset is added (`bunx changeset`).
5. If the change touches the public surface, the relevant doc under
   [`docs/`](./docs/) is updated.

That's it. Ship it.

---

## Contributor workflow

### Prerequisites

| Tool | Version | Notes |
| -- | -- | -- |
| [Bun](https://bun.sh) | 1.3+ | Test runner, package manager, scripts. |
| [TypeScript 7](https://github.com/microsoft/typescript-go) | run through `@effect/tsgo` (`effect-tsgo tsc`) | Native compiler with the Effect language service diagnostics. |
| [buf](https://buf.build/docs/installation) | 1.50+ | Required only when editing proto stubs. |
| Node | 22+ | Consumers run on Node; we smoke-test ESM resolution against it. |

### Getting started

```bash
bun install
bun run run-all          # format + lint + typecheck
bun test                 # SDK tests
bun run test:packages    # @strait/react and create-strait tests
```

### Development workflow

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

### Regenerating contracts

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

### Regenerating proto stubs

The worker package depends on protobuf stubs in
`src/worker/_generated/`, generated from the proto pinned in `contracts/`
(see [`docs/contracts.md`](./docs/contracts.md#pinned-server-contracts)):

```bash
bun run check:contracts   # verifies contracts/ against contracts/pin.json
bun run generate:proto    # cd proto && buf generate
```

### Code style

- Biome + ultracite handle formatting and linting (`bun run lint`).
- Never edit files in `_generated/` directories: change the generator.
- Two public APIs: `@strait/ts` (Promise) and `@strait/ts/effect` (Effect). Write Effect as [`docs/effect.md`](./docs/effect.md) says.
- Prefer `readonly` on every type field.
- No emojis in code, comments, logs, docs, or commits.

### Pull requests

- Keep PRs focused on a single change.
- Include tests for new functionality.
- Ensure `bun run run-all` and `bun run check` pass before requesting
  review.
- Conventional commit messages (`feat(scope): …`, `fix(scope): …`).
- Don't add `Co-Authored-By` lines or AI attribution.

### Release process

See [`docs/release.md`](./docs/release.md). Maintainers cut releases;
contributors only need to remember to add a changeset.
