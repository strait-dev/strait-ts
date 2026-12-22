/**
 * One job call on a worker: check the signature, read the payload (inline or by reference), check it
 * against the job's schema, run the handler within the call's deadline, and turn what happened into
 * the `task_result` of protocol 1.0. It never fails: every failure is a result.
 *
 * @module
 */
import type { MessageInitShape } from "@bufbuild/protobuf";
import { timestampDate } from "@bufbuild/protobuf/wkt";
import {
  Clock,
  Duration,
  Effect,
  Option,
  Redacted,
  Result,
  Schema,
} from "effect";

import type { RunContext } from "../job/promise";
import { declaredErrorOf as serveDeclaredErrorOf } from "../serve/protocol";
import { RunningCode } from "../running-code";
import type { AnyTool, ToolContext } from "../tools/define";
import { checkValue, problemsText } from "../tools/schema";
import type {
  TaskAssignment,
  TaskResultSchema,
} from "./_generated/worker/v1/worker_pb";
import { FailureReason } from "./_generated/worker/v1/worker_pb";
import { Limits, truncateText } from "./protocol";
import { verifyAssignment } from "./signature";
import type { ValueError } from "./values";
import { WorkerValues } from "./values";

/** A `task_result` before it is a message. */
export type TaskResultInit = MessageInitShape<typeof TaskResultSchema>;

/**
 * The key under which a thrown error carries its declared form: the one `serve()` reads, so a job
 * declares an error the same way on a worker and over HTTP.
 */
export { DeclaredErrorTypeId } from "../serve/protocol";

const DeclaredErrorInfo = Schema.Struct({
  type: Schema.String,
  message: Schema.String,
  retry: Schema.optional(Schema.Boolean),
  retryAfterMs: Schema.optional(Schema.Finite),
  data: Schema.optional(Schema.Json),
});

/** The declared form of an error: its type, message, retry choice and data. */
export type DeclaredErrorInfo = typeof DeclaredErrorInfo.Type;

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const decodeDeclared = Schema.decodeUnknownOption(DeclaredErrorInfo);

/** Reads the declared form of a thrown value, if it has one; a declared error without a message takes the thrown one's. */
export const declaredErrorOf = (
  error: unknown
): Option.Option<DeclaredErrorInfo> => {
  const declared = serveDeclaredErrorOf(error);
  return declared === undefined
    ? Option.none()
    : decodeDeclared({
        ...declared,
        message: declared.message ?? messageOf(error),
      });
};

/**
 * What a job handler gets besides its input: the run API and the call.
 *
 * @example
 * ```ts
 * import { defineJob } from "@strait/ts";
 * import type { WorkerRunContext } from "@strait/ts/worker";
 *
 * const charge = async (input: { orderId: string }, ctx: WorkerRunContext) =>
 *   fetch("https://pay.example/charge", { method: "POST", headers: { "Idempotency-Key": ctx.idempotencyKey } });
 * ```
 */
export type WorkerRunContext = RunContext & {
  /** The same on every attempt of the run, so the handler can dedupe its effects. */
  readonly idempotencyKey: string;
  /** The call; a later attempt of the run has another one. */
  readonly assignmentId: string;
  /** When the attempt ends, if the gateway said. */
  readonly deadline: Date | undefined;
};

/**
 * A job a worker runs. Any job of `defineJob` is one; `schema` checks the input before `run`.
 *
 * @example
 * ```ts
 * import type { WorkerJob } from "@strait/ts/worker"
 *
 * const sendReceipt: WorkerJob = {
 *   slug: "send-receipt",
 *   run: async (input: { orderId: string }, ctx) => ({ sent: input.orderId, key: ctx.idempotencyKey }),
 * }
 * ```
 */
export interface WorkerJob {
  // `never` takes a handler of any input type: the schema decides what reaches it.
  readonly run?: ((input: never, ctx: WorkerRunContext) => unknown) | undefined;
  readonly schema?:
    | { readonly parse: (input: unknown) => Promise<unknown> }
    | undefined;
  readonly slug: string;
}

/** What a job call needs from the worker. */
export interface JobCallDeps {
  readonly jobs: ReadonlyMap<string, WorkerJob>;
  /** Builds the run API of a call; the run API module owns `RunContext`. */
  readonly runContext: (
    assignment: TaskAssignment,
    signal: AbortSignal
  ) => RunContext;
  readonly secrets: readonly Redacted.Redacted<string>[];
  /** The typed tools, by name. A call whose job slug is a tool's name runs the tool. */
  readonly tools: ReadonlyMap<string, AnyTool>;
}

/** Why a call failed, before it is a `task_result`. */
export class CallFailed extends Schema.TaggedError<
  CallFailed,
  { readonly brand: unique symbol }
>()("CallFailed", {
  message: Schema.String,
  /** False when another attempt cannot help. */
  retry: Schema.Boolean,
  declared: Schema.optional(DeclaredErrorInfo),
}) {}

const failed = (message: string, retry: boolean): CallFailed =>
  CallFailed.make({ message, retry });

const failedDeclared = (info: DeclaredErrorInfo): CallFailed =>
  CallFailed.make({
    message: info.message,
    retry: info.retry ?? true,
    declared: info,
  });

/** A value error as a declared error of the workflow protocol's types. */
export const failedValue = (error: ValueError): CallFailed =>
  failedDeclared({
    type: error.type,
    message: error.message,
    retry: error.type !== "strait.value_too_large",
  });

const failedThrown = (error: unknown): CallFailed =>
  Option.match(declaredErrorOf(error), {
    onSome: failedDeclared,
    onNone: () => failed(messageOf(error), true),
  });

const ENCODER = new TextEncoder();
const DECODER = new TextDecoder();
const JsonText = Schema.fromJsonString(Schema.Json);
const decodeJson = Schema.decodeUnknownEffect(JsonText);
const encodeJson = Schema.encodeUnknownEffect(JsonText);

/** The fields of a failed `task_result`. */
export const failureFields = Effect.fn("failureFields")(function* (
  failure: CallFailed
) {
  const message = truncateText(failure.message, Limits.errorMessageBytes);
  const fields: Pick<
    TaskResultInit,
    "errorMessage" | "failureReason" | "declaredError"
  > = {
    errorMessage: message,
    failureReason: failure.retry
      ? FailureReason.JOB_ERROR
      : FailureReason.NON_RETRYABLE,
  };
  const { declared } = failure;
  if (declared === undefined) {
    return fields;
  }
  const data =
    declared.data === undefined
      ? undefined
      : yield* encodeJson(declared.data).pipe(Effect.option);
  return {
    ...fields,
    declaredError: {
      type: declared.type,
      message,
      retry: failure.retry,
      retryAfterMs: BigInt(Math.max(0, Math.round(declared.retryAfterMs ?? 0))),
      ...(data === undefined || Option.isNone(data)
        ? {}
        : { dataJson: ENCODER.encode(data.value) }),
    },
  };
});

/** The time a call may take, from its deadline and its timeout; none when neither is set. */
export const callBudgetMs = (
  assignment: TaskAssignment,
  nowMs: number
): number | undefined => {
  const candidates: number[] = [];
  if (assignment.deadline) {
    candidates.push(timestampDate(assignment.deadline).getTime() - nowMs);
  }
  if (assignment.timeoutMs > 0n) {
    candidates.push(Number(assignment.timeoutMs));
  } else if (assignment.timeoutSecs > 0) {
    candidates.push(assignment.timeoutSecs * 1000);
  }
  return candidates.length === 0
    ? undefined
    : Math.max(0, Math.min(...candidates));
};

/** The run of a call, for the values it reads and writes. */
const runAccess = (assignment: TaskAssignment) => ({
  runId: assignment.runId,
  runToken: Redacted.make(assignment.runTokenJwt),
});

/** Reads the input of a call: the inline JSON, or the value its reference points to. */
const readInput = Effect.fn("readInput")(function* (
  assignment: TaskAssignment
) {
  const ref = assignment.payloadRef;
  const bytes =
    ref === undefined
      ? assignment.payloadJson
      : yield* WorkerValues.use((values) =>
          values.read(runAccess(assignment), ref)
        ).pipe(Effect.mapError(failedValue));
  if (bytes.length === 0) {
    return null;
  }
  return yield* decodeJson(DECODER.decode(bytes)).pipe(
    Effect.mapError(() =>
      failed(
        "The payload of the call is not JSON. Fix: trigger the run with a JSON payload",
        false
      )
    )
  );
});

/** Encodes an output: inline up to 1 MiB, uploaded by reference above it, refused above 10 MiB. */
const writeOutput = Effect.fn("writeOutput")(function* (
  assignment: TaskAssignment,
  output: unknown
) {
  const text = yield* encodeJson(output === undefined ? null : output).pipe(
    Effect.mapError(() =>
      failedDeclared({
        type: "strait.not_json",
        message:
          "The output of the job is not JSON. Fix: return plain objects, arrays, strings, finite numbers, booleans or null",
        retry: false,
      })
    )
  );
  const bytes = ENCODER.encode(text);
  if (bytes.length <= Limits.inlineOutputBytes) {
    return { outputJson: bytes };
  }
  if (bytes.length > Limits.valueBytes) {
    return yield* failedDeclared({
      type: "strait.value_too_large",
      message: `The output is ${bytes.length} bytes, over the limit of ${Limits.valueBytes} bytes. Fix: return a smaller output`,
      retry: false,
    });
  }
  const outputRef = yield* WorkerValues.use((values) =>
    values.write(runAccess(assignment), bytes)
  ).pipe(Effect.mapError(failedValue));
  return { outputRef };
});

const callJob = Effect.fn("callJob")(function* (
  assignment: TaskAssignment,
  deps: JobCallDeps,
  startedMs: number
) {
  yield* verifyAssignment(
    assignment,
    deps.secrets,
    Math.floor(startedMs / 1000)
  ).pipe(
    Effect.mapError((refusal) =>
      failed(
        `The signature of the call was refused (${refusal.code}). ${refusal.message} On a worker the secret is the signingSecret option or STRAIT_SIGNING_SECRET`,
        true
      )
    )
  );
  const tool = deps.tools.get(assignment.jobSlug);
  if (tool !== undefined) {
    return yield* callTool(assignment, tool, startedMs);
  }
  const job = deps.jobs.get(assignment.jobSlug);
  if (job?.run === undefined) {
    return yield* failed(
      `This worker has no handler for the job "${assignment.jobSlug}". Fix: pass the job to createWorker({ jobs })`,
      true
    );
  }
  const run = job.run as (input: unknown, ctx: WorkerRunContext) => unknown;
  const { schema } = job;
  const raw = yield* readInput(assignment);
  const input =
    schema === undefined
      ? raw
      : yield* Effect.tryPromise({
          try: () => schema.parse(raw),
          catch: (error) =>
            failed(
              `The input does not match the schema of the job "${assignment.jobSlug}": ${messageOf(error)}. Fix: trigger the run with an input that matches the schema`,
              false
            ),
        });
  const running = yield* RunningCode;
  const handler = Effect.tryPromise({
    try: (signal) => {
      const code = Promise.resolve(
        run(input, {
          ...deps.runContext(assignment, signal),
          idempotencyKey: assignment.idempotencyKey,
          assignmentId: assignment.assignmentId,
          deadline: assignment.deadline
            ? timestampDate(assignment.deadline)
            : undefined,
        })
      );
      running.track(code);
      return code;
    },
    catch: failedThrown,
  });
  const output = yield* within(
    handler,
    callBudgetMs(assignment, startedMs),
    "job"
  );
  return yield* writeOutput(assignment, output);
});

/** Runs a handler within its budget; past it, the handler's signal is aborted and the call fails. */
const within = <A>(
  handler: Effect.Effect<A, CallFailed>,
  budget: number | undefined,
  kind: "job" | "tool"
): Effect.Effect<A, CallFailed> =>
  budget === undefined
    ? handler
    : handler.pipe(
        Effect.timeoutOrElse({
          duration: Duration.millis(budget),
          orElse: () =>
            Effect.fail(
              failed(
                `The call passed its deadline or timeout after ${budget} ms, and its signal was aborted. Fix: make the ${kind} faster, or raise its timeout`,
                true
              )
            ),
        })
      );

/** The context of a tool call. */
const toolContext = (
  assignment: TaskAssignment,
  signal: AbortSignal
): ToolContext => ({
  runId: assignment.runId,
  assignmentId: assignment.assignmentId,
  attempt: assignment.attempt,
  idempotencyKey: assignment.idempotencyKey,
  deadline: assignment.deadline
    ? timestampDate(assignment.deadline)
    : undefined,
  signal,
});

/**
 * Runs one tool call: the input is checked before the function runs, and the output after it, so a
 * wrong output fails the call and no part of it is sent.
 */
const callTool = Effect.fn("callTool")(function* (
  assignment: TaskAssignment,
  tool: AnyTool,
  startedMs: number
) {
  const raw = yield* readInput(assignment);
  const input = yield* checkValue(tool.input, raw).pipe(
    Effect.mapError((problems) =>
      failed(
        `The input does not match the schema of the tool "${tool.name}": ${problemsText(problems)}. Fix: call the tool with an input that matches its schema`,
        false
      )
    )
  );
  const run = tool.run as (input: unknown, ctx: ToolContext) => unknown;
  const running = yield* RunningCode;
  const handler = Effect.tryPromise({
    try: (signal) => {
      const code = Promise.resolve(run(input, toolContext(assignment, signal)));
      running.track(code);
      return code;
    },
    catch: failedThrown,
  });
  const budgets = [callBudgetMs(assignment, startedMs), tool.timeoutMs].filter(
    (budget): budget is number => budget !== undefined
  );
  const output = yield* within(
    handler,
    budgets.length === 0 ? undefined : Math.min(...budgets),
    "tool"
  );
  yield* checkValue(tool.output, output).pipe(
    Effect.mapError((problems) =>
      failedDeclared({
        type: "strait.tool_output_invalid",
        message: `The output of the tool "${tool.name}" does not match its output schema: ${problemsText(problems)}. Fix: return a value that matches the output schema`,
        retry: false,
      })
    )
  );
  return yield* writeOutput(assignment, output);
});

/**
 * Runs one job call and gives its `task_result`. Interrupting it, as a cancel does, aborts the
 * handler's signal and gives no result.
 */
export const runJobCall = Effect.fn("runJobCall")(function* (
  assignment: TaskAssignment,
  deps: JobCallDeps
) {
  const startedMs = yield* Clock.currentTimeMillis;
  const outcome = yield* Effect.result(callJob(assignment, deps, startedMs));
  const endedMs = yield* Clock.currentTimeMillis;
  const base: TaskResultInit = {
    runId: assignment.runId,
    assignmentId: assignment.assignmentId,
    attempt: assignment.attempt,
    claimGeneration: assignment.claimGeneration,
    durationMs: BigInt(Math.max(0, endedMs - startedMs)),
  };
  const result: TaskResultInit = Result.isSuccess(outcome)
    ? { ...base, status: "success", ...outcome.success }
    : {
        ...base,
        status: "failed",
        ...(yield* failureFields(outcome.failure)),
      };
  return result;
});
