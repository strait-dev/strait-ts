---
"@strait/ts": minor
---

Registration and code versions.

- `syncJobs`, `registerWorkflows` and `register` (Promise in `@strait/ts`, Effect in `@strait/ts/effect`)
  register a `serve()` handler: each job on `/v2/jobs` at the handler URL with `?strait_job=<slug>` and the
  JSON Schema of its input and output, created, updated or left alone, and the workflows and code version on
  `POST /v2/workflows/register`. The same code a second time writes nothing.
- `writeBundle()` from `@strait/ts/node` writes `.strait/bundle.json` and gives the code version, `sha256:` and
  the hex of the file. `readCodeVersion()` reads `STRAIT_CODE_VERSION` or the bundle hash; `createWorker()`
  uses the same default for `codeVersion`.
- `serve({ codeVersion })` and the worker answer a workflow call for another code version with `version_gone`
  and the version they run.
- The JSON Schema of a job's input and output comes from an Effect Schema or any Standard Schema that
  implements Standard JSON Schema (`toSchemaAdapter(...).toJsonSchema()`).
- `@strait/ts/node` reads the v2 environment (`readStraitEnv`, `createClientFromEnv`, `registerFromEnv`).
  Breaking: `strait.json` support is gone with `findStraitConfigFile`, `loadStraitConfig` and
  `createClientFromConfigFile`.
- `compatibility.json` and `docs/compatibility.md` list the protocol versions of each release;
  `bun run check:compat` checks them.
