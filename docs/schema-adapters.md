# Schema adapters

The authoring DSL accepts any validation library through the
`SchemaAdapter<T>` interface:

```ts
type SchemaAdapter<T> = {
  readonly kind: string;
  readonly parse: (input: unknown) => T | Promise<T>;
  readonly toJSON: () => unknown; // JSON Schema for registration
};
```

## Built-in adapters

```ts
import { zodSchema, effectSchema, standardSchema, customSchema } from "@strait/ts";

zodSchema(z.object({ topic: z.string() }))       // Zod
effectSchema(Schema.Struct({ topic: Schema.String })) // Effect Schema
standardSchema(anyStandardSchemaV1)              // explicit Standard Schema
customSchema((input) => /* return T or throw */) // hand-rolled
```

## Auto-detection

Any object satisfying [Standard Schema v1](https://standardschema.dev) is
auto-wrapped — pass it directly to `defineJob({ schema })`. Tested with
Zod 3.24+, Valibot 1.0+, and ArkType 2.0+.

```ts
import { z } from "zod";
defineJob({
  schema: z.object({ topic: z.string() }), // auto-detected
  run: (payload) => { /* payload.topic: string */ },
});
```

## Authoring your own

```ts
const yamlSchema: SchemaAdapter<MyType> = {
  kind: "yaml",
  parse: (input) => parseYamlToMyType(input),
  toJSON: () => ({ /* JSON Schema for the dashboard */ }),
};
```

`toJSON()` runs at registration time — its output is stored on the
server and shown in the dashboard's payload editor.

## How it's resolved

`resolveSchema()` in `src/authoring/utils.ts`:

1. If the value has `kind` + `parse`, treat it as a `SchemaAdapter`.
2. Else if it has `~standard` with `version: 1`, wrap with `standardSchema()`.
3. Else throw — give us a richer error message than "schema is not a function".

This indirection means consumers never depend on Effect Schema unless
they want to.
