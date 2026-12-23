/**
 * `testJob`: one attempt of a job on an in-memory run API, with no server and no key.
 *
 * @module
 */
import { Cause, Clock, DateTime, Effect, Exit, Result } from "effect";
import { RunId } from "../client/ids";
import type { ErrorOf, OutputJsonOf } from "../definition/carried";
import type { JobOutcome } from "../job/job";
import { runJob } from "../job/job";
import { makeMemoryRunApi } from "../job/run-api";
import type { AnyJob, RunMeta } from "../job/types";
import { jsonOutput, notJsonText } from "../json-output";
import { pastDeadline } from "../past-deadline";
import { declaredErrorOf } from "../serve/protocol";
import type { AnyWorkflow } from "../workflow/authoring/types";
import type { WorkflowError } from "../workflow/authoring/workflow-error";
import { aborted, CANCELED, sentInput, timeoutMs } from "./call-options";
import { testErrorOf } from "./failure";
import { recordOf, testApiOf } from "./run-record";
import type {
  TestInput,
  TestJobOptions,
  TestJobRecord,
  TestJobResult,
} from "./types";

/**
 * Runs one attempt of a job as `serve()` or a worker would, against Strait in memory: the input is checked by the
 * job's schema, the handler runs with a run context, and the output is checked. It needs no server and no key.
 * The result says how the attempt ended and what the job asked of Strait: its log lines, streamed text, run data, job
 * memory, child runs and every other call.
 *
 * @example
 * ```ts
 * import { expect, test } from "bun:test";
 * import { testJob } from "@strait/ts/testing";
 * import { sendEmail } from "./jobs";
 *
 * test("sends the email", async () => {
 *   const result = await testJob(sendEmail, { to: "ada@example.com" });
 *   expect(result).toMatchObject({ status: "completed", output: { sent: "ada@example.com" } });
 * });
 * ```
 */
export const testJob = <J extends AnyJob | AnyWorkflow>(
  job: J,
  input: TestInput<J>,
  options: TestJobOptions = {}
): Promise<TestJobResult<OutputJsonOf<J>, ErrorOf<J>>> =>
  Effect.runPromise(
    Effect.gen(function* () {
      const memory = yield* makeMemoryRunApi({
        data: options.data,
        memory: options.memory,
      });
      const budget = yield* timeoutMs(options.timeout);
      const sent = yield* sentInput(job.slug, input);
      const now = yield* Clock.currentTimeMillis;
      const run = runJob(
        job as AnyJob,
        sent ?? null,
        testApiOf(memory),
        metaOf(options, budget === undefined ? undefined : now + budget)
      ).pipe(Effect.exit);
      const exit = yield* Effect.raceFirst(
        aborted(options.signal),
        budget === undefined
          ? run
          : run.pipe(
              Effect.timeoutOrElse({
                duration: budget,
                orElse: () => Effect.succeed({ late: budget } as const),
              })
            )
      );
      const record = yield* recordOf(memory);
      if (exit === "canceled") {
        return { ...CANCELED, ...record };
      }
      if ("late" in exit) {
        return failedWith(pastDeadline(exit.late, "job"), true, record);
      }
      if (Exit.isFailure(exit)) {
        const error = Cause.squash(exit.cause);
        return failedWith(
          error instanceof Error ? error.message : String(error),
          false,
          record
        );
      }
      return yield* resultOf<OutputJsonOf<J>, ErrorOf<J>>(
        job as AnyJob,
        exit.value,
        record
      );
    })
  );

/** A failure that no definition declares. */
const failedWith = (
  message: string,
  retryable: boolean,
  record: TestJobRecord
) => ({ status: "failed", error: { message, retryable }, ...record }) as const;

/** The run of the attempt, as Strait would give it. */
const metaOf = (
  options: TestJobOptions,
  endsAt: number | undefined
): RunMeta => ({
  runId: RunId("run_test"),
  attempt: options.attempt ?? 1,
  deadline:
    options.deadline ??
    (endsAt === undefined
      ? undefined
      : DateTime.toDateUtc(DateTime.makeUnsafe(endsAt))),
  idempotencyKey: options.idempotencyKey ?? "ik_test",
  ...(options.lastCheckpoint === undefined
    ? {}
    : { lastCheckpoint: options.lastCheckpoint }),
  ...(options.secrets === undefined ? {} : { secrets: options.secrets }),
});

/**
 * How the attempt ended, as `serve()` would answer it: a declared error keeps its type, data and retry. Its data goes
 * through JSON and the schema of its class, as a reader of the run gets it.
 */
const resultOf = <O, Failure extends WorkflowError>(
  job: AnyJob,
  outcome: JobOutcome,
  record: TestJobRecord
): Effect.Effect<TestJobResult<O, Failure>> => {
  if (outcome.kind === "completed") {
    const sent = jsonOutput(outcome.output);
    return Effect.succeed(
      Result.isSuccess(sent)
        ? {
            status: "completed",
            output: (sent.success ?? null) as O,
            ...record,
          }
        : {
            status: "failed",
            error: {
              type: "strait.not_json",
              message: notJsonText("job", sent.failure),
              retry: false,
              retryable: false,
            },
            ...record,
          }
    );
  }
  if (outcome.kind === "aborted") {
    return Effect.succeed({
      status: "failed",
      error: { message: outcome.reason.message, retryable: true },
      ...record,
    });
  }
  const declared = declaredErrorOf(outcome.cause);
  if (declared === undefined) {
    return Effect.succeed({
      status: "failed",
      error: { message: outcome.error, retryable: outcome.retryable },
      ...record,
    });
  }
  const json = jsonOutput(declared.data);
  return testErrorOf<Failure>(
    {
      type: declared.type,
      message: declared.message ?? outcome.error,
      ...(Result.isSuccess(json) && json.success !== undefined
        ? { data: json.success }
        : {}),
      ...(declared.retry === undefined ? {} : { retry: declared.retry }),
    },
    job.errors
  ).pipe(
    Effect.map((error) => ({
      status: "failed",
      // A declared error says itself whether Strait tries the run again, as serve() answers it.
      error: { ...error, retryable: declared.retry ?? outcome.retryable },
      ...record,
    }))
  );
};
