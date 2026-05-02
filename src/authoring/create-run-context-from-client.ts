import type { RunContext } from "./job";
import {
  type CreateRunContextOptions,
  createRunContext,
  type RunContextClient,
} from "./run-context";

type SdkDomain = {
  readonly checkpointRun: (input: {
    readonly pathParams: { readonly runID: string };
    readonly body: unknown;
  }) => Promise<unknown>;
  readonly heartbeatRun: (input: {
    readonly pathParams: { readonly runID: string };
  }) => Promise<unknown>;
  readonly progressRun: (input: {
    readonly pathParams: { readonly runID: string };
    readonly body: unknown;
  }) => Promise<unknown>;
  readonly logRun: (input: {
    readonly pathParams: { readonly runID: string };
    readonly body: unknown;
  }) => Promise<unknown>;
  readonly usageRun: (input: {
    readonly pathParams: { readonly runID: string };
    readonly body: unknown;
  }) => Promise<unknown>;
  readonly toolCallRun: (input: {
    readonly pathParams: { readonly runID: string };
    readonly body: unknown;
  }) => Promise<unknown>;
  readonly outputRun: (input: {
    readonly pathParams: { readonly runID: string };
    readonly body: unknown;
  }) => Promise<unknown>;
  readonly waitForEventRun: (input: {
    readonly pathParams: { readonly runID: string };
    readonly body: unknown;
  }) => Promise<unknown>;
  readonly spawnRun: (input: {
    readonly pathParams: { readonly runID: string };
    readonly body: unknown;
  }) => Promise<unknown>;
  readonly continueRun: (input: {
    readonly pathParams: { readonly runID: string };
    readonly body?: unknown;
  }) => Promise<unknown>;
  readonly annotateRun: (input: {
    readonly pathParams: { readonly runID: string };
    readonly body: unknown;
  }) => Promise<unknown>;
  readonly completeRun: (input: {
    readonly pathParams: { readonly runID: string };
    readonly body?: unknown;
  }) => Promise<unknown>;
  readonly failRun: (input: {
    readonly pathParams: { readonly runID: string };
    readonly body: unknown;
  }) => Promise<unknown>;
  readonly stateRun: (input: {
    readonly pathParams: { readonly runID: string };
    readonly body: unknown;
  }) => Promise<unknown>;
  readonly getStateByRunId: (input: {
    readonly pathParams: { readonly runID: string };
  }) => Promise<unknown>;
  readonly getStateByRunIdAndKey: (input: {
    readonly pathParams: { readonly runID: string; readonly key: string };
  }) => Promise<unknown>;
  readonly deleteState: (input: {
    readonly pathParams: { readonly runID: string; readonly key: string };
  }) => Promise<unknown>;
  readonly streamRun: (input: {
    readonly pathParams: { readonly runID: string };
    readonly body: unknown;
  }) => Promise<unknown>;
  readonly memoryRun: (input: {
    readonly pathParams: { readonly runID: string; readonly key: string };
    readonly body: unknown;
  }) => Promise<unknown>;
  readonly getMemory: (input: {
    readonly pathParams: { readonly runID: string };
  }) => Promise<unknown>;
  readonly getMemoryByRunIdAndKey: (input: {
    readonly pathParams: { readonly runID: string; readonly key: string };
  }) => Promise<unknown>;
  readonly deleteMemory: (input: {
    readonly pathParams: { readonly runID: string; readonly key: string };
  }) => Promise<unknown>;
};

export type StraitClientLike = {
  readonly domainsPromise: {
    readonly sdk: SdkDomain;
  };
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
