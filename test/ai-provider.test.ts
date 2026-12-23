import { describe, expect, test } from "bun:test";
import { createStraitProvider } from "../src/ai/provider";
import { recordingContext } from "./support/recording-context";

const mockUsage = (input: number, output: number) => ({
  inputTokens: {
    total: input,
    noCache: undefined,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: {
    total: output,
    noCache: undefined,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
});

const emptyGenResult = {
  content: [],
  finishReason: "stop" as const,
  warnings: [],
  usage: mockUsage(0, 0),
};

describe("createStraitProvider", () => {
  test("wrapGenerate logs usage and reports its cost after doGenerate", async () => {
    const { ctx, record } = recordingContext("run_ai");
    const provider = createStraitProvider(ctx, {
      providerName: "openai",
      costMicrousd: (usage) => usage.inputTokens * 2 + usage.outputTokens * 4,
    });

    const mockResult = {
      content: [],
      finishReason: "stop" as const,
      warnings: [],
      usage: mockUsage(100, 50),
    };

    const result = await provider.wrapGenerate?.({
      doGenerate: (async () => mockResult) as never,
      doStream: (async () => ({ stream: new ReadableStream() })) as never,
      params: {} as never,
      model: {} as never,
    });

    expect(result).toBe(mockResult as unknown as typeof result);
    const seen = await record();
    expect(seen.events).toEqual([
      {
        type: "log",
        level: "info",
        message: "model usage",
        data: { provider: "openai", inputTokens: 100, outputTokens: 50 },
      },
    ]);
    expect(seen.named("reportCost")).toEqual([400]);
  });

  test.each([
    { logToolInputs: undefined, given: {} },
    { logToolInputs: false, given: {} },
    { logToolInputs: true, given: { input: { query: "caf\u00e9" } } },
  ])(
    "wrapGenerate logs the name and the size of each tool call, and its input with logToolInputs: $logToolInputs",
    async ({ logToolInputs, given }) => {
      const { ctx, record } = recordingContext("run_ai");
      const provider = createStraitProvider(ctx, {
        providerName: "anthropic",
        logToolInputs,
      });

      await provider.wrapGenerate?.({
        doGenerate: (async () => ({
          content: [
            {
              type: "tool-call" as const,
              toolCallId: "tc_1",
              toolName: "search",
              input: JSON.stringify({ query: "caf\u00e9" }),
            },
            {
              type: "tool-call" as const,
              toolCallId: "tc_2",
              toolName: "calculate",
              input: JSON.stringify({ expression: "1+1" }),
            },
          ],
          finishReason: "tool-calls" as const,
          warnings: [],
          usage: mockUsage(50, 25),
        })) as never,
        doStream: (async () => ({ stream: new ReadableStream() })) as never,
        params: {} as never,
        model: {} as never,
      });

      const tools = (await record()).events.filter((event) =>
        event.message?.startsWith("tool call")
      );
      expect(tools).toHaveLength(2);
      expect(tools[0]?.data).toEqual({
        toolName: "search",
        inputBytes: 17,
        ...given,
      });
      expect(tools[1]?.message).toBe("tool call calculate");
    }
  );

  test("wrapGenerate skips usage when reportUsage is false", async () => {
    const { ctx, record } = recordingContext("run_ai");
    const provider = createStraitProvider(ctx, { reportUsage: false });

    await provider.wrapGenerate?.({
      doGenerate: (async () => ({
        content: [
          {
            type: "tool-call" as const,
            toolCallId: "tc_1",
            toolName: "test",
            input: "{}",
          },
        ],
        finishReason: "tool-calls" as const,
        warnings: [],
        usage: mockUsage(100, 50),
      })) as never,
      doStream: (async () => ({ stream: new ReadableStream() })) as never,
      params: {} as never,
      model: {} as never,
    });

    const seen = await record();
    expect(
      seen.events.filter((event) => event.message === "model usage")
    ).toHaveLength(0);
    expect(
      seen.events.filter((event) => event.message === "tool call test")
    ).toHaveLength(1);
    expect(seen.named("reportCost")).toHaveLength(0);
  });

  test("wrapGenerate skips tool call logging when logToolCalls is false", async () => {
    const { ctx, record } = recordingContext("run_ai");
    const provider = createStraitProvider(ctx, { logToolCalls: false });

    await provider.wrapGenerate?.({
      doGenerate: (async () => ({
        content: [
          {
            type: "tool-call" as const,
            toolCallId: "tc_1",
            toolName: "test",
            input: "{}",
          },
        ],
        finishReason: "tool-calls" as const,
        warnings: [],
        usage: mockUsage(100, 50),
      })) as never,
      doStream: (async () => ({ stream: new ReadableStream() })) as never,
      params: {} as never,
      model: {} as never,
    });

    const seen = await record();
    expect(
      seen.events.filter((event) => event.message === "model usage")
    ).toHaveLength(1);
    expect(
      seen.events.filter((event) => event.message === "tool call test")
    ).toHaveLength(0);
  });

  test("wrapStream forwards text chunks to ctx.chunk", async () => {
    const { ctx, record } = recordingContext("run_ai");
    const provider = createStraitProvider(ctx, { providerName: "openai" });

    const chunks = [
      { type: "text-delta" as const, id: "t_1", delta: "Hello" },
      { type: "text-delta" as const, id: "t_2", delta: " world" },
      {
        type: "finish" as const,
        usage: mockUsage(0, 0),
        finishReason: "stop" as const,
      },
    ];

    const mockStream = new ReadableStream({
      start(controller) {
        for (const chunk of chunks) {
          controller.enqueue(chunk);
        }
        controller.close();
      },
    });

    // biome-ignore lint/style/noNonNullAssertion: test assertion
    const result = await provider.wrapStream!({
      doStream: (async () => ({ stream: mockStream })) as never,
      doGenerate: (async () => emptyGenResult) as never,
      params: {} as never,
      model: {} as never,
    });

    // Consume the stream to trigger the transform
    const reader = result.stream.getReader();
    const readChunks: unknown[] = [];
    while (true) {
      // biome-ignore lint/performance/noAwaitInLoops: sequential by design
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      readChunks.push(value);
    }

    // Wait for fire-and-forget promises to settle
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(readChunks).toHaveLength(3);
    const sent = (await record()).named("chunk");
    expect(sent).toEqual([
      { chunk: "Hello" },
      { chunk: " world" },
      { chunk: "", done: true },
    ]);
  });

  test("wrapStream skips streaming when streamToStrait is false", async () => {
    const { ctx, record } = recordingContext("run_ai");
    const provider = createStraitProvider(ctx, { streamToStrait: false });

    const mockStream = new ReadableStream({
      start(controller) {
        controller.enqueue({
          type: "text-delta" as const,
          id: "t_1",
          delta: "Hello",
        });
        controller.close();
      },
    });

    // biome-ignore lint/style/noNonNullAssertion: test assertion
    const result = await provider.wrapStream!({
      doStream: (async () => ({ stream: mockStream })) as never,
      doGenerate: (async () => emptyGenResult) as never,
      params: {} as never,
      model: {} as never,
    });

    // Stream should be the original (not transformed)
    const reader = result.stream.getReader();
    while (true) {
      // biome-ignore lint/performance/noAwaitInLoops: sequential by design
      const { done } = await reader.read();
      if (done) {
        break;
      }
    }

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect((await record()).named("chunk")).toHaveLength(0);
  });
});
