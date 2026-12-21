/**
 * The options of the AI SDK middleware: which signals of a model call it sends to the run.
 *
 * @example
 * ```ts
 * import type { StraitProviderOptions } from "@strait/ts/ai";
 *
 * const options: StraitProviderOptions = {
 *   providerName: "openai",
 *   costMicrousd: (usage) => usage.inputTokens * 2.5 + usage.outputTokens * 10,
 * };
 * ```
 */
export interface StraitProviderOptions {
  /** The cost of a call in millionths of a US dollar, added to the run's cost. Default: no cost is reported. */
  readonly costMicrousd?: ((usage: TokenUsage) => number) | undefined;
  /** Log each tool call of the model to the run's timeline. Default true. */
  readonly logToolCalls?: boolean | undefined;
  /** The name of the provider, in the logs. Default `unknown`. */
  readonly providerName?: string | undefined;
  /** Log the token usage of each call to the run's timeline. Default true. */
  readonly reportUsage?: boolean | undefined;
  /** Send the text of a streamed answer as chunks of the run. Default true. */
  readonly streamToStrait?: boolean | undefined;
}

/**
 * The tokens of one model call.
 *
 * @example
 * ```ts
 * import type { TokenUsage } from "@strait/ts/ai";
 *
 * const total = (usage: TokenUsage) => usage.inputTokens + usage.outputTokens;
 * ```
 */
export interface TokenUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
}
