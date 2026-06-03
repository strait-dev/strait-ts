---
"@strait/ts": minor
---

Quality hardening, tracing completeness, and an API-surface guard.

- **Worker**: new `onTaskResult(result)` lifecycle hook on `createWorker` (symmetric with `onError`), fired after each result is sent.
- **Tracing**: outbound W3C trace propagation now also covers the SSE run-event stream and the gRPC worker transport (previously REST-only); enabled by default, opt out with `tracePropagation: false`.
- **SSE**: `subscribeToRun` bounds its internal de-dup set so long-lived runs can't grow it without limit.
- **Tooling**: a public API-surface guard test asserts the exports of every entry point (catches accidental add/remove/rename); opt-in live integration tests (`STRAIT_TEST_INTEGRATION=1`) exercise SSE and gRPC against a local Strait service.
- Hardened edge-case coverage across webhook verification, tracing, the worker codec/lifecycle, and the serve push handler; made the previously-flaky worker timing tests deterministic.
