/**
 * `defineJob` with an async handler. `defineEffectJob` (`./define-effect`) is its Effect flavor, on the same runtime.
 * A job they make is a `ServeJob` and a
 * `WorkerJob`: `serve()` checks its input with `job.input`, `createWorker()` with `job.schema`, and both call
 * `job.run`, which runs the handler as `runJob` does: on the run API of the worker's context, or on one built from
 * the run token of the call.
 *
 * @module
 */
import { Effect } from "effect";
import { toPromiseContext } from "./bridge";
import { HandlerFailed, makeJob } from "./job";
import type { RunContext } from "./promise";
import { serveCall } from "./serve-call";
import type { Job, JobDefinition } from "./types";

/**
 * Defines a job. Its `slug` is its slug in Strait, as a workflow's `name` is. The input is checked against `input`
 * before the handler runs; the value the handler gives is the result of the run. Give the job to `serve()` or
 * `createWorker()`.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import { defineJob } from "@strait/ts";
 * import { serve } from "@strait/ts/serve";
 *
 * export const chargeOrder = defineJob(
 *   { slug: "charge-order", input: Schema.Struct({ orderId: Schema.String }) },
 *   async (input, ctx) => {
 *     ctx.log.info(`charging ${input.orderId}`);
 *     return { charged: true };
 *   },
 * );
 *
 * export const POST = serve({ jobs: [chargeOrder] });
 * ```
 */
export const defineJob = <I, O>(
  definition: JobDefinition<I, O>,
  handler: (input: I, ctx: RunContext) => Promise<O> | O
): Job<I, O> =>
  makeJob<I, O>(
    definition,
    (input, ctx) =>
      Effect.tryPromise({
        try: (signal) =>
          new Promise<O>((resolve) =>
            resolve(handler(input, toPromiseContext(ctx, signal)))
          ),
        catch: (cause) => new HandlerFailed({ cause }),
      }),
    serveCall
  );
