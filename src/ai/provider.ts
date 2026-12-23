import type { LanguageModelMiddleware } from "ai";
import { Effect, Option, Schema } from "effect";
import type { RunContext } from "../job/promise";
import type { StraitProviderOptions } from "./types";

/**
 * AI SDK language model middleware, extended to avoid tsgo portability issues.
 *
 * @example
 * ```ts
 * import { createStraitProvider, type StraitMiddleware } from "@strait/ts/ai";
 *
 * const middleware: StraitMiddleware = createStraitProvider(ctx);
 * ```
 */
export interface StraitMiddleware extends LanguageModelMiddleware {}

type V3Usage = {
  readonly inputTokens?: { readonly total?: number | undefined } | undefined;
  readonly outputTokens?: { readonly total?: number | undefined } | undefined;
};

type V3ContentItem = {
  readonly type: string;
  readonly toolName?: string | undefined;
  readonly input?: string | undefined;
};

/** Logs a failure of a report. It never throws, so a report never breaks the call of the model. */
const logFailure = (ctx: RunContext, what: string, error: unknown): void => {
  ctx.log.warn(what, {
    error: error instanceof Error ? error.message : String(error),
  });
};

const reportUsageOf = async (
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

const handleUsageReport = (
  usage: V3Usage,
  options: StraitProviderOptions | undefined,
  ctx: RunContext
): Promise<void> =>
  reportUsageOf(usage, options, ctx).catch((error: unknown) =>
    logFailure(ctx, "the cost of a model call could not be reported", error)
  );

const parseJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Unknown)
);

const parseToolInput = (raw: string): unknown =>
  Option.getOrUndefined(parseJson(raw));

const encoder = new TextEncoder();

/** Logs the name of each tool call and the size of its input, and the input itself only when it was asked for. */
const handleToolCallLogging = (
  content: readonly V3ContentItem[],
  withInput: boolean,
  ctx: RunContext
) => {
  for (const item of content) {
    if (item.type === "tool-call" && item.toolName) {
      const raw = typeof item.input === "string" ? item.input : "";
      ctx.log.info(`tool call ${item.toolName}`, {
        toolName: item.toolName,
        inputBytes: encoder.encode(raw).length,
        ...(withInput ? { input: parseToolInput(raw) } : {}),
      });
    }
  }
};

/** Sends the text of one stream as chunks of the run. */
interface ChunkSender {
  /** Sends what is left, then the last chunk. It never rejects. */
  readonly end: () => Promise<void>;
  /** Takes text and returns at once. */
  readonly push: (text: string) => void;
}

/** The most characters of one chunk. */
const BATCH_CHARACTERS = 16_384;

/** The start of a text that fits one chunk. It does not cut a character of two code units. */
const firstBatch = (text: string): string => {
  const last = text.charCodeAt(BATCH_CHARACTERS - 1);
  const isCut = last >= 0xd8_00 && last <= 0xdb_ff;
  return text.slice(0, isCut ? BATCH_CHARACTERS - 1 : BATCH_CHARACTERS);
};

/**
 * Sends text in order, one request at a time: the text that comes while a request is on its way goes in the next one,
 * joined. A failure drops its text, is logged once for the stream, and the text after it still goes.
 */
const makeChunkSender = (ctx: RunContext): ChunkSender => {
  let waiting = "";
  let sending: Promise<void> | undefined;
  let failed = false;

  const send = async (text: string, done: boolean) => {
    try {
      await (done ? ctx.chunk(text, { done }) : ctx.chunk(text));
    } catch (error) {
      if (!failed) {
        failed = true;
        logFailure(ctx, "a text chunk could not be sent", error);
      }
    }
  };
  const drain = async () => {
    while (waiting !== "") {
      const text = firstBatch(waiting);
      waiting = waiting.slice(text.length);
      // biome-ignore lint/performance/noAwaitInLoops: one request after the other keeps the text in order
      await send(text, false);
    }
    sending = undefined;
  };
  return {
    push: (text) => {
      waiting += text;
      if (waiting !== "") {
        sending ??= drain();
      }
    },
    end: async () => {
      await sending;
      await send("", true);
    },
  };
};

/** How long the end of a stream waits for its last reports, in milliseconds. */
const END_WAIT_MS = 5000;

/** Waits for the reports, but not for ever: a network that hangs does not hold the end of the stream. */
const endWithin = (reports: Promise<unknown>, ms: number): Promise<void> =>
  Effect.runPromise(
    Effect.raceFirst(
      Effect.promise(() => reports),
      Effect.sleep(ms)
    ).pipe(Effect.asVoid)
  );

/** The stream as it is, while `see` reads each part and `end` runs once, before the reader sees the end. */
const watched = <Part>(
  stream: ReadableStream<Part>,
  see: (part: Part) => void,
  end: () => Promise<void>
): ReadableStream<Part> => {
  const reader = stream.getReader();
  let ending: Promise<void> | undefined;
  const endOnce = () => {
    ending ??= end();
    return ending;
  };
  return new ReadableStream<Part>(
    {
      pull: async (controller) => {
        let read: Awaited<ReturnType<typeof reader.read>>;
        try {
          read = await reader.read();
        } catch (error) {
          await endOnce();
          controller.error(error);
          return;
        }
        if (read.done) {
          await endOnce();
          controller.close();
          return;
        }
        see(read.value);
        controller.enqueue(read.value);
      },
      cancel: async (reason) => {
        await Promise.all([reader.cancel(reason), endOnce()]);
      },
    },
    { highWaterMark: 0 }
  );
};

/**
 * An AI SDK language model middleware that reports each call of the model to the run: its token usage and cost,
 * its tool calls as log lines, and the text of a streamed answer as chunks, in order. A report that fails is logged and
 * never fails the call. The chunks do not hold the model; the end of a stream waits up to 5 seconds for the last ones.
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
  const logToolInputs = options?.logToolInputs ?? false;
  const streamToStrait = options?.streamToStrait ?? true;

  return {
    specificationVersion: "v3",

    wrapGenerate: async ({ doGenerate }) => {
      const result = await doGenerate();

      if (reportUsage && result.usage) {
        await handleUsageReport(result.usage, options, ctx);
      }

      if (logToolCalls && result.content) {
        handleToolCallLogging(result.content, logToolInputs, ctx);
      }

      return result;
    },

    wrapStream: async ({ doStream }) => {
      const result = await doStream();
      if (!(streamToStrait || reportUsage || logToolCalls)) {
        return result;
      }
      const chunks = streamToStrait ? makeChunkSender(ctx) : undefined;
      let usage: V3Usage | undefined;
      const stream = watched(
        result.stream,
        (part) => {
          if (part.type === "text-delta") {
            chunks?.push(part.delta);
          } else if (part.type === "finish") {
            ({ usage } = part);
          } else if (logToolCalls) {
            // As a call without a stream, once the model wrote the whole input.
            handleToolCallLogging([part], logToolInputs, ctx);
          }
        },
        () =>
          endWithin(
            Promise.all([
              chunks?.end(),
              reportUsage && usage !== undefined
                ? handleUsageReport(usage, options, ctx)
                : undefined,
            ]),
            END_WAIT_MS
          )
      );
      return { ...result, stream };
    },
  };
};
