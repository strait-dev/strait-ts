/**
 * The Standard Schema interface (https://standardschema.dev, version 1), written out so the Promise entry names no
 * type of a schema library. Zod 3.24+, Valibot 1+, ArkType 2+ and Effect Schema (through
 * `Schema.toStandardSchemaV1`) fit it.
 *
 * @module
 */

/**
 * A path segment of an issue, when the library gives an object instead of a key.
 *
 * @example
 * ```ts
 * import type { StandardPathSegment } from "@strait/ts";
 *
 * const segment: StandardPathSegment = { key: "orderId" };
 * ```
 */
export interface StandardPathSegment {
  /** The key of the segment. */
  readonly key: PropertyKey;
}

/**
 * One problem a Standard Schema found.
 *
 * @example
 * ```ts
 * import type { StandardIssue } from "@strait/ts";
 *
 * const issue: StandardIssue = { message: "Expected a string", path: ["orderId"] };
 * ```
 */
export interface StandardIssue {
  /** What is wrong. */
  readonly message: string;
  /** Where, from the root of the value. */
  readonly path?: ReadonlyArray<PropertyKey | StandardPathSegment> | undefined;
}

/**
 * What the `validate` of a Standard Schema gives: the typed value, or the issues.
 *
 * @example
 * ```ts
 * import type { StandardResult } from "@strait/ts";
 *
 * const passed: StandardResult<string> = { value: "o_1" };
 * const failed: StandardResult<string> = { issues: [{ message: "Expected a string" }] };
 * ```
 */
export type StandardResult<Output> =
  | { readonly value: Output; readonly issues?: undefined }
  | { readonly issues: readonly StandardIssue[] };

/**
 * A Standard Schema (https://standardschema.dev, version 1): `~standard.validate` checks a value and gives a
 * {@link StandardResult}; `~standard.types` carries the input and output types.
 *
 * @example
 * ```ts
 * import { z } from "zod";
 * import type { StandardSchemaV1 } from "@strait/ts";
 *
 * const Order: StandardSchemaV1<unknown, { orderId: string }> = z.object({ orderId: z.string() });
 * ```
 */
export interface StandardSchemaV1<Input = unknown, Output = Input> {
  /** The properties of the standard. */
  readonly "~standard": {
    /** The version of the standard: 1. */
    readonly version: 1;
    /** The library that made the schema. */
    readonly vendor: string;
    /** Checks a value. */
    readonly validate: (
      value: unknown
    ) => StandardResult<Output> | Promise<StandardResult<Output>>;
    /** The types of the schema, for inference only. */
    readonly types?:
      | { readonly input: Input; readonly output: Output }
      | undefined;
  };
}
