import type { RunContext } from "./job";
import type { CreateRunContextOptions, RunContextClient } from "./run-context";
import { createRunContext } from "./run-context";

/**
 * Structural shape required by {@link createRunContextFromClient}.
 *
 * Both a strictly-typed mock (with named methods on `domainsPromise.sdk`)
 * and a fully-bound `StraitClient` from `createClient(...)` satisfy this
 * type — the index-signature shape mirrors what `StraitClient` actually
 * exposes while letting tests provide a `SdkDomain`-shaped mock object.
 */
export type StraitClientLike = {
  // `any` keeps both a real `StraitClient` (whose domain methods are
  // typed via index signatures) and strictly-typed test mocks (with
  // named methods) assignable to this shape.
  readonly domainsPromise: Readonly<
    Record<string, Readonly<Record<string, (input?: any) => Promise<unknown>>>>
  >;
};

/**
 * Creates a {@link RunContext} from a full Strait SDK client.
 *
 * This is a convenience wrapper that extracts the SDK domain methods
 * from `client.domainsPromise.sdk` and adapts them to the
 * {@link RunContextClient} interface.
 *
 * @param client - A Strait SDK client (or any object with a compatible `domainsPromise.sdk`).
 * @param runId - The run identifier this context is scoped to.
 * @param options - Optional attempt number and abort signal.
 * @returns A {@link RunContext} ready for use in job/workflow handlers.
 */
export const createRunContextFromClient = (
  client: StraitClientLike,
  runId: string,
  options?: CreateRunContextOptions
): RunContext => {
  // biome-ignore lint/suspicious/noUnnecessaryConditions: noUncheckedIndexedAccess makes this lookup optional
  const sdk = client.domainsPromise.sdk ?? {};
  const call =
    (name: string) =>
    (input?: unknown): Promise<any> => {
      const method = sdk[name];
      if (!method) {
        return Promise.reject(
          new Error(`client.domainsPromise.sdk.${name} is not available`)
        );
      }
      return method(input);
    };

  const wrappedClient: RunContextClient = {
    checkpointRun: call("checkpointRun"),
    heartbeatRun: call("heartbeatRun"),
    progressRun: call("progressRun"),
    logRun: call("logRun"),
    usageRun: call("usageRun"),
    toolCallRun: call("toolCallRun"),
    outputRun: call("outputRun"),
    waitForEventRun: call("waitForEventRun"),
    // Remap: the generated client sends job_id (from OpenAPI spec)
    // but the Go backend expects job_slug. We pass the body directly
    // since our RunContextClient interface already uses job_slug.
    spawnRun: call("spawnRun"),
    continueRun: call("continueRun"),
    annotateRun: call("annotateRun"),
    completeRun: call("completeRun"),
    failRun: call("failRun"),
    stateRun: call("stateRun"),
    getStateByRunId: call("getStateByRunId"),
    getStateByRunIdAndKey: call("getStateByRunIdAndKey"),
    deleteState: call("deleteState"),
    streamRun: call("streamRun"),
    memoryRun: call("memoryRun"),
    getMemory: call("getMemory"),
    getMemoryByRunIdAndKey: call("getMemoryByRunIdAndKey"),
    deleteMemory: call("deleteMemory"),
  };

  return createRunContext(wrappedClient, runId, options);
};
