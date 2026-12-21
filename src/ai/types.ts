/**
 * Configuration for the Strait AI SDK v6 provider middleware.
 *
 * Controls which telemetry signals (usage, tool calls, streaming) are
 * automatically reported to the Strait API during LLM interactions.
 */
export type StraitProviderOptions = {
  readonly reportUsage?: boolean | undefined;
  readonly logToolCalls?: boolean | undefined;
  readonly streamToStrait?: boolean | undefined;
  readonly providerName?: string | undefined;
};
