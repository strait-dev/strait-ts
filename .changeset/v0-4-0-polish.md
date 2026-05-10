---
"@strait/ts": minor
---

0.4.0 polish: migrate build to tsup so `dist/` works under raw Node ESM
(`import` specifiers now include explicit extensions and ship in dual
ESM+CJS); add Hono, Bun.serve, SvelteKit, and Fastify serve adapters
under `@strait/ts/serve/{hono,bun,sveltekit,fastify}`; add opt-in
OpenTelemetry-style tracing hooks to `createWorker` via the new
`tracing: { tracer, attributes }` option (zero runtime cost when no
tracer is supplied); ship a `create-strait` scaffolder with five
runnable templates; publish a TypeDoc API reference; flip the
contracts-prune step to strict mode under `STRICT_OPENAPI=1`; rewrite
the README, AGENTS.md, CLAUDE.md, CONTRIBUTING.md, and per-example
READMEs; add a `bench/worker-throughput.ts` harness; add four new
end-to-end examples to match the new adapters.

### Migrating from 0.3.x

No public API changes. All the moves are additive:

- The `dist/` layout now ships dual ESM (`*.js`) and CJS (`*.cjs`)
  with explicit `.js` extensions on every relative import. If you
  previously called `import "@strait/ts/serve/some-internal-path"`,
  switch to one of the documented sub-paths (`@strait/ts/serve`,
  `@strait/ts/serve/<adapter>`).
- `createWorker` accepts a new optional `tracing` field; existing
  callers that don't pass one keep the previous zero-overhead
  behaviour.
- The `@opentelemetry/api`, `hono`, and `fastify` peers are marked
  optional in `peerDependenciesMeta` — no install warning if you
  don't need them.
- `executionMode: "worker"` on `defineAgent` now flows the same way
  as on `defineJob`.

If you were running pre-0.4.0 `dist/` files directly under raw Node
(`node dist/index.js`) you'll find that path now resolves correctly;
no change required, but the previous `ERR_MODULE_NOT_FOUND` is gone.
