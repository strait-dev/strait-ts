import type { StraitClientLike } from "../authoring/create-run-context-from-client";
import { createRunContextFromClient } from "../authoring/create-run-context-from-client";
import type { RunContext } from "../authoring/job";
import type { SchemaAdapter } from "../authoring/types";
import { withSpan, type WorkerTracingHooks } from "./tracing";
import type {
  TaskAssignment,
  TaskResult,
  WorkerMessage,
  WorkerTransport,
} from "./types";

/**
 * Worker-side job definition. Mirrors `ServeJob` — any object returned
 * by `defineJob()` works. Hand-written jobs can supply the payload
 * type explicitly: `WorkerJob<{ sku: string }>`.
 *
 * @typeParam TPayload - Type of the parsed task payload after schema
 *   validation. Defaults to `unknown`.
 * @typeParam TOutput - Type returned by `run`. Defaults to `unknown`.
 */
export type WorkerJob<TPayload = unknown, TOutput = unknown> = {
  readonly slug: string;
  readonly run?: (
    payload: TPayload,
    ctx: RunContext
  ) => Promise<TOutput> | TOutput;
  readonly schema?: SchemaAdapter<TPayload>;
};

/**
 * Type-erased {@link WorkerJob} used as the array element type when
 * constructing a worker. Variance rules force `any` for heterogeneous
 * collections; the dispatcher validates each payload through `schema`
 * before invoking `run`.
 */
export type AnyWorkerJob = WorkerJob<any, any>;

/**
 * Per-task handle. Tracks the {@link AbortController} for cancellation
 * and the underlying promise so the worker can wait on drain.
 */
export type TaskHandle = {
  readonly runId: string;
  readonly controller: AbortController;
  readonly promise: Promise<void>;
};

const decodePayload = (payloadJson: Uint8Array): unknown => {
  if (payloadJson.length === 0) {
    return null;
  }
  return JSON.parse(new TextDecoder().decode(payloadJson));
};

const encodeOutput = (output: unknown): Uint8Array =>
  new TextEncoder().encode(JSON.stringify(output ?? null));

const buildResultMessage = (result: TaskResult): WorkerMessage => ({
  kind: "task_result",
  value: result,
});

/**
 * Builds the dispatcher closure for a worker. Each call to the returned
 * function processes one {@link TaskAssignment}: validates the payload,
 * constructs a JWT-scoped {@link RunContext}, runs the job handler, and
 * sends a {@link TaskResult} back through the transport.
 *
 * @param jobs - Job definitions indexed by slug.
 * @param clientFactory - Builds a per-run scoped Strait client from the
 *   assignment's `runTokenJwt`.
 * @param transport - The duplex worker stream used to push results.
 */
export const createDispatcher = (
  jobs: ReadonlyMap<string, AnyWorkerJob>,
  clientFactory: (runTokenJwt: string) => StraitClientLike,
  transport: WorkerTransport,
  tracing?: WorkerTracingHooks
): ((assignment: TaskAssignment) => TaskHandle) =>
  (assignment: TaskAssignment): TaskHandle => {
    const controller = new AbortController();
    const startedAt = Date.now();

    const promise = withSpan(
      tracing,
      "strait.worker.task",
      {
        "worker.run_id": assignment.runId,
        "worker.job_slug": assignment.jobSlug,
        "worker.queue": assignment.queue,
      },
      async () => {
        const job = jobs.get(assignment.jobSlug);
        if (!job?.run) {
          await transport.send(
            buildResultMessage({
              runId: assignment.runId,
              status: "failed",
              errorMessage: `no handler registered for job slug "${assignment.jobSlug}"`,
              durationMs: Date.now() - startedAt,
            })
          );
          return;
        }

        let payload: unknown;
        try {
          const decoded = decodePayload(assignment.payloadJson);
          payload = job.schema ? await job.schema.parse(decoded) : decoded;
        } catch (error) {
          await transport.send(
            buildResultMessage({
              runId: assignment.runId,
              status: "failed",
              errorMessage:
                error instanceof Error
                  ? `payload parse failed: ${error.message}`
                  : "payload parse failed",
              durationMs: Date.now() - startedAt,
            })
          );
          return;
        }

        const scopedClient = clientFactory(assignment.runTokenJwt);
        const ctx = createRunContextFromClient(
          scopedClient,
          assignment.runId,
          {
            attempt: 1,
            signal: controller.signal,
          }
        );

        try {
          const output = await job.run(payload, ctx);
          await transport.send(
            buildResultMessage({
              runId: assignment.runId,
              status: "success",
              outputJson: encodeOutput(output),
              durationMs: Date.now() - startedAt,
            })
          );
        } catch (error) {
          await transport.send(
            buildResultMessage({
              runId: assignment.runId,
              status: "failed",
              errorMessage:
                error instanceof Error ? error.message : String(error),
              durationMs: Date.now() - startedAt,
            })
          );
          throw error;
        }
      }
    ).then(
      () => undefined,
      () => undefined
    );

    return { runId: assignment.runId, controller, promise };
  };
