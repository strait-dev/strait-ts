# Strait Worker Starter

A minimal long-lived worker that connects to the Strait control plane via
gRPC and runs one example job (`send-email`).

## Quickstart

```bash
bun install
export STRAIT_API_KEY=...
export STRAIT_PROJECT_ID=...
bun run dev
```

The worker registers itself, listens for task assignments, and reports
results. Press `Ctrl-C` to drain in-flight tasks and exit.

## What's included

- `src/main.ts` — `createWorker` + one `defineJob` example
- `package.json` — `@strait/ts` + worker peer deps

Edit `src/main.ts` to add more jobs, swap the schema for Zod / Effect
Schema, or wire OpenTelemetry via `tracing: { tracer }`.

## Docs

- Worker package: <https://docs.strait.dev/sdk/typescript/worker>
- Authoring DSL: <https://docs.strait.dev/sdk/typescript/authoring>
