/**
 * The client of the Strait REST API, as an Effect service. Its domains (`client.runs.list`, `client.jobs.trigger`,
 * ...) are built from the generated operation table; the helpers `paginate`, `waitForRun`, `triggerAndWait` and
 * `subscribe` sit on them.
 *
 * @module
 */
import { Effect, Stream } from "effect";
import { SecureRandom } from "effect/crypto";
import { HttpClient } from "effect/http";
import { paginateEffect } from "../composition/paginate";
import { subscribeEffect } from "../composition/subscribe";
import { triggerAndWaitEffect } from "../composition/trigger-and-wait";
import { waitForRunEffect } from "../composition/wait";
import type { AnyApp } from "../definition/app";
import type { Calls } from "../trigger/calls";
import { makeApp, makeCalls, targetOf } from "../trigger/calls";
import type { EffectTypedCalls } from "../trigger/effect-types";
import type { JobTriggerOptions, TriggerManyOptions } from "../trigger/types";
import type { EffectDomains } from "./_generated/effect-domains";
import { operations } from "./_generated/operations";
import type { Operations, Run } from "./_generated/types";
import { resolveSettings } from "./config";
import type { StraitError } from "./errors";
import type { CallInput, ClientSettings, Operation } from "./http";
import { call } from "./http";
import type { RunId } from "./ids";
import type {
  ClientOptions,
  Page,
  PagedInput,
  RunStreamMessage,
  WaitOptions,
} from "./types";

/**
 * The helpers of the Effect client, beside its domains.
 *
 * @example
 * ```ts
 * import { Effect, Stream } from "effect";
 * import { StraitClient } from "@strait/ts/effect";
 *
 * const allRuns = Effect.gen(function* () {
 *   const client = yield* StraitClient;
 *   return yield* Stream.runCollect(client.paginate(client.runs.list));
 * });
 * ```
 */
export interface EffectHelpers {
  /** Every item of a list operation, page after page. */
  readonly paginate: <I extends PagedInput | undefined, T>(
    list: (input: I) => Effect.Effect<Page<T>, StraitError>,
    input?: NoInfer<I>
  ) => Stream.Stream<T, StraitError>;
  /**
   * The messages of a run's stream until the run has ended. It connects again after a drop, and fails after 10 tries
   * in a row that failed. A run that has ended already gives one message, its end.
   */
  readonly subscribe: (
    runId: RunId
  ) => Stream.Stream<RunStreamMessage, StraitError>;
  /** Triggers a job and waits for its run to end. */
  readonly triggerAndWait: (
    input: Operations["trigger-job"]["input"],
    options?: WaitOptions
  ) => Effect.Effect<Run, StraitError>;
  /** Reads a run until it has ended. */
  readonly waitForRun: (
    runId: RunId,
    options?: WaitOptions
  ) => Effect.Effect<Run, StraitError>;
}

/**
 * The Effect client: the generated domains and the helpers.
 *
 * @example
 * ```ts
 * import { Effect } from "effect";
 * import { StraitClient, type Client } from "@strait/ts/effect";
 *
 * const runsOf = (client: Client) => client.runs.list();
 * const program = Effect.gen(function* () {
 *   const client = yield* StraitClient;
 *   return yield* runsOf(client);
 * });
 * ```
 */
export interface EffectClient<A extends AnyApp | undefined = undefined>
  extends EffectDomains,
    EffectHelpers,
    EffectTypedCalls<A> {}

type AnyMethod = (input?: CallInput) => Effect.Effect<unknown, StraitError>;

/** Builds the domains: one method per operation of the table, except the streams. */
export const buildDomains = (
  method: (operation: Operation) => AnyMethod
): Readonly<Record<string, Readonly<Record<string, AnyMethod>>>> => {
  const domains: Record<string, Record<string, AnyMethod>> = {};
  for (const operation of Object.values(operations)) {
    if (operation.stream) {
      continue;
    }
    domains[operation.domain] ??= {};
    const domain = domains[operation.domain];
    if (domain) {
      domain[operation.name] = method(operation);
    }
  }
  return domains;
};

/** The typed calls as the Effect client has them. Their types say what the definitions say. */
const typedCalls = (calls: Calls): EffectTypedCalls<undefined> => {
  const typed = {
    app: makeApp((target) => ({
      run: (id: RunId) => calls.run(target, id),
      trigger: (input: unknown, options?: JobTriggerOptions) =>
        calls.trigger(target, input, options),
    })),
    run: (definition: unknown, id: RunId) => {
      const handle = Effect.map(targetOf(definition, "client.run"), (target) =>
        calls.run(target, id)
      );
      return {
        id,
        cancel: (reason?: string) =>
          Effect.flatMap(handle, ({ cancel }) => cancel(reason)),
        messages: Stream.unwrap(Effect.map(handle, ({ messages }) => messages)),
        output: (options?: WaitOptions) =>
          Effect.flatMap(handle, ({ output }) => output(options)),
        replay: Effect.flatMap(handle, ({ replay }) => replay),
        status: Effect.flatMap(handle, ({ status }) => status),
      };
    },
    sendEvent: calls.sendEvent,
    trigger: (
      definition: unknown,
      input: unknown,
      options?: JobTriggerOptions
    ) =>
      Effect.flatMap(targetOf(definition, "client.trigger"), (target) =>
        calls.trigger(target, input, options)
      ),
    triggerMany: (
      definition: unknown,
      inputs: readonly unknown[],
      options?: TriggerManyOptions
    ) =>
      Effect.flatMap(targetOf(definition, "client.triggerMany"), (target) =>
        calls.triggerMany(target, inputs, options)
      ),
  };
  return typed as unknown as EffectTypedCalls<undefined>;
};

/** Builds the Effect client from settings that were checked, on an `HttpClient`. */
export const clientFromSettings = (
  settings: ClientSettings,
  http: HttpClient.HttpClient,
  random: SecureRandom.SecureRandom["Service"]
): EffectClient => {
  const domains = buildDomains(
    (operation) => (input) =>
      call(settings, operation, input).pipe(
        Effect.provideService(HttpClient.HttpClient, http),
        Effect.provideService(SecureRandom.SecureRandom, random)
      )
  ) as unknown as EffectDomains;
  const getRun = domains.runs.get;
  const helpers: EffectHelpers = {
    paginate: <I extends PagedInput | undefined, T>(
      list: (input: I) => Effect.Effect<Page<T>, StraitError>,
      input?: NoInfer<I>
    ) => paginateEffect<I, T, never>(list, input),
    waitForRun: (runId, options) => waitForRunEffect(getRun, runId, options),
    triggerAndWait: (input, options) =>
      triggerAndWaitEffect(domains.jobs.trigger, getRun, input, options),
    subscribe: (runId) =>
      subscribeEffect(settings, getRun, runId).pipe(
        Stream.provideService(HttpClient.HttpClient, http)
      ),
  };
  const rest = { ...domains, ...helpers };
  return { ...rest, ...typedCalls(makeCalls(rest, random)) };
};

/**
 * Checks the options and builds the Effect client on the `HttpClient` of the context. What the options leave out comes
 * from `STRAIT_API_KEY` and `STRAIT_API_URL`, through the `ConfigProvider` of the fiber.
 *
 * @example
 * ```ts
 * import { Effect } from "effect";
 * import { SecureRandom } from "effect/crypto";
 * import { FetchHttpClient } from "effect/http";
 * import { makeClient } from "@strait/ts/effect";
 *
 * const runs = Effect.gen(function* () {
 *   const client = yield* makeClient();
 *   return yield* client.runs.list();
 * }).pipe(Effect.provide([FetchHttpClient.layer, SecureRandom.layerWebCrypto]));
 * ```
 */
export const makeClient = Effect.fn("makeClient")(function* <
  A extends AnyApp | undefined = undefined,
>(options: ClientOptions = {}) {
  const settings = yield* resolveSettings(options);
  const http = yield* HttpClient.HttpClient;
  const random = yield* SecureRandom.SecureRandom;
  // The app is a type only: a client is the same whatever it is.
  return clientFromSettings(settings, http, random) as EffectClient<A>;
});
