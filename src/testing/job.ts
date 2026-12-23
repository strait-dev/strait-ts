/**
 * `testJob`: one attempt of a job on an in-memory run API, with no server and no key.
 *
 * @module
 */
import { Cause, Effect, Exit, Result } from "effect";
import { RunId } from "../client/ids";
import type { ErrorOf, InputOf, OutputJsonOf } from "../definition/carried";
import type { JobOutcome } from "../job/job";
import { runJob } from "../job/job";
import { makeMemoryRunApi } from "../job/run-api";
import type { AnyJob, RunMeta } from "../job/types";
import { jsonOutput } from "../json-output";
import { declaredErrorOf } from "../serve/protocol";
import type { AnyWorkflow } from "../workflow/authoring/types";
import type { WorkflowError } from "../workflow/authoring/workflow-error";
import { testErrorOf } from "./failure";
import type { TestJobCall, TestJobOptions, TestJobResult } from "./types";

/** The input of a job as its caller sends it, or the mistake of a workflow in its place. */
type TestInput<J extends AnyJob | AnyWorkflow> = J extends AnyWorkflow
  ? "this is a workflow: test it with testWorkflow"
  : InputOf<J>;

/**
 * Runs one attempt of a job as `serve()` or a worker would, against Strait in memory: the input is checked by the
 * job's schema, the handler runs with a run context, and the output is checked. It needs no server and no key.
 * The result says how the attempt ended and every call the job made to Strait (log lines, progress, checkpoints,
 * run data, job memory, spawns).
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
      const memory = yield* makeMemoryRunApi();
      const exit = yield* Effect.exit(
        runJob(job as AnyJob, input, memory.api, metaOf(options))
      );
      const calls = yield* memory.calls;
      if (Exit.isFailure(exit)) {
        const error = Cause.squash(exit.cause);
        return {
          status: "failed",
          error: {
            message: error instanceof Error ? error.message : String(error),
            retryable: false,
          },
          calls,
        } satisfies TestJobResult<OutputJsonOf<J>, ErrorOf<J>>;
      }
      return yield* resultOf<OutputJsonOf<J>, ErrorOf<J>>(
        job as AnyJob,
        exit.value,
        calls
      );
    })
  );

/** The run of the attempt, as Strait would give it. */
const metaOf = (options: TestJobOptions): RunMeta => ({
  runId: RunId("run_test"),
  attempt: options.attempt ?? 1,
  deadline: options.deadline,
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
  calls: readonly TestJobCall[]
): Effect.Effect<TestJobResult<O, Failure>> => {
  if (outcome.kind === "completed") {
    return Effect.succeed({
      status: "completed",
      output: outcome.output as O,
      calls,
    });
  }
  if (outcome.kind === "aborted") {
    return Effect.succeed({
      status: "failed",
      error: { message: outcome.reason.message, retryable: true },
      calls,
    });
  }
  const declared = declaredErrorOf(outcome.cause);
  if (declared === undefined) {
    return Effect.succeed({
      status: "failed",
      error: { message: outcome.error, retryable: outcome.retryable },
      calls,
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
      calls,
    }))
  );
};
