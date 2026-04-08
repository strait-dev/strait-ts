---
name: effect-review
description: Multi-agent Effect-TS code review. Checks primitives, branded types, observability, error handling, tests, and UI patterns against Effect conventions.
version: 1.0.0
---

# Effect-TS Code Review

This skill orchestrates a comprehensive multi-agent code review against Effect-TS conventions.

## When to Activate

- User requests a code review, Effect pattern check, or best practice assessment
- Files contain Effect-TS patterns that should be validated

## Discovery Phase

Run these commands to identify changed files:

```bash
git diff --name-only HEAD~1       # last commit
git diff --name-only main...HEAD  # full branch diff
git diff --name-only --cached     # staged files
```

Fallback: review all `.ts`/`.tsx` files if no git diff is available.

## Categorization

Sort discovered files into:
- **Backend Effect files**: `.ts` files importing from `effect`, `@effect/*`
- **Tests**: Files in `test/` or `__tests__/`, or `*.test.ts`/`*.spec.ts`
- **UI components**: `.tsx` files with React imports
- **Skip**: Config files, markdown, generated files (`_generated/`)

## Parallel Review Agents

Based on file types present, launch specialized reviewers in parallel:

### For Backend Effect Files (launch all four):

1. **Primitives Agent** - Consult `references/effect-primitives.md`
   - Effect Array/HashMap over native
   - Effect.forEach over for loops
   - Match over switch statements
   - Option over optional chaining (in Effect code only)
   - Effect Schema over Zod/manual validation
   - Layer.provide not Effect.provide
   - No try/catch in Effect code
   - No Promise-based code in services

2. **Branded Types Agent** - Consult `references/branded-types.md`
   - All entity IDs use branded types
   - No `as` casting for IDs
   - *FromString variants for URL params
   - Database schema alignment
   - No plain string/number in domain types

3. **Observability Agent** - Consult `references/otel-patterns.md`
   - Effect.fn with trace names (ServiceName.methodName)
   - annotateCurrentSpan with essential data
   - Structured logging (Effect.log, not console.log)
   - Error spans with rich context
   - Effect.withSpan for non-fn contexts

4. **Error Handling Agent** - Consult `references/error-patterns.md`
   - Schema.TaggedError with HTTP annotations
   - Reverse domain notation for tags
   - Static factory methods
   - Rich context fields
   - catchTag/catchTags only (no catchAll, no mapError)
   - Explicit error types
   - Don't catch HTTP-annotated errors
   - Fire-and-forget for non-critical operations

### For Test Files:

5. **Test Coverage Agent** - Consult `references/test-patterns.md`
   - @effect/vitest imports
   - it.layer() for test setup
   - it.scoped for individual tests
   - Effect.either for error testing
   - Factory functions for test data
   - Coverage assessment

### For UI Files:

6. **UI Quality Agent** - Consult `references/effect-atom-patterns.md`
   - Typesafe clients (AtomHttpApi or AtomRpc)
   - Query atoms for data fetching
   - Mutation atoms for writes
   - Result.builder for rendering
   - useAtom with promise mode for mutations
   - Cache invalidation with useAtomRefresh
   - Dialog pattern (dialog owns mutation)

## Report Format

```
## Effect-TS Code Review Report

### Primitives
| Severity | File | Line | Finding |
|----------|------|------|---------|
| Critical | ... | ... | ... |

### Branded Types
...

### Observability
...

### Error Handling
...

### Tests
...

### UI Patterns
...

## Summary

| Category | Critical | Warning | Info |
|----------|----------|---------|------|
| Primitives | X | X | X |
| ... | ... | ... | ... |
| **Total** | **X** | **X** | **X** |

## Verdict: PASS / NEEDS WORK / FAIL

Score: X/10
```

## Verdict Logic

- **PASS**: Zero critical findings
- **NEEDS WORK**: 1-3 critical findings
- **FAIL**: 4+ critical findings

## Scoring Scale (0-10)

- **10**: Exemplary, no findings
- **9**: Excellent, minor suggestions only
- **8**: Great, few warnings
- **7**: Good, multiple warnings acceptable
- **6**: Acceptable, single critical or numerous warnings
- **5**: Needs work, 2-3 criticals
- **4**: Below standard, 4-5 criticals
- **3**: Poor, 6+ criticals or fundamental violations
- **2**: Very poor, mostly ignores Effect patterns
- **1**: Minimal compliance
- **0**: Non-Effect code submitted as Effect

## Reference Files

- `references/effect-primitives.md` - Effect primitives checklist
- `references/branded-types.md` - Branded types checklist
- `references/otel-patterns.md` - Observability patterns checklist
- `references/error-patterns.md` - Error handling checklist
- `references/test-patterns.md` - Test patterns checklist
- `references/effect-atom-patterns.md` - Effect-Atom UI patterns checklist
