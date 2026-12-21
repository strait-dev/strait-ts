---
"@strait/ts": minor
---

Typed tools: `defineTool({ name, input, output, describe?, hiddenFields?, timeoutMs? }, fn)` from `@strait/ts/worker`
takes any Standard Schema library or an Effect `Schema`. `createWorker({ tools, codeVersion })` checks the catalog at
start with the gateway's rules (`tool_catalog_invalid`), sends it after `connected` with the input's JSON Schema from
Standard JSON Schema, checks each call's input before the function and its output after, and aborts at the tool's
timeout. The schema adapters now build on Standard Schema: `toJsonSchema()` comes through Standard JSON Schema,
`effectSchema` gives a JSON Schema by default, and `StandardSchemaValidationError` is a tagged error that keeps `issues`.
