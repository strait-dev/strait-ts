import { Schema } from "effect";
import { docsLink, ErrorType } from "./protocol/errors";
import { Limits } from "./protocol/limits";
import type { StepErrorBody } from "./protocol/wire";

/**
 * The error of a workflow step or run inside the core: a step whose last try failed, an invoke whose child failed, or
 * a rule of the protocol the code broke. `type` is the stable code: a type the code gave the error, or one of Strait's
 * (`strait.invalid_step`, `strait.not_json`, `strait.value_too_large`, ...). `step` is the key of the failed step
 * whose saved error this is. The Promise API gives the code a `WorkflowError` made from it.
 *
 * @internal
 */
export class WorkflowFailure extends Schema.TaggedError<
  WorkflowFailure,
  { readonly brand: unique symbol }
>()("WorkflowFailure", {
  type: Schema.optionalKey(Schema.String),
  message: Schema.String,
  data: Schema.optionalKey(Schema.Unknown),
  retry: Schema.optionalKey(Schema.Boolean),
  retryAfterMs: Schema.optionalKey(Schema.Number),
  reason: Schema.optionalKey(Schema.String),
  cut: Schema.optionalKey(Schema.Boolean),
  step: Schema.optionalKey(Schema.String),
  childRunId: Schema.optionalKey(Schema.String),
}) {}

/**
 * An error of the client, of one of Strait's types, never tried again. The message says what was wrong and how to
 * fix it, and links to the page of its type.
 *
 * @internal
 */
export const clientError = (type: string, message: string): WorkflowFailure =>
  new WorkflowFailure({
    type,
    message: `${message} See ${docsLink(type)}`,
    retry: false,
  });

/** Whether a value is a {@link WorkflowFailure}. @internal */
export const isWorkflowFailure: (value: unknown) => value is WorkflowFailure =
  Schema.is(WorkflowFailure);

/**
 * The error types the SDK gives that the protocol does not list: they are errors the code sees, never answers of
 * Strait.
 *
 * @internal
 */
export const SdkErrorType = {
  /** A step result that does not fit the schema of the step, on the first run or on a replay. */
  invalidResult: "strait.invalid_result",
  /** The input of a run that does not fit the input schema of its workflow: the run ends, never tried again. */
  invalidInput: "strait.invalid_input",
  /** The output of a run that does not fit the output schema of its workflow: the run ends, never tried again. */
  invalidOutput: "strait.invalid_output",
  /** The code of a workflow returned while a step still ran, or without asking for its result: never tried again. */
  stepNotAwaited: "strait.step_not_awaited",
} as const;

/** `strait.invalid_step`: a name, an argument or a use of the step API against the rules. @internal */
export const invalidStep = (message: string): WorkflowFailure =>
  clientError(ErrorType.invalidStep, message);

/** `strait.not_json`: a value that cannot become JSON. @internal */
export const notJson = (what: string, reason: string): WorkflowFailure =>
  clientError(
    ErrorType.notJson,
    `${what} cannot become JSON: ${reason}. Return plain data: objects, arrays, strings, finite numbers, booleans and null.`
  );

/** The error of a saved row, as the code sees it. @internal */
export const errorFromBody = (
  body: StepErrorBody | undefined,
  step: string,
  childRunId?: string | undefined
): WorkflowFailure =>
  new WorkflowFailure({
    message: body?.message ?? "the step failed",
    step,
    ...(body?.type === undefined ? {} : { type: body.type }),
    ...(body?.data === undefined ? {} : { data: body.data }),
    ...(body?.retry === undefined ? {} : { retry: body.retry }),
    ...(body?.retry_after_ms === undefined
      ? {}
      : { retryAfterMs: body.retry_after_ms }),
    ...(body?.reason === undefined ? {} : { reason: body.reason }),
    ...(body?.cut === undefined ? {} : { cut: body.cut }),
    ...(childRunId === undefined ? {} : { childRunId }),
  });

const utf8 = new TextEncoder();

const cutMessage = (message: string, room: number): string => {
  let out = "";
  let size = 0;
  for (const char of message) {
    const bytes = utf8.encode(char).length;
    if (size + bytes > room) {
      break;
    }
    out += char;
    size += bytes;
  }
  return out;
};

/**
 * The wire form of an error, within 64 KiB for `type`, `message` and `data` together: `data` goes first, then the
 * end of the message, and the error is marked `cut`.
 *
 * @internal
 */
export const cutError = (
  body: StepErrorBody,
  dataText: string | undefined
): StepErrorBody => {
  const typeSize = utf8.encode(body.type ?? "").length;
  const messageSize = utf8.encode(body.message).length;
  const dataSize = dataText === undefined ? 0 : utf8.encode(dataText).length;
  if (typeSize + messageSize + dataSize <= Limits.errorBytes) {
    return body;
  }
  const { data: _data, ...rest } = body;
  const room = Math.max(Limits.errorBytes - typeSize, 0);
  return {
    ...rest,
    message: messageSize > room ? cutMessage(body.message, room) : body.message,
    cut: true,
  };
};
