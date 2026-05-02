# CLAUDE.md

Read and follow `AGENTS.md` in this repository root — it is the primary operating guide.

## Git rules (non-negotiable)

- Always use conventional commit messages: `type(scope): summary`
- Never add "Co-Authored-By" lines to commit messages
- Never add "Generated with Claude Code" or any AI attribution to commits or PR descriptions
- Write helpful, substantive PR descriptions about what was actually worked on

## Project quick reference

- **Package**: `@strait/ts`
- **Language**: TypeScript (strict mode)
- **Runtime**: Bun (test runner, scripts) / Node.js (consumers)
- **Compiler**: tsgo (`@typescript/native-preview`)
- **Linter**: Biome + ultracite
- **Build**: `bun run build` (emits to `dist/`)
- **Test**: `bun test` (390+ SDK tests across 50 files; `cd packages/react && bun test` adds 40+ React tests across 11 files)
- **Lint**: `bun run lint`
- **Typecheck**: `bun run typecheck`
- **Generate contracts**: `bun run generate:contracts` (fetches from https://api.strait.dev/reference/openapi.json)
- **Run all checks**: `bun run run-all`

## Key conventions

- Effect library for runtime validation, error handling, and HTTP client
- All generated files live in `_generated/` directories — never edit by hand
- Schema adapters bridge external validation libraries to SDK's internal `SchemaAdapter` interface
- `src/domains/index.ts` must export all domains from generated contracts
- Tests use Bun's test runner with mock fetch implementations
- No emojis in code, comments, logs, docs, or commits
