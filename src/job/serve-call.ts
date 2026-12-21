/**
 * `job.run`: one attempt of a job, called by `serve()` or `createWorker()`. Internal: in no entry.
 *
 * @module
 */
import { Effect, Layer } from "effect";
import { SecureRandom } from "effect/crypto";
import { FetchHttpClient } from "effect/http";
import type { StraitError } from "../client/errors";
import { straitError } from "../client/errors";
import { RunId } from "../client/ids";
import type { JobContext } from "../serve/job-call";
import { DeclaredErrorTypeId } from "../serve/protocol";
import { attemptSourceOf } from "./bridge";
import { executeAttempt } from "./job";
import type { RunContext } from "./promise";
import { makeHttpRunApi, makeMemoryRunApi } from "./run-api";
import type { AnyJob, RunMeta } from "./types";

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
 * The error of every run API call of a signed call that came without `X-Run-Token`: a proxy or host dropped the
 * header, so nothing the job saves would reach the run. It ends the attempt, and `serve()` answers it as a declared
 * error that is not retried.
 */
const missingRunToken = (): StraitError => {
  const error = straitError(
    "strait.missing_run_token",
    "This call was signed by Strait but came without its X-Run-Token header, so its logs, checkpoints, run data and memory cannot reach the run: a proxy, load balancer or host between Strait and serve() dropped the header"
  );
  return Object.assign(error, {
    [DeclaredErrorTypeId]: {
      type: "strait.missing_run_token",
      message: error.message,
      retry: false,
    },
  });
};

/**
 * The run API of a call of `serve()`: over HTTP at `ctx.apiUrl` with the call's run token. A local call that nobody
 * signed and that has no token gets the in-memory run API; a signed call without a token gets one that fails every
 * call with `strait.missing_run_token`.
 */
const runApiOf = (ctx: CallContext) => {
  const runId = RunId(ctx.runId);
  if (!("runToken" in ctx)) {
    return Effect.map(makeMemoryRunApi({ runId }), (memory) => memory.api);
  }
  const token = ctx.runToken;
  if (token === undefined) {
    return Effect.map(
      makeMemoryRunApi(
        ctx.signed ? { runId, failWith: missingRunToken } : { runId }
      ),
      (memory) => memory.api
    );
  }
  return makeHttpRunApi({ baseUrl: ctx.apiUrl, runToken: token, runId }).pipe(
    Effect.provide(
      Layer.mergeAll(FetchHttpClient.layer, SecureRandom.layerWebCrypto)
    )
  );
};

/**
 * Runs one attempt of a job for `serve()` or `createWorker()`: on the run API of the worker's context, or on one
 * built from the run token of the call. It resolves with the output and rejects with the cause of a failure.
 *
 * @example
 * ```ts
 * const output = await serveCall(job, input, ctx);
 * ```
 */
export const serveCall = async (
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
