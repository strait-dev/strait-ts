/**
 * Declared errors: the error classes of `defineError`, one class for both API flavors, and how a failure crosses the
 * edge between customer code and the core in each direction. It may extend `Error`, as `tsconfig.json` says.
 *
 * @module
 */
import { Effect, Result } from "effect";
import type { AnySchema } from "../../definition/carried";
import { keepThrown } from "../../log/thrown";
import type { DeclaredError } from "../../serve/protocol";
import { DeclaredErrorTypeId, declaredErrorOf } from "../../serve/protocol";
import { WorkflowFailure } from "../errors";
import { Thrown } from "../thrown";
import { dataToSend, isSchemaInput, validate } from "./schema";
import { publicError, WorkflowError, withOrigin } from "./workflow-error";

/**
 * The arguments of the constructor of a declared error: its data when it has a schema of data, then an optional
 * message.
 *
 * @example
 * ```ts
 * import type { DeclaredErrorArgs } from "@strait/ts";
 *
 * const args: DeclaredErrorArgs<{ code: string }> = [{ code: "fraud" }, "the card was declined"];
 * ```
 */
export type DeclaredErrorArgs<Data> = [Data] extends [undefined]
  ? [message?: string]
  : [data: Data, message?: string];

/**
 * An instance of a declared error: a {@link WorkflowError} whose `_tag` and `type` are the type of its class, with
 * typed data.
 *
 * @example
 * ```ts
 * import { defineError, type DeclaredErrorInstance } from "@strait/ts";
 *
 * const Timeout = defineError("timeout");
 * const error: DeclaredErrorInstance<"timeout", undefined> = new Timeout("too slow");
 * ```
 */
export interface DeclaredErrorInstance<Type extends string, Data>
  extends WorkflowError {
  readonly _tag: Type;
  readonly data: Data;
  readonly type: Type;
}

/**
 * The class `defineError` gives: `throw new CardDeclined(data)` in Promise code, `Effect.fail(new CardDeclined(data))`
 * and `Effect.catchTag("card_declined", ...)` in Effect code, and `instanceof` in both.
 *
 * @example
 * ```ts
 * import { defineError, type DeclaredErrorClass } from "@strait/ts";
 *
 * export const Timeout: DeclaredErrorClass<"timeout", undefined> = defineError("timeout");
 * ```
 */
export interface DeclaredErrorClass<Type extends string, Data> {
  /** Whether Strait may try the step or the run again after this error. `false` ends it. */
  readonly retry: boolean | undefined;
  /** The type of the error, and the `_tag` of its instances. */
  readonly type: Type;
  new (...args: DeclaredErrorArgs<Data>): DeclaredErrorInstance<Type, Data>;
}

/**
 * Any class of `defineError`, whatever its type and data.
 *
 * @example
 * ```ts
 * import { defineError, type AnyDeclaredError } from "@strait/ts";
 *
 * const errors: readonly AnyDeclaredError[] = [defineError("timeout"), defineError("card_declined")];
 * ```
 */
export interface AnyDeclaredError {
  readonly type: string;
  new (...args: never[]): WorkflowError;
}

/**
 * The options of `defineError`.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import type { DeclaredErrorOptions } from "@strait/ts";
 *
 * const options: DeclaredErrorOptions<{ readonly code: string }> = {
 *   data: Schema.Struct({ code: Schema.String }),
 *   retry: false,
 *   message: "the card was declined",
 * };
 * ```
 */
export interface DeclaredErrorOptions<Data> {
  /**
   * The schema of the data of the error: an Effect Schema or any Standard Schema. Data that does not fit it when the
   * error is thrown makes the error undeclared: it is sent with its message only, and Strait follows the retry policy.
   */
  readonly data?: AnySchema<Data>;
  /** The message when the code gives none. Left out, the type. */
  readonly message?: string;
  /** `false`: Strait does not try the step or the run again after this error. Left out, it follows the retry policy. */
  readonly retry?: boolean;
}

/** Whether a value is a list of classes of {@link defineError}, as the `errors` of a definition. @internal */
export const isErrorList = (
  list: unknown
): list is readonly AnyDeclaredError[] =>
  Array.isArray(list) &&
  list.every(
    (error: unknown) =>
      typeof error === "function" &&
      typeof (error as { readonly type?: unknown }).type === "string"
  );

const typePattern = /^[A-Za-z][A-Za-z0-9_.:-]*$/u;
const schemas = new WeakMap<object, AnySchema>();

/**
 * Declares a type of error of workflows and jobs: one class, with `_tag` equal to `type`, for both API flavors. Throw
 * it from a workflow, a step or a job: Strait records its type and data, and with `retry: false` does not try again.
 * List it in the `errors` of the workflow so that steps and parents get it back as this class.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import { defineError, defineWorkflow } from "@strait/ts";
 *
 * export const CardDeclined = defineError("card_declined", { data: Schema.Struct({ code: Schema.String }), retry: false });
 *
 * export const charge = defineWorkflow({ slug: "charge", errors: [CardDeclined] }, async (_input: unknown, step) => {
 *   const score = await step.run("score", () => 0.95);
 *   if (score > 0.9) {
 *     throw new CardDeclined({ code: "fraud" });
 *   }
 *   return score;
 * });
 * ```
 */
export const defineError = <const Type extends string, Data = undefined>(
  type: Type,
  options: DeclaredErrorOptions<Data> = {}
): DeclaredErrorClass<Type, Data> => {
  if (
    typeof type !== "string" ||
    type.length > 128 ||
    !typePattern.test(type) ||
    type.startsWith("strait.")
  ) {
    throw new WorkflowError(
      `The error type "${String(type)}" is not valid: a type has 1 to 128 characters, starts with a letter, then letters, digits or _ . : -, and does not start with "strait.", which belongs to Strait.`,
      { type: "strait.invalid_step", retry: false }
    );
  }
  if (options.data !== undefined && !isSchemaInput(options.data)) {
    throw new WorkflowError(
      `The data schema of the error type "${type}" is not a schema: give an Effect Schema or a Standard Schema (Zod, Valibot, ArkType, ...).`,
      { type: "strait.invalid_step", retry: false }
    );
  }
  const hasData = options.data !== undefined;
  const declared = class extends WorkflowError {
    static readonly type = type;
    static readonly retry = options.retry;
    override readonly name: string = type;
    readonly _tag = type;

    constructor(...args: unknown[]) {
      const message = hasData ? args[1] : args[0];
      super(typeof message === "string" ? message : (options.message ?? type), {
        type,
        data: hasData ? args[0] : undefined,
        retry: options.retry,
      });
    }

    /** The declared error as `serve()`, the worker and Strait read it. */
    get [DeclaredErrorTypeId](): DeclaredError {
      return {
        type,
        message: this.message,
        retry: this.retry,
        data: this.data,
      };
    }
  };
  if (options.data !== undefined) {
    schemas.set(declared, options.data as AnySchema);
  }
  return declared as unknown as DeclaredErrorClass<Type, Data>;
};

/** The schema of data of the class of a declared error, or of a class it extends. */
const schemaOf = (value: object): AnySchema | undefined => {
  let current: unknown = value.constructor;
  while (typeof current === "function") {
    const schema = schemas.get(current);
    if (schema !== undefined) {
      return schema;
    }
    current = Object.getPrototypeOf(current);
  }
};

const originOf = (thrown: unknown) =>
  thrown instanceof WorkflowError
    ? {
        ...(thrown.step === undefined ? {} : { step: thrown.step }),
        ...(thrown.childRunId === undefined
          ? {}
          : { childRunId: thrown.childRunId }),
      }
    : {};

/** The failure of a declared error: its type, data and retry, or undeclared when its data does not fit its schema. */
const declaredFailure = (
  thrown: object,
  declared: DeclaredError
): Effect.Effect<WorkflowFailure> =>
  Effect.gen(function* () {
    const message = declared.message ?? declared.type;
    const schema = schemaOf(thrown);
    let { data } = declared;
    if (schema !== undefined) {
      const checked = yield* dataToSend(schema, declared.data);
      if (Result.isFailure(checked)) {
        return new WorkflowFailure({
          message: `${message} (the data of the declared error "${declared.type}" does not fit its schema: ${checked.failure}; the error is sent as undeclared)`,
          ...originOf(thrown),
        });
      }
      data = checked.success;
    }
    return new WorkflowFailure({
      type: declared.type,
      message,
      ...(data === undefined ? {} : { data }),
      ...(declared.retry === undefined ? {} : { retry: declared.retry }),
      ...(declared.retryAfterMs === undefined
        ? {}
        : { retryAfterMs: declared.retryAfterMs }),
      ...originOf(thrown),
    });
  });

/**
 * What a job threw, as `serve()` and the worker send it: a declared error with the JSON side of its data. Data that does
 * not fit its schema makes the error undeclared, as in a workflow. Any other value is given as it is.
 *
 * @internal
 */
export const errorToSend = (thrown: unknown): Effect.Effect<unknown> => {
  const declared = declaredErrorOf(thrown);
  if (
    declared === undefined ||
    typeof thrown !== "object" ||
    thrown === null ||
    schemaOf(thrown) === undefined
  ) {
    return Effect.succeed(thrown);
  }
  return Effect.map(
    declaredFailure(thrown, declared),
    ({ data, message, type }) =>
      type === undefined
        ? new Error(message, { cause: thrown })
        : // The error itself, with its class, message and stack, and other data for the wire.
          Object.create(thrown, {
            [DeclaredErrorTypeId]: { value: { ...declared, data } },
          })
  );
};

/**
 * What the core gets for a value that customer code threw or failed with: a declared error with its type and data, a
 * workflow error as it was, or any other value as it is.
 *
 * @internal
 */
export const failureOf = (
  thrown: unknown
): Effect.Effect<WorkflowFailure | Thrown> => {
  const declared = declaredErrorOf(thrown);
  if (declared !== undefined && typeof thrown === "object" && thrown !== null) {
    return declaredFailure(thrown, declared).pipe(
      Effect.map((failure) => keepThrown(failure, thrown))
    );
  }
  if (thrown instanceof WorkflowError) {
    const failure = new WorkflowFailure({
      message: thrown.message,
      ...(thrown.type === undefined ? {} : { type: thrown.type }),
      ...(thrown.data === undefined ? {} : { data: thrown.data }),
      ...(thrown.retry === undefined ? {} : { retry: thrown.retry }),
      ...originOf(thrown),
    });
    return Effect.succeed(keepThrown(failure, thrown));
  }
  return Effect.succeed(new Thrown({ thrown }));
};

/**
 * The error the code gets for a failure of the core. A failure with the type of a declared error of `errors` whose
 * data fits its schema is that class, with the data the schema gives; any other is a {@link WorkflowError}.
 *
 * @internal
 */
export const errorForCode = (
  failure: WorkflowFailure,
  errors: readonly AnyDeclaredError[]
): Effect.Effect<WorkflowError> =>
  Effect.gen(function* () {
    const declared = errors.find((known) => known.type === failure.type);
    if (declared === undefined) {
      return publicError(failure);
    }
    const schema = schemas.get(declared);
    let data: unknown = failure.data;
    if (schema !== undefined) {
      const checked = yield* validate(schema, failure.data);
      if (Result.isFailure(checked)) {
        return publicError(failure);
      }
      data = checked.success;
    }
    const make = declared as unknown as new (
      ...args: unknown[]
    ) => WorkflowError;
    const error =
      schema === undefined
        ? new make(failure.message)
        : new make(data, failure.message);
    return withOrigin(error, failure.step, failure.childRunId);
  });
