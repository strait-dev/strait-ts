/**
 * Configuration for the Strait AI SDK v6 provider middleware.
 *
 * Controls which telemetry signals (usage, tool calls, streaming) are
 * automatically reported to the Strait API during LLM interactions.
 */
export type StraitProviderOptions = {
  readonly reportUsage?: boolean;
  readonly logToolCalls?: boolean;
  readonly streamToStrait?: boolean;
  readonly providerName?: string;
};
