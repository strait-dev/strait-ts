---
"@strait/ts": minor
---

Effect best practices migration, serve handler, AI SDK wrapper, branded IDs, and full test coverage.

### New features
- `createServeHandler()` for framework-agnostic webhook handling with HMAC verification
- `withStrait()` AI SDK v6 model wrapper for automatic cost tracking and streaming
- Branded ID types (RunId, JobId, WorkflowId, etc.) for compile-time safety
- `createCircuitBreaker()` with closed/open/half-open state machine
- Request deduplication for concurrent GET requests
- `subscribeToRun()` polling AsyncGenerator for real-time events
- `listAll*` auto-paginating variants for all GET list operations
- Enhanced middleware: `transformRequest`, `transformResponse`, response headers
- Schema validation toggle (`validateSchemas: false`)
- Rate limit auto-retry with `Retry-After` header parsing
- Recording/replay fetch for deterministic testing (`@strait/ts/testing`)
- OpenTelemetry config helper (`@strait/ts/otel`)
- Static `canTransitionRun()` and `isTerminalRunStatus()` without XState dependency

### Breaking changes
- All errors migrated from `Data.TaggedError` to `Schema.TaggedError`
- `strait.config.ts` support removed (use `strait.json` only)
- `RateLimitedError` now includes `retryAfterMs` field
- XState machines moved to `@strait/ts/fsm` subpath (status types stay in main entry)

### Internal improvements
- Effect.withSpan tracing on HTTP client and domain operations
- TreeFormatter for human-readable schema validation errors
- Effect.Metric counters for request and error tracking
- `Match.exhaustive` replaces all switch statements
- TSDoc on all exported types and functions
