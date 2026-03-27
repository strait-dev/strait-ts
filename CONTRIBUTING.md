# Contributing to @strait/ts

## Prerequisites

- [Bun](https://bun.sh) v1.3+
- [tsgo](https://github.com/nicolo-ribaudo/tsgo) (installed via `@typescript/native-preview`)

## Getting started

```bash
bun install
bun run typecheck
bun run lint
bun test
```

## Development workflow

1. Make your changes in `src/`
2. Add or update tests in `test/`
3. Run all checks: `bun run run-all`
4. Run tests: `bun test`

## Regenerating contracts

When the Strait API changes, regenerate the typed contracts:

```bash
bun run generate:contracts
```

This fetches the latest OpenAPI spec from `https://api.strait.dev/reference/openapi.json` and regenerates:

- `src/internal/contracts/_generated/contracts.ts`
- `src/internal/schema/_generated/schema.ts`
- `src/internal/types/_generated/operations.ts`

After regenerating:

1. Check if new domains were added and update `src/domains/index.ts`
2. Run `bun run typecheck` to catch any type errors
3. Run `bun test` to verify all tests still pass
4. Update tests if response schemas changed

## Code style

- Biome handles formatting and linting (`bun run lint`)
- Never edit files in `_generated/` directories
- Use Effect for error handling and runtime validation
- Prefer `readonly` on all type fields
- No emojis in code, comments, or commits

## Pull requests

- Keep PRs focused on a single change
- Include tests for new functionality
- Ensure all checks pass before requesting review
- Use the PR template
