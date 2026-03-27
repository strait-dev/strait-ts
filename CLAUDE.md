# CLAUDE.md

## Project quick reference

- **Language**: TypeScript (strict mode)
- **Runtime**: Bun (test runner, scripts) / Node.js (consumers)
- **Compiler**: tsgo (`@typescript/native-preview`)
- **Linter**: Biome + ultracite
- **Package**: `@strait/ts`
- **Build**: `bun run build` (emits to `dist/`)
- **Test**: `bun test` (275+ tests across 32 files)
- **Lint**: `bun run lint`
- **Typecheck**: `bun run typecheck`
- **Generate contracts**: `bun run generate:contracts` (fetches from https://api.strait.dev/reference/openapi.json)
- **Run all checks**: `bun run run-all`

## Architecture

- `src/client.ts` — Main `createClient()` entry point, binds operations to runtime
- `src/config.ts` — Config schema (Effect Schema), auth modes
- `src/runtime.ts` — Effect runtime layer, config validation
- `src/errors.ts` — Tagged error hierarchy (Effect Data.TaggedError)
- `src/internal/http/` — HTTP client using Effect
- `src/internal/contracts/_generated/` — Generated operation metadata from OpenAPI
- `src/internal/schema/_generated/` — Generated Effect schemas for request/response bodies
- `src/internal/types/_generated/` — Generated TypeScript types for path/query/header params
- `src/domains/` — Domain-grouped operation bindings
- `src/high-level/` — Generated high-level Promise API (top-level functions + namespaced helpers)
- `src/composition/` — Retry, wait, paginate, idempotency, deployment helpers, result types
- `src/authoring/` — defineJob, defineWorkflow, defineDag, defineAgent, step builder, run context
- `src/schema-adapters/` — Zod, Effect, Standard Schema, custom adapters
- `src/fsm/` — XState machines for run, step, workflow state transitions
- `src/ai/` — AI SDK v6 integration (provider middleware, agent, tools)
- `src/node/` — Node.js-specific config file discovery and env loading

## Key conventions

- Effect library for runtime validation, error handling, and HTTP client
- All generated files live in `_generated/` directories — never edit by hand
- Schema adapters bridge external validation libraries to SDK's internal `SchemaAdapter` interface
- `domains/index.ts` must export all domains from generated contracts
- Tests use Bun's test runner with mock fetch implementations
- No emojis in code, comments, logs, docs, or commits

## Code generation

The `scripts/generate-contracts.ts` script:
1. Fetches the OpenAPI spec from `https://api.strait.dev/reference/openapi.json`
2. Parses all paths/operations
3. Generates three files:
   - `contracts.ts` — operation metadata (id, method, path, function names)
   - `schema.ts` — Effect schemas for request/response bodies
   - `operations.ts` — TypeScript types for path params, query params, headers
4. After regenerating, update `src/domains/index.ts` if new domains were added
5. Run `bun run typecheck` and `bun test` to catch any breaking changes
