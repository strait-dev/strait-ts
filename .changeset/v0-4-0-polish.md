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
