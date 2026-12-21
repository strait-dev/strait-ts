import type { LanguageModelMiddleware } from "ai";
import { Option, Schema } from "effect";
import type { RunContext } from "../job/promise";
import type { StraitProviderOptions } from "./types";

/**
 * AI SDK v6 language model middleware, extended to avoid tsgo portability issues.
 *
 * @example
 * ```ts
 * import { createStraitProvider, type StraitMiddleware } from "@strait/ts/ai";
 *
 * const middleware: StraitMiddleware = createStraitProvider(ctx);
 * ```
 */
export interface StraitMiddleware extends LanguageModelMiddleware {}

const fireAndForget = (promise: Promise<unknown>) => {
  promise.catch(() => undefined);
};

type V3Usage = {
  readonly inputTokens?: { readonly total?: number | undefined } | undefined;
  readonly outputTokens?: { readonly total?: number | undefined } | undefined;
};

type V3ContentItem = {
  readonly type: string;
  readonly toolName?: string | undefined;
  readonly input?: string | undefined;
};

const handleUsageReport = async (
  usage: V3Usage,
  options: StraitProviderOptions | undefined,
  ctx: RunContext
) => {
  const tokens = {
    inputTokens: usage.inputTokens?.total ?? 0,
    outputTokens: usage.outputTokens?.total ?? 0,
  };
  ctx.log.info("model usage", {
    provider: options?.providerName ?? "unknown",
    ...tokens,
  });
  const cost = options?.costMicrousd?.(tokens);
  if (cost !== undefined && cost > 0) {
    await ctx.reportCost(cost);
  }
};

const parseJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Unknown)
);

const parseToolInput = (raw: string): unknown =>
  Option.getOrUndefined(parseJson(raw));

const handleToolCallLogging = (
  content: readonly V3ContentItem[],
  ctx: RunContext
) => {
  for (const item of content) {
    if (item.type === "tool-call" && item.toolName) {
      const parsed =
        typeof item.input === "string" ? parseToolInput(item.input) : undefined;
      ctx.log.info(`tool call ${item.toolName}`, {
        toolName: item.toolName,
        input: parsed,
      });
    }
  }
};

/**
 * An AI SDK language model middleware that reports each call of the model to the run: its token usage and cost,
 * its tool calls as log lines, and the text of a streamed answer as chunks. Each report is sent in the background
 * and never fails the call.
 *
 * @example
 * ```ts
 * import { openai } from "@ai-sdk/openai";
 * import { generateText, wrapLanguageModel } from "ai";
 * import { Schema } from "effect";
 * import { defineJob } from "@strait/ts";
 * import { createStraitProvider } from "@strait/ts/ai";
 *
 * export const summarize = defineJob(
 *   { slug: "summarize", input: Schema.Struct({ text: Schema.String }) },
 *   async (input, ctx) => {
 *     const model = wrapLanguageModel({ model: openai("gpt-4o-mini"), middleware: createStraitProvider(ctx) });
 *     const { text } = await generateText({ model, prompt: `Summarize: ${input.text}` });
 *     return { summary: text };
 *   },
 * );
 * ```
 */
export const createStraitProvider = (
  ctx: RunContext,
  options?: StraitProviderOptions
): StraitMiddleware => {
  const reportUsage = options?.reportUsage ?? true;
  const logToolCalls = options?.logToolCalls ?? true;
  const streamToStrait = options?.streamToStrait ?? true;

  return {
    specificationVersion: "v3",

    wrapGenerate: async ({ doGenerate }) => {
      const result = await doGenerate();

      if (reportUsage && result.usage) {
        await handleUsageReport(result.usage, options, ctx);
      }

      if (logToolCalls && result.content) {
        handleToolCallLogging(result.content, ctx);
      }

      return result;
    },

    wrapStream: async ({ doStream }) => {
      const result = await doStream();

      if (!streamToStrait) {
        return result;
      }

      const streamChunkFn = ctx.chunk;
      const originalStream = result.stream;

      const transformedStream = originalStream.pipeThrough(
        new TransformStream({
          transform(chunk, controller) {
            if (chunk.type === "text-delta" && "delta" in chunk) {
              fireAndForget(streamChunkFn(chunk.delta as string));
            }
            controller.enqueue(chunk);
          },
          flush() {
            fireAndForget(streamChunkFn("", { done: true }));
          },
        })
      );

      return { ...result, stream: transformedStream };
    },
  };
};
