/**
 * The schemas a job takes for its input and output: an Effect Schema, any Standard Schema (Zod, Valibot, ArkType, ...)
 * or a {@link SchemaAdapter}. The types here name no Effect type, so the Promise entry can show them.
 *
 * @module
 */
import { Effect, Predicate, Schema } from "effect";
import type { StraitError } from "../client/errors";
import { straitError } from "../client/errors";

/**
 * A JSON Schema, as a plain object.
 *
 * @example
 * ```ts
 * import type { JsonSchemaLike } from "@strait/ts";
 *
 * const schema: JsonSchemaLike = { type: "object", properties: { orderId: { type: "string" } } };
 * ```
 */
export type JsonSchemaLike = Readonly<Record<string, unknown>>;

/**
 * A schema of your own: a function that checks a value and gives it typed, or throws.
 *
 * @example
 * ```ts
 * import type { SchemaAdapter } from "@strait/ts";
 *
 * const orderId: SchemaAdapter<string> = {
 *   kind: "custom",
 *   parse: async (input) => {
 *     if (typeof input !== "string") throw new Error("orderId must be a string");
 *     return input;
 *   },
 * };
 * ```
 */
export interface SchemaAdapter<A> {
  /** The family of the schema, for messages. */
  readonly kind: string;
  /** Checks a value and gives it typed. Throws or rejects when it does not match. */
  readonly parse: (input: unknown) => Promise<A>;
  /** The JSON Schema of the type, sent when the job is registered. */
  readonly toJsonSchema?: (() => JsonSchemaLike | undefined) | undefined;
}

/**
 * An Effect Schema, by its shape. Any `Schema` from `effect` without services fits.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import type { EffectSchemaLike } from "@strait/ts";
 *
 * const Order: EffectSchemaLike<{ readonly orderId: string }> = Schema.Struct({ orderId: Schema.String });
 * ```
 */
export interface EffectSchemaLike<A> {
  readonly ast: object;
  readonly DecodingServices: never;
  readonly Encoded: unknown;
  readonly EncodingServices: never;
  readonly Type: A;
}

/** One problem a Standard Schema found. */
export interface StandardIssue {
  readonly message: string;
  readonly path?:
    | ReadonlyArray<PropertyKey | { readonly key: PropertyKey }>
    | undefined;
}

/** What the `validate` of a Standard Schema gives. */
export type StandardResult<A> =
  | { readonly value: A; readonly issues?: undefined }
  | { readonly issues: readonly StandardIssue[] };

/**
 * A Standard Schema (https://standardschema.dev), by its shape: Zod 3.24+, Valibot 1+, ArkType 2+ and others fit.
 *
 * @example
 * ```ts
 * import { z } from "zod";
 * import type { StandardSchemaLike } from "@strait/ts";
 *
 * const Order: StandardSchemaLike<{ orderId: string }> = z.object({ orderId: z.string() });
 * ```
 */
export interface StandardSchemaLike<A> {
  readonly "~standard": {
    readonly version: 1;
    readonly vendor: string;
    readonly validate: (
      value: unknown
    ) => StandardResult<A> | Promise<StandardResult<A>>;
    readonly types?:
      | { readonly input: unknown; readonly output: A }
      | undefined;
  };
}

/**
 * Every schema a job takes: an Effect Schema, a Standard Schema or a {@link SchemaAdapter}.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import type { SchemaInput } from "@strait/ts";
 *
 * const input: SchemaInput<{ readonly orderId: string }> = Schema.Struct({ orderId: Schema.String });
 * ```
 */
export type SchemaInput<A> =
  EffectSchemaLike<A> | StandardSchemaLike<A> | SchemaAdapter<A>;

/**
 * The type a schema gives.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import type { SchemaType } from "@strait/ts";
 *
 * const Order = Schema.Struct({ orderId: Schema.String });
 * type Order = SchemaType<typeof Order>; // { readonly orderId: string }
 * ```
 */
export type SchemaType<S> =
  S extends EffectSchemaLike<infer A>
    ? A
    : S extends StandardSchemaLike<infer A>
      ? A
      : S extends SchemaAdapter<infer A>
        ? A
        : never;

const isStandard = (value: unknown): value is StandardSchemaLike<unknown> =>
  Predicate.hasProperty(value, "~standard") &&
  Predicate.hasProperty(value["~standard"], "validate") &&
  Predicate.isFunction(value["~standard"].validate);

const isAdapter = (value: unknown): value is SchemaAdapter<unknown> =>
  Predicate.hasProperty(value, "parse") &&
  Predicate.isFunction(value.parse) &&
  Predicate.hasProperty(value, "kind");

const issuePath = (issue: StandardIssue): string =>
  (issue.path ?? [])
    .map((part) => String(Predicate.isObject(part) ? part.key : part))
    .join(".");

const invalid = (what: string, label: string, field?: string) =>
  straitError(
    "strait.invalid_input",
    `The ${label} does not match its schema: ${what}`,
    {
      field,
    }
  );

const issuesError = (issues: readonly StandardIssue[], label: string) => {
  const [first] = issues;
  const field = first === undefined ? "" : issuePath(first);
  return invalid(
    issues
      .map((issue) => {
        const path = issuePath(issue);
        return path === "" ? issue.message : `${path}: ${issue.message}`;
      })
      .join("; "),
    label,
    field === "" ? undefined : field
  );
};

/**
 * Checks a value against a schema and gives it typed, or fails with `strait.invalid_input`.
 *
 * @example
 * ```ts
 * const order = yield* decodeWith(Order, raw, "input");
 * ```
 */
export const decodeWith = <A>(
  schema: SchemaInput<A>,
  value: unknown,
  label: string
): Effect.Effect<A, StraitError> => {
  if (Schema.isSchema(schema)) {
    const decoder = schema as unknown as Schema.Codec<A, unknown>;
    return Schema.decodeUnknownEffect(decoder)(value).pipe(
      Effect.mapError((error) => invalid(error.message, label))
    );
  }
  if (isStandard(schema)) {
    const standard = schema as StandardSchemaLike<A>;
    return Effect.tryPromise({
      try: () => Promise.resolve(standard["~standard"].validate(value)),
      catch: (cause) => invalid(String(cause), label),
    }).pipe(
      Effect.flatMap((result) =>
        result.issues === undefined
          ? Effect.succeed(result.value)
          : Effect.fail(issuesError(result.issues, label))
      )
    );
  }
  if (isAdapter(schema)) {
    const adapter = schema as SchemaAdapter<A>;
    return Effect.tryPromise({
      try: () => adapter.parse(value),
      catch: (cause) =>
        invalid(cause instanceof Error ? cause.message : String(cause), label),
    });
  }
  return Effect.fail(
    straitError(
      "strait.invalid_input",
      `The ${label} schema is not an Effect Schema, a Standard Schema or a SchemaAdapter`
    )
  );
};

/**
 * Turns a value of a schema into what is sent as JSON: an Effect Schema encodes it (a `Date` becomes its string), the
 * others send it as it is.
 *
 * @example
 * ```ts
 * const json = yield* encodeWith(Order, order, "output");
 * ```
 */
export const encodeWith = <A>(
  schema: SchemaInput<A> | undefined,
  value: A,
  label: string
): Effect.Effect<unknown, StraitError> => {
  if (schema !== undefined && Schema.isSchema(schema)) {
    const codec = schema as unknown as Schema.Codec<A, unknown>;
    return Schema.encodeUnknownEffect(codec)(value).pipe(
      Effect.mapError((error) => invalid(error.message, label))
    );
  }
  return Effect.succeed(value);
};

const adapterAsStandard = <A>(
  adapter: SchemaAdapter<A>
): StandardSchemaLike<A> => ({
  "~standard": {
    version: 1,
    vendor: adapter.kind,
    validate: (value) =>
      adapter.parse(value).then(
        (parsed): StandardResult<A> => ({ value: parsed }),
        (cause: unknown): StandardResult<A> => ({
          issues: [
            { message: cause instanceof Error ? cause.message : String(cause) },
          ],
        })
      ),
  },
});

/**
 * The schema as a Standard Schema, the form `serve()` checks an input with: an Effect Schema goes through
 * `Schema.toStandardSchemaV1`, a {@link SchemaAdapter} is wrapped, and a Standard Schema is kept.
 *
 * @example
 * ```ts
 * const standard = toStandardSchema(Schema.Struct({ orderId: Schema.String }));
 * ```
 */
export const toStandardSchema = <A>(
  schema: SchemaInput<A>
): StandardSchemaLike<A> => {
  if (Schema.isSchema(schema)) {
    return Schema.toStandardSchemaV1(
      schema as unknown as Schema.Codec<A, unknown>
    ) as unknown as StandardSchemaLike<A>;
  }
  if (isStandard(schema)) {
    return schema as StandardSchemaLike<A>;
  }
  return adapterAsStandard(schema as SchemaAdapter<A>);
};

/**
 * The schema as a {@link SchemaAdapter}, the form `createWorker()` checks an input with: an adapter is kept, and
 * any other schema is checked through {@link toStandardSchema}. A value that does not match rejects with a
 * `StraitError` of code `strait.invalid_input`.
 *
 * @example
 * ```ts
 * const adapter = toSchemaAdapter(Schema.Struct({ orderId: Schema.String }));
 * const order = await adapter.parse({ orderId: "o_1" });
 * ```
 */
export const toSchemaAdapter = <A>(
  schema: SchemaInput<A>
): SchemaAdapter<A> => {
  if (!(Schema.isSchema(schema) || isStandard(schema))) {
    return schema as SchemaAdapter<A>;
  }
  const standard = toStandardSchema<A>(schema);
  return {
    kind: Schema.isSchema(schema) ? "effect" : "standard",
    parse: (input) =>
      Promise.resolve(standard["~standard"].validate(input)).then(
        (result: StandardResult<A>): A => {
          if (result.issues !== undefined) {
            throw issuesError(result.issues, "input");
          }
          return result.value;
        }
      ),
  };
};
