---
"@strait/ts": minor
"@strait/react": minor
---

A client without setup, tools without the worker, and typed errors in React.

- `createClient()` takes no arguments when `STRAIT_API_KEY` is set. It reads `STRAIT_API_URL` too, else it calls `https://api.strait.dev`. An option wins over its variable. Without a key it throws `strait.invalid_config`, which names the option and the variable. `makeClient()` and `clientLayer()` of `@strait/ts/effect` do the same.
- **`createClient({ apiKey })` throws in a browser**, where every visitor can read the key. Call a route of your server that adds the key, and pass the session of the visitor in `headers`.
- `defineTool` is in `@strait/ts`, so a package with only tools needs no gRPC package. `@strait/ts/worker` still has it.
- The output of a tool is checked as you wrote it: `{ state: "open" }` fits an output of `"open" | "shut"`, and a wrong literal does not compile.
- An app with `declaration: true` can export a function that returns an answer of the client. The new entry `@strait/ts/api` gives the types their names.
- `@strait/react`: every hook gives its error as `StraitError | null` with `code`, `status` and `message`. It was `unknown`, and `undefined` when there was none. A stream address that answers no 2xx gives `strait.http_status`.
- `@strait/react`: the types of `useTriggerJob` and `useCancelRun` are right; they were `any` in a project with `skipLibCheck`.

Names that left the root entry:

| Before | Now |
| -- | -- |
| `zodSchema(schema)`, `valibotSchema(schema)`, `standardSchema(schema)` | `schema`, as it is |
| `isStandardSchema`, `StandardSchemaValidationError`, `ZodSchemaLike` | gone; a value that does not fit is a `StraitError` of code `strait.invalid_input` |
| `straitError(code, message)` | `new StraitError({ code, message })` |
| `detachedRunContext` | `testJob` of `@strait/ts/testing` |
| `createRunContextFromClient` | gone; the handler gets its `ctx` |
| `createPipelineRequest` | `registerPipeline`, or `createPipelineRequest` of `@strait/ts/effect` |
| `resolveCodeVersion` | `resolveCodeVersion` of `@strait/ts/node` |

A job whose `input` had a wrapper sent no JSON Schema of it. Without the wrapper it does. When neither your app nor its host sets a code version, that version is a hash of the definitions and changes with it: see `docs/schema-adapters.md`.
