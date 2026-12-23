/**
 * `triggerMany` over real HTTP in both flavors, against a local API that is checked with `contracts/openapi.json`: how
 * inputs are put in requests, the keys, and what the caller learns when some inputs do not get through.
 */
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { SecureRandom } from "effect/crypto";
import { FetchHttpClient } from "effect/http";
import { z } from "zod";
import type { BulkTriggerItem } from "../../src/client/_generated/types";
import { makeClient } from "../../src/client/client";
import { createClient } from "../../src/client/promise";
import { defineJob } from "../../src/index";
import { BULK_BYTES, BULK_ITEMS } from "../../src/trigger/many";
import type { TriggerManyItem } from "../../src/trigger/types";
import { defineWorkflow } from "../../src/workflow/index";
import { API_KEY, rejection } from "../client/flavors";
import type { Answer, Handler, SeenCall } from "../support/contract-api";
import { answer, drop, failure, raw, withApi } from "../support/contract-api";
import { sample } from "../support/contract-schema";

const copy = defineJob(
  { slug: "copy", input: z.object({ text: z.string() }) },
  () => null
);
const flow = defineWorkflow(
  { slug: "flow", input: z.object({ text: z.string() }) },
  async () => null
);

interface Given {
  readonly bufferedBy?: string;
  readonly id?: string;
  readonly started: boolean;
}
type Many = (
  definition: unknown,
  inputs: unknown,
  options?: object
) => Promise<readonly Given[]>;

const retry = { maxRetries: 1, maxDelay: 1 };
const promiseMany = (apiUrl: string): Many =>
  createClient({ apiKey: API_KEY, apiUrl, retry }).triggerMany as never;
const effectMany = (apiUrl: string): Many => {
  const client = Effect.runSync(
    makeClient({ apiKey: API_KEY, apiUrl, retry }).pipe(
      Effect.provide([FetchHttpClient.layer, SecureRandom.layerWebCrypto])
    )
  );
  const call = client.triggerMany as unknown as (
    ...args: readonly unknown[]
  ) => Effect.Effect<readonly Given[]>;
  return (...args) => Effect.runPromise(call(...args));
};

const itemsOf = ({ body }: SeenCall) =>
  (body as { readonly items: readonly BulkTriggerItem[] }).items;
/** The answer to a bulk trigger: the run of the key `k` is `run_k`. */
const bulkRuns = (call: SeenCall): Answer => {
  const items = itemsOf(call);
  return answer(200, {
    bulk_trigger_id: "bulk_1",
    created: items.length,
    total: items.length,
    results: items.map(({ idempotency_key }) => ({
      id: `run_${idempotency_key}`,
      status: "queued",
      idempotency_hit: false,
    })),
  });
};
/** The answer to a trigger of one job: the run of the key `k` is `run_k`. */
const oneRun: Handler = ({ headers }) =>
  answer(
    201,
    sample("TriggeredJob", {
      id: `run_${headers["idempotency-key"]}`,
      status: "queued",
    })
  );
const JOB = {
  "list-jobs": () =>
    answer(200, {
      data: [sample("Job", { id: "job_copy", slug: "copy" })],
      has_more: false,
    }),
  "bulk-trigger-job": bulkRuns,
  "trigger-job": oneRun,
};
const FLOW = {
  "list-workflows": () =>
    answer(200, {
      data: [sample("WorkflowResponse", { id: "wf_flow", slug: "flow" })],
      has_more: false,
    }),
  "trigger-workflow": ({ headers }: SeenCall) =>
    answer(
      201,
      sample("WorkflowRunResponse", {
        id: `run_${headers["idempotency-key"]}`,
        workflow_id: "wf_flow",
      })
    ),
};

const texts = (count: number, text = "a") =>
  Array.from({ length: count }, () => ({ text }));
const keys = (count: number) =>
  Array.from({ length: count }, (_, index) => `k${index}`);
const runs = (count: number) => keys(count).map((key) => `run_${key}`);
const states = (items: readonly TriggerManyItem[] | undefined) =>
  items?.map(({ state }) => state);

for (const [flavor, make] of [
  ["Promise", promiseMany],
  ["Effect", effectMany],
] as const) {
  describe(`triggerMany of a job (${flavor})`, () => {
    test("sends one request, with a key for each input and the options for all", async () => {
      await withApi(JOB, async (api) => {
        const given = await make(api.url)(
          copy,
          [{ text: "a" }, { text: "b" }],
          {
            concurrencyKey: "c",
            idempotencyKeys: ["k0", "k1"],
            maxAttempts: 2,
            priority: 3,
            startAt: new Date("2030-01-02T03:04:05Z"),
            tags: { a: "b" },
            ttl: "90s",
          }
        );
        expect(given).toMatchObject([
          { id: "run_k0", started: true },
          { id: "run_k1", started: true },
        ]);
        const all = {
          concurrency_key: "c",
          max_attempts: 2,
          priority: 3,
          scheduled_at: "2030-01-02T03:04:05.000Z",
          tags: { a: "b" },
          ttl_secs: 90,
        };
        expect(api.of("bulk-trigger-job").map(({ body }) => body)).toEqual([
          {
            items: [
              { ...all, idempotency_key: "k0", payload: { text: "a" } },
              { ...all, idempotency_key: "k1", payload: { text: "b" } },
            ],
          },
        ]);
      });
    });

    test("makes a key for each input when none is given", async () => {
      await withApi(JOB, async (api) => {
        await make(api.url)(copy, texts(3));
        const sent = api.of("bulk-trigger-job").flatMap(itemsOf);
        const made = sent.map(({ idempotency_key }) => idempotency_key);
        expect(new Set(made).size).toBe(3);
        expect(made).not.toContain(undefined);
      });
    });

    test("an empty list starts nothing and sends nothing", async () => {
      await withApi({}, async (api) => {
        expect(await make(api.url)(copy, [])).toEqual([]);
        expect(api.seen).toHaveLength(0);
      });
    });

    test("splits at the item limit and keeps the order", async () => {
      await withApi(JOB, async (api) => {
        const count = BULK_ITEMS * 2 + 1;
        const given = await make(api.url)(copy, texts(count), {
          idempotencyKeys: keys(count),
        });
        expect(given.map(({ id }) => id)).toEqual(runs(count));
        expect(
          api.of("bulk-trigger-job").map((call) => itemsOf(call).length)
        ).toEqual([BULK_ITEMS, BULK_ITEMS, 1]);
      });
    });

    test("splits at the byte limit, counted in UTF-8, and sends a larger input on its own", async () => {
      await withApi(JOB, async (api) => {
        // Two bytes for each letter, so four of these fit in a request and five do not.
        const big = { text: "é".repeat(100_000) };
        const huge = { text: "a".repeat(BULK_BYTES) };
        const given = await make(api.url)(
          copy,
          [big, big, big, big, big, huge, big],
          { idempotencyKeys: keys(7) }
        );
        expect(given.map(({ id }) => id)).toEqual(runs(7));
        const bulk = api.of("bulk-trigger-job");
        expect(bulk.map((call) => itemsOf(call).length)).toEqual([4, 1, 1]);
        for (const { bytes } of bulk) {
          expect(bytes.length).toBeLessThanOrEqual(BULK_BYTES + 100);
        }
        expect(
          api.of("trigger-job").map(({ headers }) => headers["idempotency-key"])
        ).toEqual(["k5"]);
      });
    });

    test("halves a request that has more items than this server takes, and not for another 400", async () => {
      const limited = (message: string) => ({
        ...JOB,
        "bulk-trigger-job": (call: SeenCall) =>
          itemsOf(call).length > 2
            ? answer(400, { error: { code: "bad_request", message } })
            : bulkRuns(call),
      });
      await withApi(
        limited("maximum 2 items per bulk trigger request"),
        async (api) => {
          const given = await make(api.url)(copy, texts(5), {
            idempotencyKeys: keys(5),
          });
          expect(given.map(({ id }) => id)).toEqual(runs(5));
          expect(
            api.of("bulk-trigger-job").map((call) => itemsOf(call).length)
          ).toEqual([5, 3, 2, 1, 2]);
        }
      );
      await withApi(limited("bad tags"), async (api) => {
        const error = await rejection(make(api.url)(copy, texts(5), {}));
        expect(error).toMatchObject({ code: "bad_request", status: 400 });
        expect(api.of("bulk-trigger-job")).toHaveLength(1);
      });
    });

    test("halves a request that is too large for this server, down to one input", async () => {
      await withApi(
        {
          ...JOB,
          "bulk-trigger-job": (call) =>
            itemsOf(call).some(
              ({ idempotency_key }) => idempotency_key === "k2"
            )
              ? raw(413, "")
              : bulkRuns(call),
        },
        async (api) => {
          const given = await make(api.url)(copy, texts(4), {
            idempotencyKeys: keys(4),
          });
          expect(given.map(({ id }) => id)).toEqual(runs(4));
          expect(api.of("trigger-job")).toHaveLength(1);
        }
      );
    });

    test.each([
      [
        "an input of the wrong type",
        [{ text: "a" }, { text: 1 }],
        {},
        "inputs.1",
      ],
      ["an input that is no JSON", [{ text: 1n }], {}, "inputs.0"],
      ["inputs that are no list", { text: "a" }, {}, "inputs"],
      ["too few keys", texts(2), { idempotencyKeys: ["a"] }, "idempotencyKeys"],
      [
        "keys that are no list",
        texts(1),
        { idempotencyKeys: "a" },
        "idempotencyKeys",
      ],
      [
        "an empty key",
        texts(2),
        { idempotencyKeys: ["a", ""] },
        "idempotencyKeys.1",
      ],
      [
        "a key twice",
        texts(2),
        { idempotencyKeys: ["a", "a"] },
        "idempotencyKeys.1",
      ],
      ["one key for all", texts(2), { idempotencyKey: "a" }, "idempotencyKey"],
      ["a ttl that is no duration", texts(1), { ttl: "soon" }, "ttl"],
    ])("sends nothing for %s", async (_, inputs, options, field) => {
      await withApi(JOB, async (api) => {
        expect(
          await rejection(make(api.url)(copy, inputs, options))
        ).toMatchObject({ code: "strait.invalid_input", field });
        expect(api.seen).toHaveLength(0);
      });
    });

    test("a job that Strait does not have is not_found, before anything is sent", async () => {
      await withApi(
        { "list-jobs": () => answer(200, { data: [], has_more: false }) },
        async (api) => {
          const error = await rejection(make(api.url)(copy, texts(2)));
          expect(error).toMatchObject({ code: "not_found", field: "slug" });
          expect(api.seen).toHaveLength(1);
        }
      );
    });

    test("when no run started, the error is that of the server", async () => {
      await withApi(
        { ...JOB, "bulk-trigger-job": () => failure(422, "validation_failed") },
        async (api) => {
          const error = await rejection(make(api.url)(copy, texts(2)));
          expect(error).toMatchObject({
            code: "validation_failed",
            status: 422,
          });
          expect(error.items).toBeUndefined();
        }
      );
    });

    test("a refused request does not stop the next, and each input says what became of it", async () => {
      const count = BULK_ITEMS * 2 + 1;
      await withApi(
        {
          ...JOB,
          "bulk-trigger-job": (call, before) =>
            before === 1
              ? failure(422, "validation_failed", { message: "item 3 is bad" })
              : bulkRuns(call),
        },
        async (api) => {
          const error = await rejection(
            make(api.url)(copy, texts(count), { idempotencyKeys: keys(count) })
          );
          expect(error.code).toBe("strait.trigger_many_failed");
          expect(error.items).toHaveLength(count);
          expect(error.items?.[0]).toEqual({
            state: "started",
            idempotencyKey: "k0",
            runId: "run_k0" as never,
          });
          expect(error.items?.[BULK_ITEMS]).toMatchObject({
            state: "not_started",
            idempotencyKey: `k${BULK_ITEMS}`,
            code: "validation_failed",
          });
          expect(error.items?.[BULK_ITEMS]?.message).toContain(
            `item 0 is input ${BULK_ITEMS}`
          );
          expect(error.items?.at(-1)?.state).toBe("started");
          expect(error.message).toContain(
            `${BULK_ITEMS + 1} started a run, 0 are buffered, ${BULK_ITEMS} started none`
          );
        }
      );
    });

    test("without an answer the inputs may have a run, and the rest is not sent", async () => {
      const count = BULK_ITEMS + 1;
      await withApi({ ...JOB, "bulk-trigger-job": () => drop }, async (api) => {
        const error = await rejection(make(api.url)(copy, texts(count)));
        expect(error.code).toBe("strait.trigger_many_failed");
        expect(new Set(states(error.items?.slice(0, BULK_ITEMS)))).toEqual(
          new Set(["unknown"])
        );
        expect(error.items?.at(-1)?.state).toBe("not_started");
        expect(error.items?.at(-1)?.message).toContain("Not sent");
        // The same request twice: its items have keys, so a second try starts no second run.
        const sent = api.of("bulk-trigger-job");
        expect(sent).toHaveLength(retry.maxRetries + 1);
        expect(sent[1]?.body).toEqual(sent[0]?.body as object);
        // The keys that the SDK made are in the error, so the caller can send again with them.
        expect(
          error.items?.map((item) => item.idempotencyKey).slice(0, 2)
        ).toEqual(
          itemsOf(sent[0] as SeenCall)
            .map((item) => String(item.idempotency_key))
            .slice(0, 2)
        );
      });
    });

    test("after a 408 the inputs may have a run", async () => {
      await withApi(
        { ...JOB, "bulk-trigger-job": () => raw(408, "") },
        async (api) => {
          const error = await rejection(make(api.url)(copy, texts(2)));
          expect(error.code).toBe("strait.trigger_many_failed");
          expect(states(error.items)).toEqual(["unknown", "unknown"]);
        }
      );
    });

    test("an answer with too few runs is no success", async () => {
      await withApi(
        {
          ...JOB,
          "bulk-trigger-job": () =>
            answer(200, {
              bulk_trigger_id: "b",
              created: 0,
              total: 0,
              results: null,
            }),
        },
        async (api) => {
          const error = await rejection(make(api.url)(copy, texts(2)));
          expect(states(error.items)).toEqual(["unknown", "unknown"]);
        }
      );
    });

    test.each([
      ["batchKey", "buffered", "batch"],
      ["debounceKey", "debounced", "debounce"],
    ])(
      "with %s each input is a trigger of its own that may be buffered",
      async (option, flag, bufferedBy) => {
        await withApi(
          {
            ...JOB,
            "trigger-job": (call, count) =>
              count === 0
                ? answer(201, { idempotency_hit: false, [flag]: true })
                : oneRun(call, count),
          },
          async (api) => {
            const given = await make(api.url)(copy, texts(2), {
              [option]: "k",
              idempotencyKeys: keys(2),
            });
            expect(given[0]).toEqual({ started: false, bufferedBy });
            expect(given[1]).toMatchObject({ started: true, id: "run_k1" });
            expect(api.of("bulk-trigger-job")).toHaveLength(0);
          }
        );
      }
    );

    test("a buffered input shows as buffered when another one fails", async () => {
      await withApi(
        {
          ...JOB,
          "trigger-job": (_, count) =>
            count === 0
              ? answer(201, { idempotency_hit: false, buffered: true })
              : failure(422, "validation_failed"),
        },
        async (api) => {
          const error = await rejection(
            make(api.url)(copy, texts(2), { batchKey: "b" })
          );
          expect(states(error.items)).toEqual(["buffered", "not_started"]);
        }
      );
    });
  });

  describe(`triggerMany of a workflow (${flavor})`, () => {
    test("triggers one by one, in order, each with its key", async () => {
      await withApi(FLOW, async (api) => {
        const given = await make(api.url)(
          flow,
          [{ text: "a" }, { text: "b" }],
          {
            idempotencyKeys: keys(2),
            priority: 1,
          }
        );
        expect(given.map(({ id }) => id)).toEqual(runs(2));
        expect(api.of("trigger-workflow").map(({ body }) => body)).toEqual([
          { payload: { text: "a" }, priority: 1 },
          { payload: { text: "b" }, priority: 1 },
        ]);
      });
    });

    test("goes on after a refused input, and stops when the next would fail too", async () => {
      await withApi(
        {
          ...FLOW,
          "trigger-workflow": (call, count) => {
            if (count === 1) {
              return failure(422, "validation_failed");
            }
            return count === 3
              ? failure(403, "forbidden")
              : FLOW["trigger-workflow"](call);
          },
        },
        async (api) => {
          const error = await rejection(make(api.url)(flow, texts(5)));
          expect(states(error.items)).toEqual([
            "started",
            "not_started",
            "started",
            "not_started",
            "not_started",
          ]);
          expect(error.items?.map(({ code }) => code)).toEqual([
            undefined,
            "validation_failed",
            undefined,
            "forbidden",
            "forbidden",
          ]);
          expect(api.of("trigger-workflow")).toHaveLength(4);
        }
      );
    });
  });
}
