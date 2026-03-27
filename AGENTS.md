# AGENTS.md

This file is the operating guide for contributors and AI agents working on this repository.

**Read this document before making any change.**
If instructions conflict, use this priority order:
1. Direct user request
2. Repository conventions in this file
3. Existing code patterns
4. Personal preference

---

## 1) What this project is

- **Project**: Strait TypeScript SDK
- **Package**: `@strait/ts`
- **Language**: TypeScript (strict mode)
- **Runtime**: Bun (test runner, scripts) / Node.js (consumers)
- **Compiler**: tsgo (`@typescript/native-preview`)
- **Linter**: Biome + ultracite
- **Purpose**: Official TypeScript SDK for the Strait job orchestration platform:
  - Generated typed client from OpenAPI spec (273 operations, 31 domains)
  - Effect-first HTTP client with Promise wrappers
  - Authoring DSL for jobs, workflows, DAGs, and AI agents
  - Composition helpers (retry, wait, paginate, idempotency, deployments)
  - Schema adapters (Zod, Effect, Standard Schema, custom)
  - XState FSMs for run/workflow/step state machines
  - AI SDK v6 integration (provider middleware, tools, agent)
  - Node.js config file discovery and env loading

---

## 2) Repository map (how to navigate)

- `src/client.ts` — Main `createClient()` entry point
- `src/config.ts` — Config schema (Effect Schema), auth modes
- `src/runtime.ts` — Effect runtime layer, config validation
- `src/errors.ts` — Tagged error hierarchy (Effect Data.TaggedError)
- `src/internal/http/` — HTTP client using Effect
- `src/internal/contracts/_generated/` — Generated operation metadata from OpenAPI
- `src/internal/schema/_generated/` — Generated Effect schemas for request/response bodies
- `src/internal/types/_generated/` — Generated TypeScript types for path/query/header params
- `src/domains/` — Domain-grouped operation bindings and named exports
- `src/high-level/` — Generated high-level Promise API
- `src/composition/` — Retry, wait, paginate, idempotency, deployments, result, cost budget, checkpoint resume
- `src/authoring/` — defineJob, defineWorkflow, defineDag, defineAgent, steps, events, run context, test client
- `src/schema-adapters/` — Zod, Effect, Standard Schema, custom adapters
- `src/fsm/` — XState machines for run, workflow, step state transitions
- `src/ai/` — AI SDK v6 integration (provider, agent, tools)
- `src/node/` — Node.js config file discovery and env loading
- `scripts/generate-contracts.ts` — OpenAPI spec fetcher and code generator
- `test/` — 291+ tests using Bun test runner

---

## 3) Documentation reading protocol (mandatory)

Before implementation, read code intentionally instead of guessing.

### 3.1 Read by change type

- **Client / HTTP behavior**: `src/client.ts`, `src/runtime.ts`, `src/internal/http/client.ts`
- **Generated contracts**: `src/internal/contracts/_generated/contracts.ts`, `scripts/generate-contracts.ts`
- **Domain operations**: `src/domains/index.ts`, `src/domains/generated.ts`
- **Authoring DSL**: `src/authoring/` (start with `job.ts`, `workflow.ts`, `types.ts`)
- **Composition helpers**: `src/composition/` (start with `index.ts`)
- **Schema validation**: `src/schema-adapters/`, `src/authoring/utils.ts`
- **AI integration**: `src/ai/` (start with `index.ts`, `provider.ts`)
- **FSM machines**: `src/fsm/` (start with `index.ts`)
- **Node.js config**: `src/node/config.ts`
- **Error handling**: `src/errors.ts`

### 3.2 Clarification rule (mandatory)

**If you have any unresolved questions before implementing a plan, always ask the user and wait for feedback before proceeding.**

Do not continue with assumptions that can change API surface, types, or user-facing semantics.

---

## 4) Engineering rules (non-negotiable)

1. **Effect for internal plumbing**
   - Use Effect for runtime validation, error handling, and HTTP client internals.
   - Expose Promise-based APIs to consumers.

2. **Generated files are read-only**
   - Never edit files in `_generated/` directories by hand.
   - Use `bun run generate:contracts` to regenerate from the live OpenAPI spec.

3. **Readonly types**
   - Use `readonly` on all type fields and function parameters.

4. **Schema adapter pattern**
   - All schema libraries go through the `SchemaAdapter` interface.
   - Never couple authoring DSL to a specific validation library.

5. **Domain exports must match contracts**
   - When new domains are added via code generation, update `src/domains/index.ts`.

6. **Testing style**
   - Use Bun's test runner (`bun test`).
   - Use mock `FetchLike` implementations for HTTP tests.
   - Use `createTestContext()` for testing job/workflow handlers.

7. **No emojis**
   - In code, comments, logs, docs, commits, PR text.

---

## 5) Local setup and commands

### 5.1 Install dependencies

```bash
bun install
```

### 5.2 Run all checks

```bash
bun run run-all    # format + lint + typecheck
bun test           # 291+ tests
```

### 5.3 Individual commands

```bash
bun run typecheck          # tsgo --noEmit
bun run lint               # biome lint
bun run build              # tsgo -p tsconfig.build.json (emits to dist/)
bun test                   # run all tests
bun run generate:contracts # regenerate from live OpenAPI spec
```

---

## 6) Validation commands (before proposing merge)

```bash
bun run typecheck
bun run lint
bun test
bun run build
```

All four must pass before any merge.

---

## 7) Code generation protocol

The `scripts/generate-contracts.ts` script:

1. Fetches the OpenAPI spec from `https://api.strait.dev/reference/openapi.json`
2. Parses all paths/operations
3. Generates three files:
   - `src/internal/contracts/_generated/contracts.ts` — operation metadata
   - `src/internal/schema/_generated/schema.ts` — Effect schemas
   - `src/internal/types/_generated/operations.ts` — TypeScript types

After regenerating:
1. Check if new domains were added and update `src/domains/index.ts`
2. Run `bun run typecheck` to catch type errors from schema changes
3. Run `bun test` to catch test failures from response schema changes
4. Update tests if mock responses no longer match new schemas

---

## 8) Workflow for implementing changes

1. Understand request and constraints.
2. Read relevant source files and nearest code paths.
3. If ambiguous, ask user and wait.
4. Share a concise implementation plan for non-trivial work.
5. Implement minimal targeted change.
6. Add/update tests (mandatory for new functionality and bug fixes).
7. Run validations and report results.

Keep scope narrow: one logical change per PR.

---

## 9) DOs and DON'Ts

### DO
- Do confirm assumptions when requirements are ambiguous.
- Do follow existing module boundaries and naming patterns.
- Do keep changes small, focused, and reversible.
- Do add tests for every new functionality.
- Do include regression tests for bug fixes.
- Do maintain backward compatibility unless user requests breakage.
- Do update `src/domains/index.ts` when new domains are generated.
- Do update `llms.txt` when SDK surface changes significantly.

### DON'T
- Don't guess API contracts, schema shapes, or type intent.
- Don't make unrelated refactors in the same PR.
- Don't ship new behavior without tests.
- Don't bypass failing tests/lint without explicit user approval.
- Don't edit files in `_generated/` directories by hand.
- Don't mark work as complete without validation evidence.

---

## 10) Commit and PR conventions

### 10.1 Conventional Commits (mandatory)

Every commit must follow Conventional Commits. No exceptions.

```text
type(scope): short summary
```

Examples:
- `feat(authoring): add defineAgent with cost tracking`
- `fix(client): prevent double schema validation on retry`
- `docs: update llms.txt with new domains`
- `test(composition): add regression for retry jitter`

Allowed types:
- `feat`, `fix`, `docs`, `test`, `refactor`, `perf`, `build`, `ci`, `chore`, `revert`

Rules:
1. lowercase type/scope
2. imperative summary
3. include scope when useful
4. use `!` for breaking changes and explain in body
5. avoid vague messages (`update`, `misc`, `fix stuff`)
6. **never** add "Co-Authored-By" lines to commit messages
7. **never** add AI attribution of any kind to commit messages or PR descriptions

### 10.2 PR expectations (quality bar)

Every PR description should include:
- **Summary**: what this PR does in plain language
- **Why**: context/problem and motivation
- **What changed**: key implementation points
- **Validation**: exact commands run + outcomes
- **Testing impact**: what tests were added/updated

### 10.3 PR description DON'Ts

- Don't omit **why** the change is needed.
- Don't paste generic text that could apply to any PR.
- Don't claim validation without listing commands/results.
- **Never** add "Generated with Claude Code" or any AI attribution to PR descriptions.

---

## 11) Consistency checklists

### 11.1 SDK surface consistency

- [ ] Generated contracts match live OpenAPI spec
- [ ] `src/domains/index.ts` exports all generated domains
- [ ] High-level functions exist for all operations
- [ ] Result variants exist for all mutating operations
- [ ] `llms.txt` reflects current SDK surface

### 11.2 Testing expectations by change type

- Client/HTTP logic -> mock fetch tests
- Authoring DSL -> unit tests with schema validation
- Composition helpers -> unit tests with edge cases
- Code generation -> `generated-naming.test.ts` alignment checks
- Bug fix -> regression test

---

## 12) Security guardrails

- Never commit credentials/secrets/tokens.
- Auth tokens come from environment variables only, never from config files.
- Preserve the `FetchLike` abstraction for testability.
- Keep AbortSignal support in HTTP client and composition helpers.

---

## 13) Definition of done

A change is done only when all apply:

1. Code compiles (`bun run typecheck`)
2. Lint passes (`bun run lint`)
3. All tests pass (`bun test`)
4. Build succeeds (`bun run build`)
5. Docs/contracts updated for surface changes
6. Summary provided: what changed, why, and how validated

---

When in doubt, prefer established project patterns over novelty, ask clarifying questions early, and keep changes explicit and verifiable.
