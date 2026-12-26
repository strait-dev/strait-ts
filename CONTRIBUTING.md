# Contributing to @strait/ts

The guide for people and coding agents who change this repository. The [`AGENTS.md`](./AGENTS.md) at the root is for
agents that use the published package.

When instructions conflict, follow this order: a direct request of the owner, this file, the patterns in the code, your
own preference.

## What is here

| Path | Holds |
|---|---|
| `src/` | `@strait/ts`, the SDK. [`docs/architecture.md`](./docs/architecture.md) says what each folder does |
| `packages/react/` | `@strait/react` |
| `packages/create-strait/` | `create-strait` and its templates |
| `contracts/` | The contracts of the server, copied from one commit of [strait](https://github.com/strait-dev/strait) |
| `docs/` | The guides. They ship in the package |
| `examples/` | One small app for each host, and `shop/`, a full app |
| `test/`, `type-tests/` | The tests, and the checks of the public types |
| `evals/agents/` | Tasks that check whether a coding agent can use the SDK |
| `bench/`, `scripts/` | Benchmarks, and the checks and generators named below |

Read first:

- [`contracts/protocol/sdk/GLOSSARY.md`](./contracts/protocol/sdk/GLOSSARY.md), the words that every Strait SDK shares, and
  [`GLOSSARY.md`](./GLOSSARY.md), those of this one. Use them in code, docs and commits.
- [`docs/effect.md`](./docs/effect.md): how we write Effect, and what `bun run typecheck` enforces.
- [`docs/adr/`](./docs/adr/): decisions and why.
- [`docs/contracts.md`](./docs/contracts.md) and [`docs/release.md`](./docs/release.md), when you change those.

The server and the CLI have their own repositories: [strait](https://github.com/strait-dev/strait) and
[cli](https://github.com/strait-dev/cli). The user docs of all three are at [docs.strait.dev](https://docs.strait.dev), and
their source is in `apps/docs` of strait.

## Set up

You need [Bun](https://bun.sh) 1.3 or later and Node.js 22 or later. [buf](https://buf.build/docs/installation) is needed
only for the protobuf stubs. TypeScript 7 comes with `bun install`, through `@effect/tsgo`.

```bash
bun install              # the root and packages/*; run it again after a pull or a branch switch
bun run run-all          # format, lint, typecheck
bun test                 # the tests of the SDK
bun run test:packages    # the tests of @strait/react and create-strait
```

`packages/*` are Bun workspaces: they use the `@strait/ts` of this repository, not the one of npm.

## Commands

| Goal | Command |
|---|---|
| Lint, typecheck and all tests | `bun run check` |
| Build | `bun run build`: ESM to `dist/`, then the docs check and `llms-full.txt` |
| Docs | `bun run check:docs`: every public export has TSDoc with an example, and every example and guide compiles. Build first |
| Public types | `bun run check:types`: the packed packages in strict projects, `examples/shop`, misuse, error texts and speed. See [`type-tests/README.md`](./type-tests/README.md) |
| Coverage | `bun run check:coverage`: 95% per package, 80% per file. What is below is in `test/gates/coverage.json` and may only go up |
| Exports without a test | `bun run check:exports` |
| Known bugs | `bun run check:known`: each bug in `test/known-failures.json` has its test |
| Planted faults | `bun run mutants [area]`: breaks the code on purpose, and a test must notice |
| Runtimes | `bun run test:matrix`: the packed SDK on Node 22, 24 and 26, Bun, Deno and workerd |
| Templates | `bun run test:templates`: each template with npm, pnpm and Bun, tested, started and called |
| React in Chromium | `bun test test/browser`: skipped without a browser |
| The pinned contracts | `bun run check:contracts`, `bun run sync:contracts --update <sha>` |
| The generated client | `bun run generate:contracts`, with `--check` to compare only |
| The protobuf stubs | `bun run generate:proto` |
| The compatibility table | `bun run check:compat`, with `--write` to write `docs/compatibility.md` |
| Checks of the agent tasks | `bun evals/agents/prove.ts`: no agent and no cost |
| Benchmarks | `bun run bench`. See [`bench/README.md`](./bench/README.md) |
| API reference | `bun run docs`: TypeDoc to `docs/api/` |

Do not run `test:matrix`, `test:templates` and `build` at the same time: they all write or pack `dist/`.

The live tests in `test/integration` are skipped unless you ask for them. On Linux with Go and Docker,
`test/integration/gateway.sh` builds a server, starts it and runs them. For a server that runs already, set
`STRAIT_TEST_INTEGRATION=1`, `STRAIT_API_URL`, `STRAIT_WORKER_ADDR` and `STRAIT_API_KEY`, and run `bun test test/integration`.

## Rules

- **Two APIs, one core.** `@strait/ts` gives Promises and names no Effect type. `@strait/ts/effect` gives the same names as
  Effects. Write the core in Effect, as [`docs/effect.md`](./docs/effect.md) says.
- **Never edit a `_generated/` folder or `contracts/` by hand.** Change the generator, or move the pin.
- **Tests come with the behavior.** Change the guide in `docs/` and [`AGENTS.md`](./AGENTS.md) in the same pull request when
  the public API changes.
- **Do what the task asks.** No extra features, no unused code, no compatibility layers. Open an issue for the rest.
- Prefer a change in an existing file to a new file, and `readonly` on every field of a type.
- Simple English in docs, comments and commits. No emojis, no em or en dashes.
- Do not skip a check with `--no-verify`. Fix the cause.

## Pull requests

1. Keep it to one change, with its tests. Say in the description what you changed and why.
2. Run `bun run run-all` and `bun run check`.
3. When users can see the change, add a changeset with `bunx changeset`. See [`docs/release.md`](./docs/release.md).
4. Use [Conventional Commits](https://www.conventionalcommits.org): `type(scope): summary`.
5. Add no `Co-Authored-By` lines and no AI attribution.

Maintainers cut the releases, as [`docs/release.md`](./docs/release.md) says.
