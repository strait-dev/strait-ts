import type { RunContext } from "./job";
import {
  type CreateRunContextOptions,
  createRunContext,
  type RunContextClient,
} from "./run-context";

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
  const sdk = client.domainsPromise.sdk;

  const wrappedClient: RunContextClient = {
    checkpointRun: (input) => sdk.checkpointRun(input),
    heartbeatRun: (input) => sdk.heartbeatRun(input),
    progressRun: (input) => sdk.progressRun(input),
    logRun: (input) => sdk.logRun(input),
    usageRun: (input) => sdk.usageRun(input),
    toolCallRun: (input) => sdk.toolCallRun(input),
    outputRun: (input) => sdk.outputRun(input),
    waitForEventRun: (input) => sdk.waitForEventRun(input),
    // Remap: the generated client sends job_id (from OpenAPI spec)
    // but the Go backend expects job_slug. We pass the body directly
    // since our RunContextClient interface already uses job_slug.
    spawnRun: (input) => sdk.spawnRun(input),
    continueRun: (input) => sdk.continueRun(input),
    annotateRun: (input) => sdk.annotateRun(input),
    completeRun: (input) => sdk.completeRun(input),
    failRun: (input) => sdk.failRun(input),
    stateRun: (input) => sdk.stateRun(input),
    getStateByRunId: (input) => sdk.getStateByRunId(input),
    getStateByRunIdAndKey: (input) => sdk.getStateByRunIdAndKey(input),
    deleteState: (input) => sdk.deleteState(input),
    streamRun: (input) => sdk.streamRun(input),
    memoryRun: (input) => sdk.memoryRun(input),
    getMemory: (input) => sdk.getMemory(input),
    getMemoryByRunIdAndKey: (input) => sdk.getMemoryByRunIdAndKey(input),
    deleteMemory: (input) => sdk.deleteMemory(input),
  };

  return createRunContext(wrappedClient, runId, options);
};
