/**
 * The Promise API of the client: the same domains and helpers as the Effect client, as plain async functions. This
 * is the edge where Effects run (docs/effect.md).
 *
 * @module
 */
import { Cause, Effect, Exit, Layer, Stream } from "effect";
import { SecureRandom } from "effect/crypto";
import { FetchHttpClient, HttpClient } from "effect/http";
import type { Page, PagedInput } from "../composition/paginate";
import type { WaitOptions } from "../composition/wait";
import type { PromiseDomains } from "./_generated/domains";
import type { Operations, Run } from "./_generated/types";
import type { EffectClient } from "./client";
import { clientFromSettings } from "./client";
import type { ClientOptions } from "./config";
import { resolveSettings } from "./config";
import type { StraitError } from "./errors";
import { straitError } from "./errors";
import type { RunId } from "./ids";
import type { RunStreamMessage } from "./sse";

/**
 * A `fetch` function: the global one, or one of your own that sends a request and gives its response.
 *
 * @example
 * ```ts
 * import type { FetchLike } from "@strait/ts";
 *
 * const logged: FetchLike = (input, init) => {
 *   console.log(String(input));
 *   return fetch(input, init);
 * };
 * ```
 */
export type FetchLike = (
  input: RequestInfo | URL,
  init?: RequestInit
) => Promise<Response>;

/**
 * The options of {@link createClient}: those of every client, and the `fetch` to send requests with.
 *
 * @example
 * ```ts
 * import { createClient, type CreateClientOptions } from "@strait/ts";
 *
 * const options: CreateClientOptions = { baseUrl: "https://api.strait.dev", apiKey: "strait_..." };
 * const client = createClient(options);
 * ```
 */
export interface CreateClientOptions extends ClientOptions {
  /** The `fetch` to send requests with. Default: the global `fetch`. */
  readonly fetch?: FetchLike | undefined;
}

/**
 * The client of the Strait REST API. Every domain of the API is a property (`client.runs`, `client.jobs`, ...) whose
 * methods return Promises that reject with a {@link StraitError}.
 *
 * @example
 * ```ts
 * import { createClient, type StraitClient } from "@strait/ts";
 *
 * const client: StraitClient = createClient({ baseUrl: "https://api.strait.dev", apiKey: "strait_..." });
 * const page = await client.runs.list({ query: { status: "failed" } });
 * ```
 */
export interface StraitClient extends PromiseDomains {
  /**
   * Every item of a list operation, page after page.
   *
   * @example
   * ```ts
   * for await (const run of client.paginate(client.runs.list, { query: { status: "failed" } })) {
   *   console.log(run.id);
   * }
   * ```
   */
  readonly paginate: <I extends PagedInput, T>(
    list: (input: I) => Promise<Page<T>>,
    input?: I
  ) => AsyncIterable<T>;
  /**
   * The messages of a run's stream, until the run has ended.
   *
   * @example
   * ```ts
   * for await (const message of client.subscribe(runId)) {
   *   console.log(message.type, message.status);
   * }
   * ```
   */
  readonly subscribe: (runId: RunId) => AsyncIterable<RunStreamMessage>;
  /**
   * Triggers a job and waits for its run to end.
   *
   * @example
   * ```ts
   * const run = await client.triggerAndWait({ path: { job_id: jobId }, body: { payload: { orderId: "o_1" } } });
   * ```
   */
  readonly triggerAndWait: (
    input: Operations["trigger-job"]["input"],
    options?: WaitOptions
  ) => Promise<Run>;
  /**
   * Reads a run until it has ended, and gives it.
   *
   * @example
   * ```ts
   * const run = await client.waitForRun(runId, { timeoutMs: 60_000 });
   * ```
   */
  readonly waitForRun: (runId: RunId, options?: WaitOptions) => Promise<Run>;
}

/** Runs an Effect of the client and gives its value, or rejects with its error. */
export const runPromise = <A>(
  effect: Effect.Effect<A, StraitError>
): Promise<A> =>
  Effect.runPromiseExit(effect).then((exit) =>
    Exit.isSuccess(exit) ? exit.value : Promise.reject(Cause.squash(exit.cause))
  );

const services = (fetch: FetchLike | undefined) => {
  const live = Layer.mergeAll(
    FetchHttpClient.layer,
    SecureRandom.layerWebCrypto
  );
  const program = Effect.all([
    HttpClient.HttpClient,
    SecureRandom.SecureRandom,
  ]).pipe(Effect.provide(live));
  const exit = Effect.runSyncExit(
    fetch === undefined
      ? program
      : program.pipe(
          Effect.provideService(
            FetchHttpClient.Fetch,
            fetch as typeof globalThis.fetch
          )
        )
  );
  if (Exit.isFailure(exit)) {
    throw Cause.squash(exit.cause);
  }
  return exit.value;
};

const toPromiseDomains = (client: EffectClient): PromiseDomains => {
  const domains: Record<string, Record<string, unknown>> = {};
  for (const [name, domain] of Object.entries(client)) {
    if (typeof domain !== "object" || domain === null) {
      continue;
    }
    domains[name] = Object.fromEntries(
      Object.entries(
        domain as Record<
          string,
          (input?: unknown) => Effect.Effect<unknown, StraitError>
        >
      ).map(([method, fn]) => [
        method,
        (input?: unknown) => runPromise(fn(input)),
      ])
    );
  }
  return domains as unknown as PromiseDomains;
};

const fromPromise = <A>(
  promise: () => Promise<A>
): Effect.Effect<A, StraitError> =>
  Effect.tryPromise({
    try: promise,
    catch: (error) =>
      error instanceof Error && "_tag" in error && error._tag === "StraitError"
        ? (error as StraitError)
        : straitError("strait.transport", `A call failed: ${String(error)}`),
  });

/**
 * Creates a client of the Strait REST API. It checks the options at once and throws a {@link StraitError} with code
 * `strait.invalid_config` when one is wrong.
 *
 * @example
 * ```ts
 * import { createClient } from "@strait/ts";
 *
 * const client = createClient({ baseUrl: "https://api.strait.dev", apiKey: process.env.STRAIT_API_KEY ?? "" });
 * const run = await client.runs.get({ path: { run_id: runId } });
 * ```
 */
export const createClient = (options: CreateClientOptions): StraitClient => {
  const settings = Effect.runSyncExit(resolveSettings(options));
  if (Exit.isFailure(settings)) {
    throw Cause.squash(settings.cause);
  }
  const [http, random] = services(options.fetch);
  const client = clientFromSettings(settings.value, http, random);
  return {
    ...toPromiseDomains(client),
    paginate: (list, input) =>
      Stream.toAsyncIterable(
        client.paginate((page) => fromPromise(() => list(page)), input)
      ),
    waitForRun: (runId, waitOptions) =>
      runPromise(client.waitForRun(runId, waitOptions)),
    triggerAndWait: (input, waitOptions) =>
      runPromise(client.triggerAndWait(input, waitOptions)),
    subscribe: (runId) => Stream.toAsyncIterable(client.subscribe(runId)),
  };
};
