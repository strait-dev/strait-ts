import type { LanguageModel } from "ai";
import { wrapLanguageModel } from "ai";

import type { RunContext } from "../job/promise";
import { createStraitProvider } from "./provider";
import type { StraitProviderOptions } from "./types";

/**
 * Wraps an AI SDK v6 language model with Strait middleware for automatic
 * cost tracking, tool call recording, and streaming.
 *
 * This is the simplest way to integrate Strait observability into any
 * AI SDK call. The wrapped model automatically reports token usage,
 * logs tool calls, and relays streaming chunks to the Strait API.
 *
 * @param model - Any AI SDK v6 LanguageModel (OpenAI, Anthropic, Google, etc.)
 * @param ctx - The Strait RunContext for the current job execution.
 * @param options - Optional middleware configuration.
 * @returns A wrapped LanguageModel that reports telemetry to Strait.
 *
 * @example
 * ```ts
 * import { withStrait } from "@strait/ts/ai";
 * import { openai } from "@ai-sdk/openai";
 * import { generateText } from "ai";
 *
 * const result = await generateText({
 *   model: withStrait(openai("gpt-4o"), ctx),
 *   prompt: "Summarize this document...",
 * });
 * // Automatically reports: token usage, tool calls, streaming chunks
 * ```
 *
 * @example
 * ```ts
 * // With streaming
 * import { openai } from "@ai-sdk/openai";
 * import { streamText } from "ai";
 * import { withStrait } from "@strait/ts/ai";
 *
 * const result = await streamText({
 *   model: withStrait(openai("gpt-4o"), ctx, { providerName: "openai" }),
 *   prompt: "Write a story...",
 * });
 *
 * for await (const chunk of result.textStream) {
 *   process.stdout.write(chunk);
 * }
 * ```
 *
 * @example
 * ```ts
 * // With structured output
 * import { openai } from "@ai-sdk/openai";
 * import { generateObject } from "ai";
 * import { withStrait } from "@strait/ts/ai";
 * import { z } from "zod";
 *
 * const result = await generateObject({
 *   model: withStrait(openai("gpt-4o"), ctx),
 *   schema: z.object({ summary: z.string(), sentiment: z.enum(["positive", "negative", "neutral"]) }),
 *   prompt: "Analyze this review...",
 * });
 * ```
 */
export const withStrait = (
  model: LanguageModel,
  ctx: RunContext,
  options?: StraitProviderOptions
): LanguageModel =>
  wrapLanguageModel({
    model: model as Parameters<typeof wrapLanguageModel>[0]["model"],
    middleware: createStraitProvider(ctx, options),
  });
