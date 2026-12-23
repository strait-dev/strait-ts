/**
 * A call of a job or a tool as the gateway sends it to a worker, and its result as a test reads it.
 *
 * @module
 * @internal
 */
import { create } from "@bufbuild/protobuf";
import { timestampFromMs } from "@bufbuild/protobuf/wkt";
import { Clock, Effect, Layer, Schema } from "effect";
import type {
  TaskAssignment,
  TaskResult,
} from "../worker/_generated/worker/v1/worker_pb";
import {
  FailureReason,
  TaskAssignmentSchema,
  ValueRefSchema,
} from "../worker/_generated/worker/v1/worker_pb";
import { Limits } from "../worker/protocol";
import type { RunAccess } from "../worker/values";
import { ValueError, WorkerValues } from "../worker/values";
import type { AnyDeclaredError } from "../workflow/authoring/declared";
import type { WorkflowError } from "../workflow/authoring/workflow-error";
import type { Json } from "../workflow/protocol/json";
import { sentInput, timeoutMs } from "./call-options";
import type { TestEngineErrorClass } from "./errors";
import { testErrorOf } from "./failure";
import type { TestCallError, TestError, TestToolOptions } from "./types";

const ENCODER = new TextEncoder();
const DECODER = new TextDecoder();
const JsonText = Schema.fromJsonString(Schema.Unknown);
const encodeJson = Schema.encodeUnknownEffect(JsonText);
const decodeJson = Schema.decodeUnknownEffect(JsonText);

/** The large values of the runs of a test, by key. */
export type MemoryValues = Map<string, Uint8Array>;

const keep = (values: MemoryValues, bytes: Uint8Array) => {
  const uri = `values/v${values.size + 1}`;
  values.set(uri, bytes);
  return create(ValueRefSchema, {
    uri,
    sizeBytes: BigInt(bytes.length),
    sha256: new Uint8Array(32),
  });
};

/** {@link WorkerValues} in memory. */
export const memoryValues = (values: MemoryValues): Layer.Layer<WorkerValues> =>
  Layer.succeed(WorkerValues, {
    read: (_run: RunAccess, ref) => {
      const bytes = values.get(ref.uri);
      return bytes === undefined
        ? Effect.fail(
            ValueError.make({
              type: "strait.value_unavailable",
              message: `There is no value ${ref.uri}`,
            })
          )
        : Effect.succeed(bytes);
    },
    write: (_run: RunAccess, bytes) => Effect.sync(() => keep(values, bytes)),
  });

/** The bytes of an input: none for no input, which the job then sees as `null`. */
const bytesOf = (json: Json | undefined) =>
  json === undefined
    ? Effect.succeed(new Uint8Array())
    : Effect.orDie(
        Effect.map(encodeJson(json), (text) => ENCODER.encode(text))
      );

/** The assignment of a call. Its deadline counts from now, as the gateway counts it from when it sends the call. */
export const assignmentOf = Effect.fn("assignmentOf")(function* (call: {
  readonly input: unknown;
  readonly nth: number;
  readonly options: TestToolOptions;
  readonly slug: string;
  readonly values: MemoryValues;
}): Effect.fn.Return<TaskAssignment, TestEngineErrorClass> {
  const { nth, options, slug, values } = call;
  const budget = yield* timeoutMs(options.timeout);
  const bytes = yield* bytesOf(yield* sentInput(slug, call.input));
  const now = yield* Clock.currentTimeMillis;
  return create(TaskAssignmentSchema, {
    runId: nth === 1 ? "run_test" : `run_test_${nth}`,
    assignmentId: `assignment_${nth}`,
    jobSlug: slug,
    attempt: options.attempt ?? 1,
    idempotencyKey: options.idempotencyKey ?? "ik_test",
    runTokenJwt: "run-token-of-a-test",
    claimGeneration: 1n,
    ...(bytes.length > Limits.inlineOutputBytes
      ? { payloadRef: keep(values, bytes) }
      : { payloadJson: bytes }),
    ...(budget === undefined
      ? {}
      : {
          timeoutMs: BigInt(budget),
          deadline: timestampFromMs(now + budget),
        }),
  });
});

const jsonIn = (bytes: Uint8Array | undefined) =>
  bytes === undefined || bytes.length === 0
    ? Effect.succeed(undefined)
    : Effect.orDie(decodeJson(DECODER.decode(bytes)));

/** How a call that nobody canceled ended. */
type CallEnd<Output, Failure extends WorkflowError> =
  | { readonly status: "completed"; readonly output: Output }
  | { readonly status: "failed"; readonly error: TestCallError<Failure> };

/** How a call ended, from its `task_result`: the JSON of its output, or its error and whether Strait tries again. */
export const endOf = Effect.fn("endOf")(function* <
  Output,
  Failure extends WorkflowError,
>(
  result: TaskResult,
  errors: readonly AnyDeclaredError[],
  values: MemoryValues
): Effect.fn.Return<CallEnd<Output, Failure>> {
  if (result.status === "success") {
    const output = yield* jsonIn(
      result.outputRef === undefined
        ? result.outputJson
        : values.get(result.outputRef.uri)
    );
    return { status: "completed", output: output as Output };
  }
  const declared = result.declaredError;
  const data = yield* jsonIn(declared?.dataJson);
  const error: TestError<Failure> = yield* testErrorOf<Failure>(
    {
      message: declared?.message ?? result.errorMessage,
      ...(declared === undefined ? {} : { type: declared.type }),
      ...(data === undefined ? {} : { data }),
      ...(declared?.retry === undefined ? {} : { retry: declared.retry }),
    },
    errors
  );
  return {
    status: "failed",
    error: {
      ...error,
      retryable:
        declared?.retry ?? result.failureReason !== FailureReason.NON_RETRYABLE,
    },
  } as const;
});
