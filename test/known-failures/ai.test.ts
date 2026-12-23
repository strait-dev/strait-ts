/**
 * `@strait/ts/ai` and `ctx.reportCost` over real HTTP. The tests with an id were bugs in `test/known-failures.json`.
 */
import { describe, expect, test } from "bun:test";
import { sleep } from "bun";
import { createStraitProvider } from "../../src/ai/provider";
import { RunId } from "../../src/client/ids";
import { createClient } from "../../src/client/promise";
import type { RunContext } from "../../src/job/promise";
import { createRunContextFromClient } from "../../src/job/promise";
import type { ContractApi, Handler } from "../support/contract-api";
import { answer, withApi } from "../support/contract-api";
import { sample } from "../support/contract-schema";
import { recordingContext } from "../support/recording-context";

const RUN_ID = RunId("run_1");
const ok = answer(200, sample("StatusAnswer"));

/** Runs `use` with a run context on a local API. */
const withContext = <T>(
  use: (ctx: RunContext, api: ContractApi) => Promise<T>,
  handlers: Readonly<Record<string, Handler>> = {}
): Promise<T> =>
  withApi(
    {
      "sdk-create-chunk": () => ok,
      "sdk-create-events": () => answer(201, sample("SDKEventsResponse")),
      "sdk-report-cost": () => answer(200, sample("SDKCostResponse")),
      ...handlers,
    },
    (api) => {
      const client = createClient({ apiUrl: api.url, apiKey: "rt_test" });
      return use(
        createRunContextFromClient(client, RUN_ID, { attempt: 1 }),
        api
      );
    }
  );

const USAGE = { inputTokens: { total: 100 }, outputTokens: { total: 50 } };

type Middleware = ReturnType<typeof createStraitProvider>;

/** The middleware around a model that streams these parts. */
const streamOf = async (middleware: Middleware, parts: readonly unknown[]) => {
  const result = await middleware.wrapStream?.({
    doStream: () =>
      Promise.resolve({
        stream: new ReadableStream({
          start: (controller) => {
            for (const part of parts) {
              controller.enqueue(part);
            }
            controller.close();
          },
        }),
      }),
  } as never);
  if (result === undefined) {
    throw new Error("the middleware has no wrapStream");
  }
  return result.stream;
};

const texts = (deltas: readonly string[]) => [
  ...deltas.map((delta, index) => ({
    type: "text-delta",
    id: `${index}`,
    delta,
  })),
  { type: "finish", finishReason: "stop", usage: USAGE },
];

/** A model stream of these texts, read to its end through the middleware. */
const readStream = async (ctx: RunContext, deltas: readonly string[]) => {
  const middleware = createStraitProvider(ctx, {
    costMicrousd: () => 700,
    logToolCalls: false,
  });
  return Array.fromAsync(await streamOf(middleware, texts(deltas)));
};

const costs = (api: ContractApi) =>
  api
    .of("sdk-report-cost")
    .map(
      ({ body }) => (body as { readonly cost_microusd: number }).cost_microusd
    );

const logs = (api: ContractApi) =>
  api
    .of("sdk-create-events")
    .flatMap(
      ({ body }) =>
        (body as { readonly events: readonly { readonly message: string }[] })
          .events
    )
    .map((event) => event.message);

describe("the cost of an execution", () => {
  test("[ai-cost-total] the cost sent after each model call is the total of the execution, as the contract asks", () =>
    withContext(async (ctx, api) => {
      const middleware = createStraitProvider(ctx, {
        costMicrousd: ({ inputTokens }) => inputTokens,
      });
      for (const total of [100, 250]) {
        // biome-ignore lint/performance/noAwaitInLoops: one model call after the other
        await middleware.wrapGenerate?.({
          doGenerate: () =>
            Promise.resolve({
              content: [],
              usage: { inputTokens: { total }, outputTokens: { total: 0 } },
            }),
        } as never);
      }
      await ctx.reportCost(50);
      expect(costs(api)).toEqual([100, 350, 400]);
    }));

  test("reports at the same time lose nothing and never go backwards, though the first one is slow", async () => {
    const stored: number[] = [];
    await withContext(
      async (ctx) => {
        await Promise.all([1, 2, 3, 4, 5].map((cost) => ctx.reportCost(cost)));
      },
      {
        "sdk-report-cost": async ({ body }, count) => {
          await sleep(count === 0 ? 40 : 1);
          stored.push(
            (body as { readonly cost_microusd: number }).cost_microusd
          );
          return answer(200, sample("SDKCostResponse"));
        },
      }
    );
    expect(stored.at(-1)).toBe(15);
    expect(stored).toEqual([...stored].sort((a, b) => a - b));
  });

  test("a cost whose report failed goes with the next one", async () => {
    await withContext(
      async (ctx, api) => {
        expect(
          await ctx.reportCost(10).then(
            () => "sent",
            () => "failed"
          )
        ).toBe("failed");
        await ctx.reportCost(5);
        expect(costs(api).at(-1)).toBe(15);
      },
      {
        "sdk-report-cost": (_call, count) =>
          count === 0
            ? answer(400, sample("ErrorResponse"))
            : answer(200, sample("SDKCostResponse")),
      }
    );
  });

  test("fractions are summed before they are rounded", () =>
    withContext(async (ctx, api) => {
      await ctx.reportCost(0.4);
      await ctx.reportCost(0.4);
      await ctx.reportCost(0.4);
      expect(costs(api)).toEqual([0, 1, 1]);
    }));

  test("a report that fails does not fail the call of the model", () =>
    withContext(
      async (ctx, api) => {
        const middleware = createStraitProvider(ctx, { costMicrousd: () => 7 });
        const result = { content: [], usage: USAGE };
        const given = await middleware.wrapGenerate?.({
          doGenerate: () => Promise.resolve(result),
        } as never);
        expect(given as unknown).toBe(result);
        await sleep(20);
        expect(logs(api)).toContain(
          "the cost of a model call could not be reported"
        );
      },
      { "sdk-report-cost": () => answer(400, sample("ErrorResponse")) }
    ));
});

describe("a stream of the model", () => {
  test("[ai-stream-usage] a streamed model call reports its cost, as one that is not streamed does", () =>
    withContext(async (ctx, api) => {
      await readStream(ctx, ["a"]);
      expect(costs(api)).toEqual([700]);
      await sleep(20);
      expect(logs(api)).toEqual(["model usage"]);
    }));

  test("[ai-chunk-order] text chunks arrive in order with done last, though the first one is slow", async () => {
    const stored: { readonly chunk: string; readonly done?: boolean }[] = [];
    await withContext((ctx) => readStream(ctx, ["one ", "two ", "three"]), {
      "sdk-create-chunk": async ({ body }, count) => {
        // The first request is slow, as on a new connection. Strait has the chunk when it answers.
        await sleep(count === 0 ? 60 : 1);
        stored.push(body as { readonly chunk: string });
        return ok;
      },
    });
    // What comes while a request is on its way goes in the next one, joined.
    expect(stored).toEqual([
      { chunk: "one " },
      { chunk: "two three" },
      { chunk: "", done: true },
    ]);
  });

  test("a slow network does not hold the text", () =>
    withContext(
      async (ctx) => {
        const middleware = createStraitProvider(ctx);
        const started = performance.now();
        const reader = (
          await streamOf(middleware, texts(["a", "b", "c"]))
        ).getReader();
        for (let part = 0; part < 4; part += 1) {
          // biome-ignore lint/performance/noAwaitInLoops: a stream gives one part after the other
          await reader.read();
        }
        expect(performance.now() - started).toBeLessThan(150);
        await reader.read();
      },
      {
        "sdk-create-chunk": async () => {
          await sleep(200);
          return ok;
        },
      }
    ));

  test("a long text goes in chunks of at most 16 Ki characters that cut no character", async () => {
    const sent: string[] = [];
    const long = `${"x".repeat(16_383)}\u{1f680}${"y".repeat(10)}`;
    await withContext((ctx) => readStream(ctx, [long]), {
      "sdk-create-chunk": ({ body }) => {
        sent.push((body as { readonly chunk: string }).chunk);
        return ok;
      },
    });
    expect(sent.map((chunk) => chunk.length)).toEqual([16_383, 12, 0]);
    expect(sent.join("")).toBe(long);
  });

  test("chunks that fail never break the stream, and are logged once", () =>
    withContext(
      async (ctx, api) => {
        const parts = await readStream(ctx, ["a", "b", "c"]);
        expect(parts).toHaveLength(4);
        await sleep(20);
        expect(
          logs(api).filter((line) => line === "a text chunk could not be sent")
        ).toHaveLength(1);
      },
      { "sdk-create-chunk": () => answer(400, sample("ErrorResponse")) }
    ));

  test("an error of the model reaches the reader, after the text and the last chunk were sent", () =>
    withContext(async (ctx, api) => {
      const middleware = createStraitProvider(ctx);
      let part = 0;
      const result = await middleware.wrapStream?.({
        doStream: () =>
          Promise.resolve({
            stream: new ReadableStream({
              pull: (controller) => {
                part += 1;
                if (part === 1) {
                  controller.enqueue({
                    type: "text-delta",
                    id: "0",
                    delta: "a",
                  });
                } else {
                  controller.error(new Error("the model stopped"));
                }
              },
            }),
          }),
      } as never);
      const read = await Array.fromAsync(
        result?.stream as ReadableStream<unknown>
      ).catch((error: Error) => error.message);
      expect(read).toBe("the model stopped");
      expect(api.of("sdk-create-chunk").map(({ body }) => body)).toEqual([
        { chunk: "a" },
        { chunk: "", done: true },
      ]);
    }));

  test("a reader that stops early still ends the chunks, once", () =>
    withContext(async (ctx, api) => {
      const middleware = createStraitProvider(ctx);
      const reader = (
        await streamOf(middleware, texts(["a", "b"]))
      ).getReader();
      await reader.read();
      await reader.cancel("enough");
      expect(api.of("sdk-create-chunk").map(({ body }) => body)).toEqual([
        { chunk: "a" },
        { chunk: "", done: true },
      ]);
    }));
});

describe("the tool calls of a streamed answer", () => {
  const parts = [
    {
      type: "tool-call",
      toolCallId: "1",
      toolName: "search",
      input: '{"q":"secret"}',
    },
    { type: "finish", finishReason: "tool-calls", usage: USAGE },
  ];
  /** The log lines about tools after a stream, with nothing else on. */
  const toolLogs = async (
    options: Parameters<typeof createStraitProvider>[1]
  ) => {
    const { ctx, record } = recordingContext();
    const middleware = createStraitProvider(ctx, {
      reportUsage: false,
      streamToStrait: false,
      ...options,
    });
    expect(await Array.fromAsync(await streamOf(middleware, parts))).toEqual(
      parts as never
    );
    const { events } = await record();
    return events.map(({ data, message }) => ({ data, message }));
  };

  test("the name and the size of the input are logged, as without a stream", async () => {
    expect(await toolLogs({})).toEqual([
      {
        message: "tool call search",
        data: { toolName: "search", inputBytes: 14 },
      },
    ]);
  });

  test("the input is logged only with logToolInputs, and nothing with logToolCalls: false", async () => {
    expect(await toolLogs({ logToolInputs: true })).toMatchObject([
      { data: { input: { q: "secret" } } },
    ]);
    expect(await toolLogs({ logToolCalls: false })).toEqual([]);
  });
});
