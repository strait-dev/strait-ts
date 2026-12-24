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
import type { AnySchema, Handled, Readable, Sent } from "../definition/carried";
import type {
  CodeResult,
  JsonType,
  OrPromise,
  OutputType,
  Returned,
} from "../definition/output";
import type {
  BatchWindow,
  HandlerInput,
  OneWindow,
  StartsWith,
} from "../definition/settings";
import type { Duration } from "../duration";
import { RunningCode } from "../running-code";
import type { AnyDeclaredError } from "../workflow/authoring/declared";
import { toPromiseContext } from "./bridge";
import { HandlerFailed, makeJob } from "./job";
import type { RunContext } from "./promise";
import { serveCall } from "./serve-call";
import type { Job, JobDefinition } from "./types";

/**
 * Defines a job. Its `slug` is its slug in Strait. The input is checked against `input` before the handler runs; the
 * value the handler gives is the result of the run, checked against `output` when the job has one. Give the job to
 * `serve()` or `createWorker()`, and to `step.invoke` and `ctx.spawn`, which take its input and give its output typed.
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
export const defineJob = <
  const Slug extends string,
  In extends AnySchema,
  R extends CodeResult,
  Out extends AnySchema | undefined = undefined,
  const Errors extends readonly AnyDeclaredError[] = readonly [],
  const Debounce extends Duration | undefined = undefined,
  const Batch extends BatchWindow | undefined = undefined,
>(
  options: JobDefinition<Slug, In, Out, Errors, Debounce, Batch> &
    OneWindow<Debounce, Batch> & {
      readonly output?: Out & Readable<Out>;
    },
  handler: (
    input: HandlerInput<Handled<In>, Batch>,
    ctx: RunContext<Sent<In>>
  ) => OrPromise<R, Returned<Out>>
): Job<
  Slug,
  Sent<In>,
  OutputType<R, Out>,
  Errors,
  JsonType<R, Out>,
  StartsWith<Debounce, Batch>
> =>
  makeJob(
    options,
    (input, ctx) =>
      Effect.flatMap(RunningCode, (running) =>
        Effect.tryPromise({
          try: (signal) => {
            const code = new Promise<unknown>((resolve) =>
              resolve(
                handler(
                  input as HandlerInput<Handled<In>, Batch>,
                  toPromiseContext(ctx, signal)
                )
              )
            );
            // This effect ends when it is interrupted. The code of the handler may go on.
            running.track(code);
            return code;
          },
          catch: (cause) => new HandlerFailed({ cause }),
        })
      ),
    serveCall
  );
