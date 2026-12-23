/**
 * The edge where the Effects of the run context run as Promises: the Promise run context over the Effect one, and
 * the run API of a context, so `job.run` runs an attempt on the run API its context was made on. Internal: it is in
 * no entry, so the Promise entry carries none of its Effect types.
 *
 * @module
 */
import { Effect, Option, Predicate } from "effect";
import type { EffectDomains } from "../client/_generated/effect-domains";
import type { Caller } from "../client/caller";
import { callerOf } from "../client/caller";
import type { StraitError } from "../client/errors";
import { straitError } from "../client/errors";
import type { StraitClient } from "../client/promise";
import { runPromise } from "../client/run-promise";
import type { AnySchema } from "../definition/carried";
import type { EffectRunContext, EffectStore } from "./context";
import {
  isEnding,
  isStraitError,
  makeAttemptGuard,
  makeLogBuffer,
  makeRunContext,
} from "./context";
import type { RunContext, Store } from "./promise";
import { makeMemoryRunApi, runApiFromSdk } from "./run-api";
import type { RunMeta } from "./types";

/** Runs a call of the run context. The stack of its error starts at `caller`. */
type Runner = <A>(
  effect: Effect.Effect<A, StraitError>,
  caller: Caller
) => Promise<A>;

/** The Promise form of a call of the run context: its errors show the line that called it first. */
const sending = <Args extends readonly unknown[], A>(
  run: Runner,
  effectOf: (...args: Args) => Effect.Effect<A, StraitError>
): ((...args: Args) => Promise<A>) => {
  const send = (...args: Args) => run(effectOf(...args), callerOf(send));
  return send;
};

const toStore = <S>(store: EffectStore<S>, run: Runner): Store<S> => ({
  get: sending(run, (key: string, schema?: AnySchema) =>
    Effect.map(
      schema === undefined ? store.get(key) : store.get(key, schema),
      Option.getOrUndefined
    )
  ) as Store<S>["get"],
  set: sending(run, store.set),
  delete: sending(run, store.delete),
  list: sending(run, () => store.list),
});

/**
 * The Promise run context over the Effect one. Its `signal` aborts with `signal`, and at once when a call answers
 * `claim_lost` or `run_ended`, before the call rejects.
 *
 * @example
 * ```ts
 * const ctx = toPromiseContext(effectCtx, signal);
 * ```
 */
export const toPromiseContext = <Input>(
  ctx: EffectRunContext<Input>,
  signal: AbortSignal
): RunContext<Input> => {
  const controller = new AbortController();
  if (signal.aborted) {
    controller.abort(signal.reason);
  } else {
    signal.addEventListener("abort", () => controller.abort(signal.reason), {
      once: true,
    });
  }
  const run: Runner = (effect, caller) =>
    runPromise(
      Effect.tapError(effect, (error) =>
        Effect.sync(() => {
          if (isEnding(error)) {
            controller.abort(error);
          }
        })
      ),
      caller
    );
  return contextWith(ctx, controller.signal, run);
};

const contextWith = <Input>(
  ctx: EffectRunContext<Input>,
  signal: AbortSignal,
  run: Runner
): RunContext<Input> => ({
  runId: ctx.runId,
  attempt: ctx.attempt,
  idempotencyKey: ctx.idempotencyKey,
  deadline: ctx.deadline,
  signal,
  secrets: ctx.secrets,
  previousError: ctx.previousError,
  lastCheckpoint: ctx.lastCheckpoint,
  lastCheckpointAt: ctx.lastCheckpointAt,
  trace: ctx.trace,
  log: {
    debug: (message, data) => Effect.runSync(ctx.log.debug(message, data)),
    info: (message, data) => Effect.runSync(ctx.log.info(message, data)),
    warn: (message, data) => Effect.runSync(ctx.log.warn(message, data)),
    error: (message, data) => Effect.runSync(ctx.log.error(message, data)),
  },
  annotate: sending(run, ctx.annotate),
  progress: sending(run, ctx.progress),
  heartbeat: sending(run, () => ctx.heartbeat),
  checkpoint: sending(run, ctx.checkpoint),
  saveOutput: sending(run, ctx.saveOutput),
  data: toStore(ctx.data, run),
  memory: toStore(ctx.memory, run),
  spawn: sending(run, ctx.spawn),
  continueAsNew: sending(run, ctx.continueAsNew),
  reportCost: sending(run, ctx.reportCost),
  chunk: sending(run, ctx.chunk),
});

const fromPromiseSdk = (
  sdk: Pick<StraitClient, "sdk">["sdk"]
): EffectDomains["sdk"] =>
  Object.fromEntries(
    Object.entries(sdk).map(([name, method]) => [
      name,
      (input: unknown) =>
        Effect.tryPromise({
          try: () => (method as (input: unknown) => Promise<unknown>)(input),
          catch: (cause) =>
            isStraitError(cause)
              ? cause
              : straitError(
                  "strait.transport",
                  cause instanceof Error ? cause.message : String(cause)
                ),
        }),
    ])
  ) as unknown as EffectDomains["sdk"];

const AttemptSourceKey = Symbol.for("@strait/ts/job/AttemptSource");

/** The run API and the run a {@link RunContext} was made on. */
export interface AttemptSource {
  readonly api: Parameters<typeof makeRunContext>[0];
  readonly meta: RunMeta;
}

/**
 * The run API and the run of a context this module made, so `job.run` runs the attempt on the same run API. A copy
 * of the context made with spread, as the worker makes, keeps it.
 *
 * @example
 * ```ts
 * const source = attemptSourceOf(ctx);
 * ```
 */
export const attemptSourceOf = (ctx: object): AttemptSource | undefined => {
  const source: unknown = Reflect.get(ctx, AttemptSourceKey);
  return Predicate.hasProperty(source, "api") &&
    Predicate.hasProperty(source, "meta")
    ? (source as AttemptSource)
    : undefined;
};

/** A Promise run context on a run API, which keeps it for `job.run`. */
export const contextOn = (
  api: Parameters<typeof makeRunContext>[0],
  meta: RunMeta,
  signal: AbortSignal
): RunContext => {
  const attempt = Effect.runSync(makeAttemptGuard);
  const logs = makeLogBuffer(api, attempt);
  const eager = {
    push: (event: Parameters<typeof logs.push>[0]) => {
      logs.push(event);
      void Effect.runPromise(logs.flush);
    },
    flush: logs.flush,
  };
  const source: AttemptSource = { api, meta };
  return Object.assign(
    toPromiseContext(makeRunContext(api, meta, attempt, eager), signal),
    { [AttemptSourceKey]: source }
  );
};

/**
 * A Promise run context on the `sdk` domain of a Promise client.
 *
 * @example
 * ```ts
 * const ctx = contextOnSdk(client.sdk, { runId, attempt: 1 }, signal);
 * ```
 */
export const contextOnSdk = (
  sdk: Pick<StraitClient, "sdk">["sdk"],
  meta: RunMeta,
  signal: AbortSignal
): RunContext =>
  contextOn(runApiFromSdk(fromPromiseSdk(sdk), meta.runId), meta, signal);

/**
 * A Promise run context on an in-memory run API.
 *
 * @example
 * ```ts
 * const ctx = detachedContext({ runId, attempt: 1 }, signal);
 * ```
 */
export const detachedContext = (
  meta: RunMeta,
  signal: AbortSignal
): RunContext =>
  contextOn(
    Effect.runSync(makeMemoryRunApi({ runId: meta.runId })).api,
    meta,
    signal
  );
