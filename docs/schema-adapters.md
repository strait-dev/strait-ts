# Schema adapters

The SDK takes any schema library that implements
[Standard Schema](https://standardschema.dev): Zod, Valibot, ArkType and Effect
Schema. The JSON Schema it sends (for registration, and for the catalog of
typed tools) comes through
[Standard JSON Schema](https://standardschema.dev/json-schema), which Zod 4.2+,
ArkType and Effect 4's `Schema` implement. Valibot gives one when the schema is
wrapped with `toStandardJsonSchema` from `@valibot/to-json-schema`.

Every adapter has the `SchemaAdapter<T>` shape:

```ts
type SchemaAdapter<T> = {
  readonly kind: string;
  readonly parse: (input: unknown) => Promise<T>;
  readonly toJsonSchema?: () => Readonly<Record<string, unknown>> | undefined;
};
```

## Built-in adapters

```ts
import { customSchema, effectSchema, standardSchema, valibotSchema, zodSchema } from "@strait/ts";

zodSchema(z.object({ topic: z.string() }))            // Zod
effectSchema(Schema.Struct({ topic: Schema.String }))  // Effect Schema
valibotSchema(toStandardJsonSchema(v.object({ topic: v.string() }))) // Valibot
standardSchema(type({ topic: "string" }))             // any Standard Schema, here ArkType
customSchema((input) => /* return T or throw */)      // hand-rolled
```

A failed check rejects with `StandardSchemaValidationError`, whose `issues`
hold each problem with the path of its field. `customSchema` and a Zod-like
object with only `parse` reject with the error their own `parse` throws.

`toJsonSchema()` gives the JSON Schema (draft 2020-12) of the input, or
`undefined` when the library does not implement Standard JSON Schema.
`effectSchema(schema, { toJsonSchema })` and `customSchema(parse, { toJsonSchema })`
take one of your own.

## Auto-detection

Any Standard Schema v1 object is wrapped for you: pass it to
`defineJob({ schema })` directly.

```ts
import { z } from "zod";

defineJob({
  schema: z.object({ topic: z.string() }), // auto-detected
  run: (payload) => { /* payload.topic: string */ },
});
```

## Typed tools

`defineTool` from `@strait/ts/worker` takes the same libraries for its input
and output; see [`docs/worker.md`](./worker.md#typed-tools).

## How it's resolved

`resolveSchema()` in `src/authoring/utils.ts`:

1. If the value has `kind` + `parse`, it is a `SchemaAdapter`.
2. Else if it has `~standard` with `version: 1`, it is wrapped with `standardSchema()`.
3. Else it throws, naming the adapters it accepts.
