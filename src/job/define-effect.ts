/**
 * `defineJob` of `@strait/ts/effect`: a job whose handler is an Effect. The job is the same kind of job as one of
 * `@strait/ts`.
 *
 * @module
 */
import { Effect } from "effect";
import type { EffectRunContext } from "./context";
import { HandlerFailed, makeJob } from "./job";
import { serveCall } from "./serve-call";
import type { Job, JobDefinition } from "./types";

/**
 * Defines a job whose handler is an Effect, with the run context of the attempt. It is `defineJob` of
 * `@strait/ts/effect`; the job is the same kind of job as one of `@strait/ts`. Its `slug` is its slug in Strait, as a
 * workflow's `name` is.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import { defineJob } from "@strait/ts/effect";
 *
 * export const chargeOrder = defineJob(
 *   { slug: "charge-order", input: Schema.Struct({ orderId: Schema.String }) },
 *   (input, ctx) => ctx.log.info(`charging ${input.orderId}`),
 * );
 * ```
 */
export const defineEffectJob = <I, O, E>(
  definition: JobDefinition<I, O>,
  handler: (input: I, ctx: EffectRunContext) => Effect.Effect<O, E>
): Job<I, O> =>
  makeJob(
    definition,
    (input, ctx) =>
      handler(input, ctx).pipe(
        Effect.mapError((cause) => new HandlerFailed({ cause }))
      ),
    serveCall
  );
