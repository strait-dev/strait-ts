# Schema adapters

The SDK takes any schema library that implements
[Standard Schema](https://standardschema.dev): Zod, Valibot, ArkType and Effect
Schema. The JSON Schema it sends (for registration, and for the catalog of
typed tools) comes through
[Standard JSON Schema](https://standardschema.dev/json-schema), which Zod 4.2+,
ArkType and Effect 4's `Schema` implement. Valibot gives one when the schema is
wrapped with `toStandardJsonSchema` from `@valibot/to-json-schema`.

## Pass the schema itself

`defineJob`, `defineWorkflow`, `defineError`, `defineTool` and the `schema` of a step take the schema as it is:

```ts
import { defineJob } from "@strait/ts";
import { z } from "zod";

export const research = defineJob(
  { slug: "research", input: z.object({ topic: z.string() }) },
  async (input) => ({ topic: input.topic })
);
```

## A schema of your own

`customSchema` makes a schema from a function that returns the value or throws. Use it for a check by hand or for a
library without Standard Schema:

```ts
import { customSchema, defineJob } from "@strait/ts";

const Sku = customSchema((input) => {
  if (typeof input !== "string") throw new Error("a SKU is a string");
  return input;
});

export const sync = defineJob({ slug: "sync", input: Sku }, async (sku) => ({ sku }));
```

`customSchema(parse, { toJsonSchema })` and `effectSchema(schema, { toJsonSchema })` of `@strait/ts/effect` take a JSON
Schema of your own. It is sent for the input and the output of a workflow and for the output of a job. The `input` of a
job sends no JSON Schema when it is an adapter.

Both give a `SchemaAdapter`:

```ts
type SchemaAdapter<T> = {
  readonly kind: string;
  readonly parse: (input: unknown) => Promise<T>;
  readonly toJsonSchema?: () => Readonly<Record<string, unknown>> | undefined;
};
```

## Wrappers of earlier versions

0.8 has no `zodSchema`, `valibotSchema`, `standardSchema`, `isStandardSchema` and `StandardSchemaValidationError`.

| Before | Now |
| -- | -- |
| `zodSchema(schema)`, `valibotSchema(schema)`, `standardSchema(schema)` | `schema` |
| `zodSchema(schema)` of Zod before 3.24, or an object with only `parse` | `customSchema((input) => schema.parse(input))` |
| `await standardSchema(schema).parse(value)` | the `parse` of your library |
| `isStandardSchema(value)` | `"~standard" in value` |
| a `StandardSchemaValidationError` | the `StraitError` of code `strait.invalid_input` |

A job whose `input` had a wrapper sent no JSON Schema of it. Without the wrapper it does, so `register` updates the job
once. Does your app set no `codeVersion` and no `STRAIT_CODE_VERSION`, and does its host give no git commit? Then the
code version is a hash of the definitions, and it changes too: deploy it as you deploy any change of a definition.
`customSchema((input) => schema.parse(input))` keeps the old hash.

## Typed tools

`defineTool` from `@strait/ts` takes the same libraries for its input
and output; see [`docs/worker.md`](./worker.md#typed-tools).

## How it's resolved

`decodeWith()` in `src/job/schema.ts` checks the input of each run:

1. An Effect Schema is decoded with `Schema.decodeUnknownEffect`.
2. A value with `~standard` is a Standard Schema v1, checked with
   `~standard.validate`.
3. A value with `kind` and `parse` is a `SchemaAdapter`.

A value that does not match fails the run with `strait.invalid_input` and the
issues of the schema, and the run is not retried.
