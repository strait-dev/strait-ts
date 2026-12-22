/**
 * Bugs of `@strait/ts/ai` and of `ctx.reportCost` that are not fixed yet, over real HTTP. See
 * `test/support/known-failure.ts`.
 */

import { expect } from "bun:test";
import { sleep } from "bun";
import { createStraitProvider } from "../../src/ai/provider";
import { RunId } from "../../src/client/ids";
import { createClient } from "../../src/client/promise";
import type { RunContext } from "../../src/job/promise";
import { createRunContextFromClient } from "../../src/job/promise";
import type { ContractApi, Handler } from "../support/contract-api";
import { answer, withApi } from "../support/contract-api";
import { sample } from "../support/contract-schema";
import { knownFailure } from "../support/known-failure";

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
      const client = createClient({ baseUrl: api.url, apiKey: "rt_test" });
      return use(
        createRunContextFromClient(client, RUN_ID, { attempt: 1 }),
        api
      );
    }
  );

const USAGE = { inputTokens: { total: 100 }, outputTokens: { total: 50 } };

/** A model stream of these texts, read to its end through the middleware. */
const readStream = async (ctx: RunContext, texts: readonly string[]) => {
  const middleware = createStraitProvider(ctx, {
    costMicrousd: () => 700,
    logToolCalls: false,
  });
  const result = await middleware.wrapStream?.({
    doStream: () =>
      Promise.resolve({
        stream: new ReadableStream({
          start: (controller) => {
            for (const [index, delta] of texts.entries()) {
              controller.enqueue({ type: "text-delta", id: `${index}`, delta });
            }
            controller.enqueue({
              type: "finish",
              finishReason: "stop",
              usage: USAGE,
            });
            controller.close();
          },
        }),
      }),
  } as never);
  const reader = result?.stream.getReader();
  let read = await reader?.read();
  while (read?.done === false) {
    // biome-ignore lint/performance/noAwaitInLoops: a stream gives one part after the other
    read = await reader?.read();
  }
  await sleep(150);
};

knownFailure(
  "ai-cost-total",
  "the cost sent after each model call is the total of the execution, as the contract asks",
  {
    observe: () =>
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
        return api.of("sdk-report-cost").map((call) => call.body);
      }),
    today: (sent) =>
      expect(sent).toEqual([
        { cost_microusd: 100 },
        { cost_microusd: 250 },
        { cost_microusd: 50 },
      ]),
    wanted: (sent) =>
      expect(sent).toEqual([
        { cost_microusd: 100 },
        { cost_microusd: 350 },
        { cost_microusd: 400 },
      ]),
  }
);

knownFailure(
  "ai-stream-usage",
  "a streamed model call reports its cost, as one that is not streamed does",
  {
    observe: () =>
      withContext(async (ctx, api) => {
        await readStream(ctx, ["a"]);
        return api.of("sdk-report-cost").map((call) => call.body);
      }),
    today: (sent) => expect(sent).toEqual([]),
    wanted: (sent) => expect(sent).toEqual([{ cost_microusd: 700 }]),
  }
);

knownFailure(
  "ai-chunk-order",
  "text chunks arrive in order with done last, though the first one is slow",
  {
    observe: async () => {
      const stored: string[] = [];
      await withContext((ctx) => readStream(ctx, ["one ", "two ", "three"]), {
        "sdk-create-chunk": async ({ body }, count) => {
          // The first request is slow, as on a new connection. Strait has the chunk when it answers.
          await sleep(count === 0 ? 60 : 1);
          stored.push((body as { readonly chunk: string }).chunk);
          return ok;
        },
      });
      return stored;
    },
    today: (stored) => {
      expect(stored).toHaveLength(4);
      expect(stored.at(-1)).toBe("one ");
    },
    wanted: (stored) => {
      expect(stored.join("")).toBe("one two three");
      expect(stored.at(-1)).toBe("");
    },
  }
);
