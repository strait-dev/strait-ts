/**
 * The two flavors of the client behind one shape, so each test of the REST client runs on both: `createClient` of
 * `@strait/ts`, and the `StraitClient` service of `@strait/ts/effect` built by `clientLayer`.
 */

import { Context, Effect, Exit, Layer, Scope, Stream } from "effect";
import { FetchHttpClient } from "effect/http";
import type { EffectClient } from "../../src/client/client";
import { clientLayer, StraitClient as Service } from "../../src/client/layer";
import type { StraitClient } from "../../src/client/promise";
import { createClient } from "../../src/client/promise";
import type { ClientOptions } from "../../src/client/types";
import type { TriggerManyItem } from "../../src/trigger/types";

export const API_KEY = "sk_test_do_not_print_me";

/** What a test of the client uses. */
export interface TestClient
  extends Pick<
    StraitClient,
    "jobs" | "runs" | "subscribe" | "triggerAndWait" | "waitForRun"
  > {
  /** Every run of `runs.list`, through `paginate` of the flavor. */
  readonly allRuns: (
    input?: Parameters<StraitClient["runs"]["list"]>[0]
  ) => AsyncIterable<{ readonly id: string }>;
  /** Any operation by its domain and method. */
  readonly any: (
    domain: string,
    method: string
  ) => (input: unknown) => Promise<unknown>;
}

type AnyDomains = Record<string, Record<string, (input: unknown) => unknown>>;

export type Options = Partial<ClientOptions> & { readonly apiUrl: string };

const settings = (options: Options): ClientOptions => ({
  apiKey: API_KEY,
  timeout: 2000,
  // The backoff is at most this, so a test of a retry takes no time.
  retry: { maxDelay: 1 },
  ...options,
});

const promiseClient = (options: Options): TestClient => {
  const client = createClient(settings(options));
  return {
    ...client,
    allRuns: (input) => client.paginate(client.runs.list, input),
    any: (domain, method) => (input) =>
      (client as unknown as AnyDomains)[domain]?.[method]?.(
        input
      ) as Promise<unknown>,
  };
};

const promised = (domain: object): object =>
  Object.fromEntries(
    Object.entries(
      domain as Record<string, (input: unknown) => Effect.Effect<unknown>>
    ).map(([name, method]) => [
      name,
      (input: unknown) => Effect.runPromise(method(input)),
    ])
  );

const effectClient = (options: Options): TestClient => {
  const layer = clientLayer(settings(options)).pipe(
    Layer.provide(FetchHttpClient.layer)
  );
  const built = Effect.runSyncExit(
    Layer.buildWithScope(layer, Scope.makeUnsafe())
  );
  if (Exit.isFailure(built)) {
    // The same as `createClient`, which throws the error of the options.
    Effect.runSync(Effect.failCause(built.cause));
    throw new Error("unreachable");
  }
  const client: EffectClient = Context.get(built.value, Service);
  return {
    jobs: promised(client.jobs) as StraitClient["jobs"],
    runs: promised(client.runs) as StraitClient["runs"],
    subscribe: (runId) => Stream.toAsyncIterable(client.subscribe(runId)),
    triggerAndWait: (input, wait) =>
      Effect.runPromise(client.triggerAndWait(input, wait)),
    waitForRun: (runId, wait) =>
      Effect.runPromise(client.waitForRun(runId, wait)),
    allRuns: (input) =>
      Stream.toAsyncIterable(client.paginate(client.runs.list, input)),
    any: (domain, method) => (input) =>
      Effect.runPromise(
        (client as unknown as AnyDomains)[domain]?.[method]?.(
          input
        ) as Effect.Effect<unknown>
      ),
  };
};

export const FLAVORS = [
  ["Promise", promiseClient],
  ["Effect", effectClient],
] as const;

/** The error a promise rejects with. */
export const rejection = async (
  promise: Promise<unknown>
): Promise<{
  readonly code: string;
  readonly details?: readonly string[];
  readonly field?: string;
  readonly items?: readonly TriggerManyItem[];
  readonly message: string;
  readonly requestId?: string;
  readonly retryAfterMs?: number;
  readonly status?: number;
}> => {
  const value = await promise.then(
    (given) => ({ given }),
    (error: unknown) => ({ error })
  );
  if ("error" in value) {
    return value.error as Awaited<ReturnType<typeof rejection>>;
  }
  throw new Error(`the call did not reject: ${JSON.stringify(value.given)}`);
};

/** Every item of an async iterable. */
export const collect = async <T>(items: AsyncIterable<T>): Promise<T[]> => {
  const all: T[] = [];
  for await (const item of items) {
    all.push(item);
  }
  return all;
};
