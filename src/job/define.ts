/**
 * `defineJob` and `defineEffectJob`: the two flavors of a job, on one runtime. A job they make is a `ServeJob` and a
 * `WorkerJob`: `serve()` checks its input with `job.input`, `createWorker()` with `job.schema`, and both call
 * `job.run`, which runs the handler as `runJob` does: on the run API of the worker's context, or on one built from
 * the run token of the call.
 *
 * @module
 */
import { Config, Effect, Layer, Option } from "effect";
import { SecureRandom } from "effect/crypto";
import { FetchHttpClient } from "effect/http";
import { RunId } from "../client/ids";
import type { JobContext } from "../serve/job-call";
import type { EffectRunContext, RunMeta } from "./context";
import type { AnyJob, Job, JobDefinition } from "./job";
import { executeAttempt, HandlerFailed, makeJob } from "./job";
import type { RunContext } from "./promise";
import { attemptSourceOf, toPromiseContext } from "./promise";
import { makeHttpRunApi, makeMemoryRunApi } from "./run-api";

const DEFAULT_API_URL = "https://api.strait.dev";

/** The Strait API the run context calls: `STRAIT_API_URL`, then `STRAIT_BASE_URL`, then the hosted API. */
const apiUrlConfig = Config.String("STRAIT_API_URL").pipe(
  Config.orElse(() => Config.String("STRAIT_BASE_URL")),
  Config.option,
  Config.map(Option.getOrElse(() => DEFAULT_API_URL))
);

/** What `serve()` or `createWorker()` gives `job.run`. */
type CallContext = JobContext | RunContext;

const metaOf = (ctx: CallContext): RunMeta => ({
  runId: RunId(ctx.runId),
  attempt: ctx.attempt,
  secrets: ctx.secrets,
  previousError: ctx.previousError,
  lastCheckpoint: ctx.lastCheckpoint,
  lastCheckpointAt: ctx.lastCheckpointAt,
  trace: ctx.trace,
});

/**
 * The run API of a call of `serve()`: over HTTP with the call's run token, or in memory when the call has none (a
 * local call without Strait).
 */
const runApiOf = (ctx: CallContext) => {
  const runId = RunId(ctx.runId);
  const token = "runToken" in ctx ? ctx.runToken : undefined;
  if (token === undefined) {
    return Effect.map(makeMemoryRunApi({ runId }), (memory) => memory.api);
  }
  return Effect.gen(function* () {
    const baseUrl = yield* Effect.orElseSucceed(
      apiUrlConfig,
      () => DEFAULT_API_URL
    );
    return yield* makeHttpRunApi({ baseUrl, runToken: token, runId });
  }).pipe(
    Effect.provide(
      Layer.mergeAll(FetchHttpClient.layer, SecureRandom.layerWebCrypto)
    )
  );
};

const serveCall = async (
  job: AnyJob,
  input: unknown,
  ctx: CallContext
): Promise<unknown> => {
  const source = attemptSourceOf(ctx);
  const attempt =
    source === undefined
      ? Effect.map(runApiOf(ctx), (api) => ({ api, meta: metaOf(ctx) }))
      : Effect.succeed(source);
  const outcome = await Effect.runPromise(
    Effect.flatMap(attempt, ({ api, meta }) =>
      executeAttempt(job, input, api, meta)
    ),
    { signal: ctx.signal }
  );
  switch (outcome.kind) {
    case "completed":
      return outcome.output;
    case "failed":
      throw outcome.cause;
    default:
      throw outcome.reason;
  }
};

/**
 * Defines a job. The input is checked against `input` before the handler runs; the value the handler gives is the
 * result of the run. Give the job to `serve()` or `createWorker()`.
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

/**
 * Defines a job whose handler is an Effect.
 *
 * @example
 * ```ts
 * import { Effect, Schema } from "effect";
 * import { defineEffectJob } from "@strait/ts";
 *
 * export const chargeOrder = defineEffectJob(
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
