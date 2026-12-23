/**
 * The errors of the test engine as plain data: what the error of a run is to its reader, and what an error given for a
 * child run is to its parent.
 *
 * @module
 * @internal
 */
import { Effect, Result } from "effect";
import type { AnyDeclaredError } from "../workflow/authoring/declared";
import { errorForCode, failureOf } from "../workflow/authoring/declared";
import type { WorkflowError } from "../workflow/authoring/workflow-error";
import { isWorkflowFailure, WorkflowFailure } from "../workflow/errors";
import { ErrorType } from "../workflow/protocol/errors";
import { toJson } from "../workflow/protocol/json";
import type * as Wire from "../workflow/protocol/wire";
import { TestEngineErrorClass } from "./errors";
import type { TestError } from "./types";

/** The error of a run as it was sent, before anything is known of its data. */
interface SentError {
  readonly data?: unknown;
  readonly message: string;
  readonly retry?: boolean;
  readonly step?: string;
  readonly type?: string;
}

/**
 * The error of a run for its reader. The data of an error that `errors` declares is what its schema gives; the data of
 * any other one, or data that does not fit, is `undeclaredData`.
 */
export const testErrorOf = <Failure extends WorkflowError>(
  { data, ...sent }: SentError,
  errors: readonly AnyDeclaredError[]
): Effect.Effect<TestError<Failure>> =>
  errorForCode(
    new WorkflowFailure({
      message: sent.message,
      ...(sent.type === undefined ? {} : { type: sent.type }),
      ...(data === undefined ? {} : { data }),
    }),
    errors
  ).pipe(
    Effect.map((error) => {
      const declared = errors.some((known) => error instanceof known);
      const value = declared ? error.data : data;
      const field = declared ? "data" : "undeclaredData";
      // The class of the error is one of `errors`, whose instances are `Failure`.
      return {
        ...sent,
        ...(value === undefined ? {} : { [field]: value }),
      } as TestError<Failure>;
    })
  );

/** The error a test gives for a child run, read without its types. */
export interface GivenError {
  readonly data?: unknown;
  readonly message: string;
  readonly retry?: boolean | undefined;
  readonly type?: string | undefined;
}

const refused = (message: string) =>
  new TestEngineErrorClass({ code: "strait.test_invalid_error", message });

/** An error with these fields, made by its class. */
const instanceOf = (
  known: AnyDeclaredError,
  { data, message }: GivenError
): WorkflowError => {
  const make = known as unknown as new (
    ...args: readonly unknown[]
  ) => WorkflowError;
  const made = new make(data, message);
  // A class without data takes the message first, so it did not get it here.
  return made.message === message ? made : new make(message);
};

/** The error of a child run as Strait saves it in the row of its parent. */
export const childErrorOf = (
  child: {
    readonly errors: readonly AnyDeclaredError[];
    readonly slug: string;
  },
  error: GivenError
): Effect.Effect<Wire.StepErrorBody, TestEngineErrorClass> => {
  const { message, retry, type } = error;
  if (type === undefined || type.startsWith("strait.")) {
    return Effect.succeed({
      type: type ?? ErrorType.childFailed,
      message,
      ...(retry === undefined ? {} : { retry }),
    });
  }
  const known = child.errors.find((declared) => declared.type === type);
  if (known === undefined) {
    const types = child.errors.map((declared) => declared.type).join(", ");
    return Effect.fail(
      refused(
        `"${child.slug}" does not declare the error "${type}"${types === "" ? "" : `: it declares ${types}`}. Add the class to its errors, or give only a message for a failure that is not declared.`
      )
    );
  }
  return failureOf(instanceOf(known, error)).pipe(
    Effect.flatMap((failure) => {
      // Without a type, its data did not fit its schema, and the message says why.
      if (!isWorkflowFailure(failure) || failure.type === undefined) {
        return Effect.fail(
          refused(
            isWorkflowFailure(failure)
              ? failure.message
              : `The error "${type}" of "${child.slug}" cannot be sent`
          )
        );
      }
      return bodyOf(failure);
    })
  );
};

/** A declared error as the wire has it. */
const bodyOf = (
  failure: WorkflowFailure
): Effect.Effect<Wire.StepErrorBody, TestEngineErrorClass> => {
  const data = toJson(failure.data);
  if (Result.isFailure(data)) {
    return Effect.fail(
      new TestEngineErrorClass({
        code: "strait.test_not_json",
        message: `The data of the child's error is not JSON: ${data.failure}.`,
      })
    );
  }
  return Effect.succeed({
    message: failure.message,
    ...(failure.type === undefined ? {} : { type: failure.type }),
    ...(data.success === undefined ? {} : { data: data.success }),
    ...(failure.retry === undefined ? {} : { retry: failure.retry }),
  });
};
