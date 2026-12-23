/**
 * `testJob`: one attempt of a job on an in-memory run API, with no server and no key.
 *
 * @module
 */
import { Cause, Effect, Exit } from "effect";
import { RunId } from "../client/ids";
import type { InputOf, OutputJsonOf } from "../definition/carried";
import type { JobOutcome } from "../job/job";
import { runJob } from "../job/job";
import { makeMemoryRunApi } from "../job/run-api";
import type { AnyJob, RunMeta } from "../job/types";
import { declaredErrorOf } from "../serve/protocol";
import type { AnyWorkflow } from "../workflow/authoring/types";
import type { TestJobOptions, TestJobResult } from "./types";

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
): Promise<TestJobResult<OutputJsonOf<J>>> =>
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
        } satisfies TestJobResult<OutputJsonOf<J>>;
      }
      return resultOf<OutputJsonOf<J>>(exit.value, calls);
    })
  );

/** The run of the attempt, as Strait would give it. */
const metaOf = (options: TestJobOptions): RunMeta => ({
  runId: RunId("run_test"),
  attempt: options.attempt ?? 1,
  ...(options.lastCheckpoint === undefined
    ? {}
    : { lastCheckpoint: options.lastCheckpoint }),
  ...(options.secrets === undefined ? {} : { secrets: options.secrets }),
});

/** How the attempt ended, as `serve()` would answer it: a declared error keeps its type, data and retry. */
const resultOf = <O>(
  outcome: JobOutcome,
  calls: TestJobResult<O>["calls"]
): TestJobResult<O> => {
  if (outcome.kind === "completed") {
    return { status: "completed", output: outcome.output as O, calls };
  }
  if (outcome.kind === "aborted") {
    return {
      status: "failed",
      error: { message: outcome.reason.message, retryable: true },
      calls,
    };
  }
  const declared = declaredErrorOf(outcome.cause);
  return {
    status: "failed",
    error: {
      message: declared?.message ?? outcome.error,
      // A declared error says itself whether Strait tries the run again, as serve() answers it.
      retryable: declared?.retry ?? outcome.retryable,
      ...(declared === undefined ? {} : { type: declared.type }),
      ...(declared?.data === undefined ? {} : { data: declared.data }),
      ...(declared?.retry === undefined ? {} : { retry: declared.retry }),
    },
    calls,
  };
};
