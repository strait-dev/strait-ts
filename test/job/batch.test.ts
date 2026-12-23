/**
 * A job with a batch: its handler gets a list, whatever started the run, on `serve()`, on a worker and in `testJob`. A
 * trigger of such a job sends one input and may give no run yet.
 */
import { describe, expect, test } from "bun:test";
import { z } from "zod";
import {
  createClient,
  defineApp,
  defineJob,
  defineWorkflow,
} from "../../src/index";
import { serve } from "../../src/serve/index";
import { testJob, testWorkflow } from "../../src/testing/index";
import { API_KEY } from "../client/flavors";
import { SECRET, signedRequest } from "../serve/harness";
import { answer, withApi } from "../support/contract-api";
import { sample } from "../support/contract-schema";

const seen: unknown[] = [];
const index = defineJob(
  {
    slug: "index",
    input: z.object({
      id: z.string(),
      at: z.codec(z.string(), z.number(), { decode: Number, encode: String }),
    }),
    batch: { window: "10s", maxSize: 100 },
  },
  (inputs) => {
    seen.push(inputs);
    const sum = inputs.reduce((n, { at }) => n + at, 0);
    return { count: inputs.length, sum };
  }
);
/** A job whose one input has the shape of a collected payload. */
const orders = defineJob(
  {
    slug: "orders",
    input: z.object({ items: z.array(z.string()) }),
    batch: { window: "10s" },
  },
  (inputs) => inputs.map(({ items }) => items.length)
);

const callOf = async (
  job: string,
  payload: unknown
): Promise<{ readonly body: unknown; readonly status: number }> => {
  const handler = serve({
    jobs: [index, orders],
    signingSecret: SECRET,
    logger: false,
    env: {},
  });
  const response = await handler(
    await signedRequest({ job, body: JSON.stringify(payload) })
  );
  return { status: response.status, body: await response.json() };
};

describe("the handler of a job with a batch", () => {
  test("gets every collected input, decoded, on serve()", async () => {
    expect(
      await callOf("index", {
        items: [
          { id: "a", at: "1" },
          { id: "b", at: "2" },
        ],
      })
    ).toEqual({ status: 200, body: { count: 2, sum: 3 } });
    expect(seen.at(-1)).toEqual([
      { id: "a", at: 1 },
      { id: "b", at: 2 },
    ]);
  });

  test("gets a list of one for a run of a schedule, which has one input", async () => {
    expect(await callOf("index", { id: "a", at: "5" })).toEqual({
      status: 200,
      body: { count: 1, sum: 5 },
    });
  });

  test("a wrong input names its place in the list, and the handler does not run", async () => {
    const before = seen.length;
    const { body, status } = await callOf("index", {
      items: [
        { id: "a", at: "1" },
        { id: 2, at: "1" },
      ],
    });
    expect(status).toBe(422);
    expect(JSON.stringify(body)).toContain("items.1.id");
    expect(seen.length).toBe(before);
  });

  test("an input that itself is { items } is one input or a collected one, as the schema says", async () => {
    expect((await callOf("orders", { items: ["a", "b"] })).body).toEqual([2]);
    expect(
      (await callOf("orders", { items: [{ items: ["a"] }, { items: [] }] }))
        .body
    ).toEqual([1, 0]);
  });

  test("runs the same on the path of the worker and in testJob", async () => {
    expect(await testJob(index, { id: "a", at: "7" })).toMatchObject({
      status: "completed",
      output: { count: 1, sum: 7 },
    });
  });
});

describe("a trigger of a job that holds its triggers", () => {
  const debounced = defineJob(
    { slug: "reindex", input: z.object({ id: z.string() }), debounce: "30s" },
    () => null
  );
  const found = (slug: string) => () =>
    answer(200, {
      data: [sample("Job", { id: `job_${slug}`, slug })],
      has_more: false,
    });

  test.each([
    ["batch", index, { id: "a", at: "1" }, "buffered"],
    ["debounce", debounced, { id: "a" }, "debounced"],
  ] as const)(
    "with a %s gives no run yet, and no error",
    async (by, job, input, flag) => {
      await withApi(
        {
          "list-jobs": found(job.slug),
          "trigger-job": () =>
            answer(201, { idempotency_hit: false, [flag]: true }),
        },
        async (api) => {
          const app = defineApp({ jobs: [index, debounced] });
          const strait = createClient<typeof app>({
            apiUrl: api.url,
            apiKey: API_KEY,
          });
          const waiting = { started: false, bufferedBy: by };
          expect(
            await strait.trigger(job as typeof index, input as never)
          ).toEqual(waiting as never);
          // The types of the app say so too, and a reader has no code to ask.
          expect(
            await strait.app.jobs[job.slug].trigger(input as never)
          ).toEqual(waiting as never);
          // Each input is sent alone: the bulk route has no answer for one that waits.
          expect(
            await strait.triggerMany(
              job as typeof index,
              [input, input] as never
            )
          ).toEqual([waiting, waiting] as never);
          for (const { body } of api.of("trigger-job")) {
            expect(body).toMatchObject({ payload: input });
          }
          expect(api.of("trigger-job")).toHaveLength(4);
          expect(api.of("bulk-trigger-job")).toEqual([]);
        }
      );
    }
  );
});

test("testWorkflow takes the retry policy of the workflow", async () => {
  const flow = defineWorkflow(
    { slug: "flow", retry: { maxAttempts: 2, initialDelay: "10m" } },
    (_: null, step) =>
      step.run("pay", () => {
        throw new Error("declined");
      })
  );
  const now = "2030-01-01T00:00:00.000Z";
  const own = await testWorkflow(flow, { input: null, now }).drive();
  expect(own.waits).toMatchObject([
    { kind: "retry", at: "2030-01-01T00:10:00.000Z" },
  ]);
  const given = await testWorkflow(flow, {
    input: null,
    now,
    retry: { initialDelay: "1m" },
  }).drive();
  expect(given.waits).toMatchObject([
    { kind: "retry", at: "2030-01-01T00:01:00.000Z" },
  ]);
});
