/**
 * The typed calls `trigger`, `sendEvent`, `run` and `app`, over real HTTP in both flavors, against a local API whose requests
 * and answers are checked with `contracts/openapi.json`.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { Effect, Stream } from "effect";
import { SecureRandom } from "effect/crypto";
import { FetchHttpClient } from "effect/http";
import { z } from "zod";
import { makeClient } from "../../src/client/client";
import { RunId } from "../../src/client/ids";
import { createClient } from "../../src/client/promise";
import { defineApp, defineEvent, defineJob } from "../../src/index";
import { defineError, defineWorkflow } from "../../src/workflow/index";
import { API_KEY, collect, rejection } from "../client/flavors";
import type { Handler } from "../support/contract-api";
import {
  answer,
  drop,
  event,
  failure,
  raw,
  run,
  stream,
  withApi,
} from "../support/contract-api";
import { sample } from "../support/contract-schema";

const UUID = /^[0-9a-f-]{36}$/u;

/** A number that is a text in JSON. */
const asText = z.codec(z.string(), z.number(), {
  decode: Number,
  encode: String,
});

const Declined = defineError("card_declined", {
  data: z.object({ reason: z.string(), after: asText }),
});

const charge = defineJob(
  {
    slug: "charge",
    input: z.object({ cents: asText }),
    output: z.object({ total: asText }),
    errors: [Declined],
  },
  ({ cents }) => ({ total: cents })
);

const order = defineWorkflow(
  {
    slug: "order",
    input: z.object({ id: z.string() }),
    output: z.object({ ok: z.boolean() }),
  },
  async () => ({ ok: true })
);

const approved = defineEvent(
  "order.{orderId}.approved",
  z.object({ by: z.string() })
);

const app = defineApp({ jobs: [charge], workflows: [order] });
const RUN = RunId("run_1");
const WAIT = { pollInterval: 1 };

/** What a test uses of a run, whatever the flavor. */
interface Handle {
  readonly cancel: (reason?: string) => Promise<unknown>;
  readonly id: string;
  readonly messages: () => AsyncIterable<unknown>;
  readonly output: () => Promise<unknown>;
  readonly replay: () => Promise<Handle>;
  readonly status: () => Promise<unknown>;
}
type Given = Partial<Handle> & {
  readonly started?: boolean;
  readonly bufferedBy?: string;
};
interface Remote {
  readonly run: (id: RunId) => Handle;
  readonly trigger: (input: unknown, options?: object) => Promise<Given>;
}
interface Calls {
  readonly app: Readonly<
    Record<"jobs" | "workflows", Readonly<Record<string, Remote>>>
  >;
  readonly run: (definition: unknown, id: RunId) => Handle;
  readonly sendEvent: (
    event: unknown,
    payload: unknown,
    options?: object
  ) => Promise<unknown>;
  readonly trigger: (
    definition: unknown,
    input: unknown,
    options?: object
  ) => Promise<Given>;
  readonly triggerMany: (
    definition: unknown,
    inputs: unknown,
    options?: object
  ) => Promise<readonly Given[]>;
}

const promiseCalls = (apiUrl: string): Calls => {
  const client = createClient<typeof app>({
    apiKey: API_KEY,
    apiUrl,
    retry: { maxDelay: 1 },
  });
  const quick = <H extends { output: (wait: object) => Promise<unknown> }>(
    handle: H
  ) =>
    "output" in handle
      ? { ...handle, output: () => handle.output(WAIT) }
      : handle;
  return {
    app: new Proxy({} as Calls["app"], {
      get: (_, kind) =>
        new Proxy(
          {},
          {
            get: (__, slug) => {
              const remote = (client.app as unknown as Calls["app"])[
                kind as "jobs"
              ][String(slug)] as Remote;
              return {
                run: (id: RunId) => quick(remote.run(id)),
                trigger: async (...args: [unknown, object?]) =>
                  quick((await remote.trigger(...args)) as never),
              };
            },
          }
        ),
    }),
    run: (definition, id) =>
      quick(client.run(definition as never, id)) as never,
    sendEvent: client.sendEvent as never,
    trigger: async (definition, input, options) =>
      quick(
        (await (client.trigger as unknown as Calls["trigger"])(
          definition,
          input,
          options
        )) as never
      ),
    triggerMany: client.triggerMany as never,
  };
};

const effectCalls = (apiUrl: string): Calls => {
  const client = Effect.runSync(
    makeClient<typeof app>({
      apiKey: API_KEY,
      apiUrl,
      retry: { maxDelay: 1 },
    }).pipe(
      Effect.provide([FetchHttpClient.layer, SecureRandom.layerWebCrypto])
    )
  );
  type Fx = (...args: readonly unknown[]) => Effect.Effect<unknown>;
  const plain = (value: unknown): never => {
    const handle = value as {
      cancel: Fx;
      messages?: Stream.Stream<unknown>;
      output: Fx;
      replay: Effect.Effect<unknown>;
      status: Effect.Effect<unknown>;
    };
    return (
      handle.messages === undefined
        ? handle
        : {
            ...handle,
            messages: () =>
              Stream.toAsyncIterable(handle.messages ?? Stream.empty),
            output: () => Effect.runPromise(handle.output(WAIT)),
            cancel: (...args: readonly unknown[]) =>
              Effect.runPromise(handle.cancel(...args)),
            replay: async () => plain(await Effect.runPromise(handle.replay)),
            status: () => Effect.runPromise(handle.status),
          }
    ) as never;
  };
  const promised =
    (call: unknown) =>
    async (...args: readonly unknown[]): Promise<never> =>
      plain(await Effect.runPromise((call as Fx)(...args)));
  const bySlug = (kind: "jobs" | "workflows") =>
    new Proxy<Record<string, Remote>>(
      {},
      {
        get: (_, slug) => {
          const remote = (
            client.app as unknown as Record<
              string,
              Record<string, { run: (id: RunId) => unknown; trigger: Fx }>
            >
          )[kind]?.[String(slug)];
          return {
            run: (id: RunId) => plain(remote?.run(id)),
            trigger: promised(remote?.trigger),
          };
        },
      }
    );
  return {
    app: { jobs: bySlug("jobs"), workflows: bySlug("workflows") },
    run: (definition, id) => plain(client.run(definition as never, id)),
    sendEvent: promised(client.sendEvent),
    trigger: promised(client.trigger),
    triggerMany: async (definition, inputs, options) => {
      const all: readonly unknown[] = await Effect.runPromise(
        (client.triggerMany as unknown as Fx)(
          definition,
          inputs,
          options
        ) as Effect.Effect<readonly unknown[]>
      );
      return all.map(plain);
    },
  };
};

const jobs =
  (...slugs: readonly string[]): Handler =>
  () =>
    answer(200, {
      data: slugs.map((slug) => sample("Job", { id: `job_${slug}`, slug })),
      has_more: false,
    });

const started = (id = "run_1") =>
  answer(201, sample("TriggeredJob", { id, status: "queued" }));

const workflowRun = answer(
  201,
  sample("WorkflowRunResponse", { id: "run_1", workflow_id: "wf_order" })
);

const workflowPage = (
  items: readonly (readonly [slug: string, id: string])[],
  next?: string
) =>
  answer(200, {
    data: items.map(([slug, id]) => sample("WorkflowResponse", { id, slug })),
    has_more: next !== undefined,
    ...(next === undefined ? {} : { next_cursor: next }),
  });

const JOB = { "list-jobs": jobs("charge"), "trigger-job": () => started() };
const target = (kind: "job" | "workflow" = "job") => ({
  target: { kind, id: "job_charge" },
});

for (const [flavor, make] of [
  ["Promise", promiseCalls],
  ["Effect", effectCalls],
] as const) {
  describe(`trigger of a job (${flavor})`, () => {
    test("sends the encoded input to the job of the slug, and gives a run", async () => {
      await withApi(JOB, async (api) => {
        const given = await make(api.url).trigger(charge, { cents: "5" });
        expect(given).toMatchObject({ id: "run_1", started: true });
        expect(api.of("list-jobs")[0]?.query).toEqual({ slug: "charge" });
        expect(api.of("trigger-job")[0]).toMatchObject({
          path: { job_id: "job_charge" },
          body: { payload: { cents: "5" } },
        });
      });
    });

    test("finds the job once, and looks again when its id is gone", async () => {
      await withApi(
        {
          "list-jobs": (_, count) =>
            answer(200, {
              data: [sample("Job", { id: `job_${count}`, slug: "charge" })],
              has_more: false,
            }),
          "trigger-job": (_, count) =>
            count === 2 ? failure(404, "not_found") : started(`run_${count}`),
        },
        async (api) => {
          const calls = make(api.url);
          const next = async () =>
            (await calls.trigger(charge, { cents: "5" })).id;
          const ids = [await next(), await next(), await next(), await next()];
          expect(ids).toEqual(["run_0", "run_1", "run_3", "run_4"]);
          expect(api.of("list-jobs")).toHaveLength(2);
          expect(api.of("trigger-job").map(({ path }) => path.job_id)).toEqual([
            "job_0",
            "job_0",
            "job_0",
            "job_1",
            "job_1",
          ]);
        }
      );
    });

    test("does not look again for another error, nor right after a lookup", async () => {
      await withApi(
        { ...JOB, "trigger-job": () => failure(404, "not_found") },
        async (api) => {
          const error = await rejection(
            make(api.url).trigger(charge, { cents: "5" })
          );
          expect(error.code).toBe("not_found");
          expect(api.of("trigger-job")).toHaveLength(1);
        }
      );
      await withApi(
        {
          ...JOB,
          "trigger-job": (_, count) =>
            count === 0 ? started() : failure(422, "validation_failed"),
        },
        async (api) => {
          const calls = make(api.url);
          await calls.trigger(charge, { cents: "5" });
          expect(
            (await rejection(calls.trigger(charge, { cents: "5" }))).status
          ).toBe(422);
          expect(api.of("list-jobs")).toHaveLength(1);
        }
      );
    });

    test("sends each option as the API names it", async () => {
      await withApi(JOB, async (api) => {
        await make(api.url).trigger(
          charge,
          { cents: "5" },
          {
            batchKey: "b",
            concurrencyKey: "c",
            debounceKey: "d",
            idempotencyKey: "i",
            maxAttempts: 2,
            priority: 3,
            startAt: new Date("2030-01-02T03:04:05Z"),
            tags: { a: "b" },
            ttl: "90s",
          }
        );
        const [call] = api.of("trigger-job");
        expect(call?.headers["idempotency-key"]).toBe("i");
        expect(call?.body).toEqual({
          payload: { cents: "5" },
          batch_key: "b",
          concurrency_key: "c",
          debounce_key: "d",
          max_attempts: 2,
          priority: 3,
          scheduled_at: "2030-01-02T03:04:05.000Z",
          tags: { a: "b" },
          ttl_secs: 90,
        });
      });
    });

    test("sends a key of its own when none is given", async () => {
      await withApi(JOB, async (api) => {
        const calls = make(api.url);
        await calls.trigger(charge, { cents: "5" });
        await calls.trigger(charge, { cents: "5" });
        const keys = api
          .of("trigger-job")
          .map(({ headers }) => headers["idempotency-key"]);
        expect(new Set(keys).size).toBe(2);
        expect(keys).not.toContain(undefined);
      });
    });

    test.each([
      ["an input of the wrong type", { cents: 5 }, {}, "input"],
      ["an input that is no JSON", { cents: 5n }, {}, "input"],
      ["no input", undefined, {}, "input"],
      ["a ttl that is no duration", { cents: "5" }, { ttl: "soon" }, "ttl"],
      [
        "a start with no time",
        { cents: "5" },
        { startAt: new Date("no") },
        "startAt",
      ],
    ])("sends nothing for %s", async (_, input, options, field) => {
      await withApi(JOB, async (api) => {
        expect(
          await rejection(make(api.url).trigger(charge, input, options))
        ).toMatchObject({ code: "strait.invalid_input", field });
        expect(api.seen).toHaveLength(0);
      });
    });

    test("names the slug when Strait has no such job", async () => {
      await withApi({ "list-jobs": jobs() }, async (api) => {
        const error = await rejection(
          make(api.url).trigger(charge, { cents: "5" })
        );
        expect(error).toMatchObject({ code: "not_found", field: "slug" });
        expect(error.message).toContain('no job with the slug "charge"');
      });
    });

    test.each(["charge", undefined, {}, approved])(
      "refuses %p in the place of a definition",
      async (definition) => {
        await withApi({}, async (api) => {
          const error = await rejection(
            make(api.url).trigger(definition, { cents: "5" })
          );
          expect(error.message).toContain("takes a job of defineJob");
          expect(error.message.includes("strait.app")).toBe(
            typeof definition === "string"
          );
          expect(api.seen).toHaveLength(0);
        });
      }
    );

    test.each([
      ["debounced", "debounce", "debounceKey"],
      ["buffered", "batch", "batchKey"],
    ])("a trigger that is %s has no run yet", async (flag, bufferedBy, key) => {
      const waiting = answer(201, { idempotency_hit: false, [flag]: true });
      await withApi({ ...JOB, "trigger-job": () => waiting }, async (api) => {
        const calls = make(api.url);
        expect(
          await calls.trigger(charge, { cents: "5" }, { [key]: "k" })
        ).toEqual({ started: false, bufferedBy });
        // Without a key the types promise a run, so the call may not give a value that has none.
        expect(
          await rejection(calls.trigger(charge, { cents: "5" }))
        ).toMatchObject({ code: "strait.trigger_buffered", field: key });
      });
    });
  });

  describe(`trigger of a workflow (${flavor})`, () => {
    test("reads the list page by page, once, and keeps each id on the way", async () => {
      const other = defineWorkflow({ slug: "other" }, async () => null);
      await withApi(
        {
          "list-workflows": (_, count) =>
            count === 0
              ? workflowPage([["other", "wf_other"]], "next")
              : workflowPage([
                  ["order", "wf_order"],
                  ["last", "wf_last"],
                ]),
          "trigger-workflow": () => workflowRun,
        },
        async (api) => {
          const calls = make(api.url);
          const given = await calls.trigger(
            order,
            { id: "o" },
            { concurrencyKey: "c", idempotencyKey: "i", priority: 1, ttl: 500 }
          );
          expect(given).toMatchObject({ id: "run_1", started: true });
          await calls.trigger(other, null);
          expect(api.of("list-workflows")).toHaveLength(2);
          const [first, second] = api.of("trigger-workflow");
          expect(first?.path.workflow_id).toBe("wf_order");
          expect(first?.headers["idempotency-key"]).toBe("i");
          expect(first?.body).toEqual({
            payload: { id: "o" },
            concurrency_key: "c",
            priority: 1,
            ttl_secs: 1,
          });
          expect(second?.path.workflow_id).toBe("wf_other");
        }
      );
    });

    test("looks again when the id is gone, and says so when the workflow is", async () => {
      await withApi(
        {
          "list-workflows": (_, count) =>
            workflowPage(count === 2 ? [] : [["order", `wf_${count}`]]),
          "trigger-workflow": (_, count) =>
            count % 2 === 0 ? workflowRun : failure(404, "not_found"),
        },
        async (api) => {
          const calls = make(api.url);
          await calls.trigger(order, { id: "o" });
          await calls.trigger(order, { id: "o" });
          expect(
            api.of("trigger-workflow").map(({ path }) => path.workflow_id)
          ).toEqual(["wf_0", "wf_0", "wf_1"]);
          expect(
            (await rejection(calls.trigger(order, { id: "o" }))).message
          ).toContain('no workflow with the slug "order"');
        }
      );
    });
  });

  describe(`options of a job for a workflow (${flavor})`, () => {
    test.each([
      ["startAt", new Date(0)],
      ["tags", { a: "b" }],
      ["maxAttempts", 2],
      ["batchKey", "b"],
      ["debounceKey", "d"],
    ])(
      "%s is refused by its name, and nothing is sent",
      async (name, value) => {
        await withApi({}, async (api) => {
          const calls = make(api.url);
          const options = { [name]: value };
          for (const call of [
            () => calls.trigger(order, { id: "o" }, options),
            () => calls.triggerMany(order, [{ id: "o" }], options),
            () =>
              calls.app.workflows.order?.trigger({ id: "o" }, options) ??
              Promise.resolve(),
          ]) {
            // biome-ignore lint/performance/noAwaitInLoops: one call at a time
            const error = await rejection(call());
            expect(error).toMatchObject({
              code: "strait.invalid_input",
              field: name,
            });
            expect(error.message).toContain(`the option ${name}`);
          }
          expect(api.seen).toHaveLength(0);
        });
      }
    );

    test("one that is undefined is no option", async () => {
      await withApi(
        {
          "list-workflows": () => workflowPage([["order", "wf_order"]]),
          "trigger-workflow": () => workflowRun,
        },
        async (api) => {
          const given = await make(api.url).trigger(
            order,
            { id: "o" },
            { tags: undefined }
          );
          expect(given.started).toBe(true);
        }
      );
    });
  });

  describe(`a run (${flavor})`, () => {
    test("its output is decoded for a reader with the definition, and JSON for one with the type", async () => {
      const ended = run("completed", { result: { total: "7" }, ...target() });
      await withApi(
        {
          ...JOB,
          "get-run": (_, count) =>
            count === 0 ? run("running", target()) : ended,
        },
        async (api) => {
          const calls = make(api.url);
          const given = await calls.trigger(charge, { cents: "5" });
          expect(await given.output?.()).toEqual({ total: 7 });
          expect(await calls.run(charge, RUN).output()).toEqual({ total: 7 });
          const remote = await calls.app.jobs.charge?.trigger({ cents: "5" });
          expect(await remote?.output?.()).toEqual({ total: "7" });
          expect(await calls.app.jobs.charge?.run(RUN).output()).toEqual({
            total: "7",
          });
        }
      );
    });

    test("a large output is downloaded", async () => {
      const text = JSON.stringify({ total: "7" });
      const sha256 = createHash("sha256").update(text).digest("hex");
      await withApi(
        {
          "get-run": () =>
            run("completed", {
              result_ref: { key: "k", size: text.length, sha256 },
              ...target(),
            }),
          "download-run-result": () => raw(200, text),
        },
        async (api) => {
          expect(await make(api.url).run(charge, RUN).output()).toEqual({
            total: 7,
          });
        }
      );
    });

    test("an output that does not fit the schema is an error that names it", async () => {
      await withApi(
        {
          "get-run": () =>
            run("completed", { result: { total: 7 }, ...target() }),
        },
        async (api) => {
          const error = await rejection(
            make(api.url).run(charge, RUN).output()
          );
          expect(error).toMatchObject({
            code: "strait.invalid_output",
            field: "output",
          });
          expect(error.message).toContain("total");
        }
      );
    });

    test("a declared error comes back by its class, and without data types for one with the type", async () => {
      await withApi(
        {
          "get-run": () =>
            run("failed", {
              declared_error: {
                type: "card_declined",
                message: "no money",
                data: { reason: "funds", after: "3" },
              },
              ...target(),
            }),
        },
        async (api) => {
          const calls = make(api.url);
          const error: unknown = await rejection(
            calls.run(charge, RUN).output()
          );
          if (!(error instanceof Declined)) {
            throw error;
          }
          expect(error.message).toBe("no money");
          expect(error.data).toEqual({ reason: "funds", after: 3 });
          const remote: unknown = await rejection(
            calls.app.jobs.charge?.run(RUN).output() ?? Promise.resolve()
          );
          expect(remote).not.toBeInstanceOf(Declined);
          const { _tag, data, type } = remote as Record<string, unknown>;
          expect({ _tag, data, type }).toEqual({
            _tag: "card_declined",
            data: { reason: "funds", after: "3" },
            type: "card_declined",
          });
        }
      );
    });

    test.each([
      ["failed", { error: "boom" }, "boom"],
      ["failed", { declared_error: { type: "other" } }, "other"],
      ["canceled", {}, "ended canceled"],
      ["failed", { declared_error: { type: "strait.timeout" } }, "timeout"],
    ])(
      "any other end is strait.run_failed: %s %j",
      async (status, over, text) => {
        await withApi(
          { "get-run": () => run(status, { ...over, ...target() }) },
          async (api) => {
            const error = await rejection(
              make(api.url).run(charge, RUN).output()
            );
            expect(error.code).toBe("strait.run_failed");
            expect(error.message).toContain(text);
          }
        );
      }
    );

    test.each([
      ["job", charge],
      ["workflow", order],
    ] as const)(
      "status, cancel and replay of a run of a %s",
      async (kind, definition) => {
        await withApi(
          {
            "get-run": ({ path }) =>
              run(path.run_id === "run_2" ? "completed" : "running", {
                ...target(kind),
                result: kind === "job" ? { total: "7" } : { ok: true },
              }),
            "cancel-run": () =>
              answer(200, sample("RunControlAnswer", { status: "canceled" })),
            "replay-run": () =>
              answer(201, sample("Run", { id: "run_2", ...target(kind) })),
          },
          async (api) => {
            const handle = make(api.url).run(definition, RUN);
            expect(await handle.status()).toBe("running");
            expect(await handle.cancel("no stock")).toBeUndefined();
            await handle.cancel();
            expect(api.of("cancel-run").map(({ body }) => body)).toEqual([
              { reason: "no stock" },
              undefined,
            ]);
            const next = await handle.replay();
            expect(next.id).toBe("run_2");
            expect(api.of("replay-run")[0]).toMatchObject({
              path: { run_id: "run_1" },
              body: { from: "start" },
            });
            expect(await next.status()).toBe("completed");
            // The new handle keeps the types of the first: its output is decoded.
            expect(await next.output()).toEqual(
              kind === "job" ? { total: 7 } : { ok: true }
            );
          }
        );
      }
    );

    test("a replay whose answer is lost is sent again with the same key, and each call has its own", async () => {
      let lost = false;
      await withApi(
        {
          "replay-run": () => {
            if (!lost) {
              lost = true;
              return drop;
            }
            return answer(
              201,
              sample("Run", { id: "run_2", ...target("job") })
            );
          },
        },
        async (api) => {
          const handle = make(api.url).run(charge, RUN);
          expect((await handle.replay()).id).toBe("run_2");
          await handle.replay();
          const [first, again, second] = api
            .of("replay-run")
            .map(({ headers }) => headers["idempotency-key"]);
          expect(first).toMatch(UUID);
          expect(again).toBe(first);
          expect(second).toMatch(UUID);
          expect(second).not.toBe(first);
        }
      );
    });

    test("trigger and app give a handle with status, cancel and replay", async () => {
      await withApi(JOB, async (api) => {
        const calls = make(api.url);
        const all = [
          await calls.trigger(charge, { cents: "5" }),
          await calls.app.jobs.charge?.trigger({ cents: "5" }),
          calls.app.jobs.charge?.run(RUN),
        ];
        for (const handle of all) {
          expect([
            typeof handle?.status,
            typeof handle?.cancel,
            typeof handle?.replay,
          ]).toEqual(["function", "function", "function"]);
        }
      });
    });

    test("cancel and replay give the refusal of the server, and status refuses a run of another kind", async () => {
      await withApi(
        {
          "cancel-run": () => failure(409, "invalid_run_status"),
          "replay-run": () => failure(409, "invalid_run_status"),
          "get-run": () => run("completed", target("workflow")),
        },
        async (api) => {
          const handle = make(api.url).run(charge, RUN);
          for (const call of [handle.cancel, handle.replay]) {
            // biome-ignore lint/performance/noAwaitInLoops: one call at a time
            expect((await rejection(call())).code).toBe("invalid_run_status");
          }
          expect((await rejection(handle.status())).message).toContain(
            "is a run of a workflow, not of the job"
          );
        }
      );
    });

    test("a run of a workflow is not one of a job", async () => {
      await withApi(
        { "get-run": () => run("completed", target("workflow")) },
        async (api) => {
          expect(
            (await rejection(make(api.url).run(charge, RUN).output())).message
          ).toContain("is a run of a workflow, not of the job");
        }
      );
    });

    test("the messages of a run that has ended give its end, with the decoded output", async () => {
      await withApi(
        {
          "get-run": () =>
            run("completed", { ...target(), result: { total: "7" } }),
          "stream-run": () => failure(410, "gone"),
        },
        async (api) => {
          expect(
            await collect(make(api.url).run(charge, RUN).messages())
          ).toMatchObject([
            {
              type: "status_change",
              status: "completed",
              output: { total: 7 },
            },
          ]);
        }
      );
    });

    test("its messages carry the decoded output", async () => {
      await withApi(
        {
          "get-run": () => run("completed", target()),
          "stream-run": () =>
            stream(async (writer) => {
              const status = { type: "status_change", run_id: "run_1" };
              await writer.write(event({ ...status, status: "running" }));
              await writer.write(
                event({
                  ...status,
                  status: "completed",
                  result: { total: "7" },
                })
              );
              writer.end();
            }),
        },
        async (api) => {
          expect(
            await collect(make(api.url).run(charge, RUN).messages())
          ).toEqual([
            { type: "status_change", runId: "run_1", status: "running" },
            {
              type: "status_change",
              runId: "run_1",
              status: "completed",
              output: { total: 7 },
            },
          ]);
        }
      );
    });
  });

  describe(`sendEvent (${flavor})`, () => {
    const SENT = {
      "send-event": () =>
        answer(
          201,
          sample("SendEventsResponse", { event_id: "ev_1", duplicate: true })
        ),
    };

    test("sends the key, the payload and the dedupe key", async () => {
      await withApi(SENT, async (api) => {
        expect(
          await make(api.url).sendEvent(
            approved({ orderId: "o_1" }),
            { by: "ada" },
            { dedupeKey: "once" }
          )
        ).toEqual({ duplicate: true, eventId: "ev_1" });
        expect(api.of("send-event")[0]?.body).toEqual({
          key: "order.o_1.approved",
          payload: { by: "ada" },
          dedupe_key: "once",
        });
      });
    });

    test("refuses a blank dedupe key, and sends nothing", async () => {
      await withApi({}, async (api) => {
        for (const dedupeKey of ["", "  "]) {
          expect(
            // biome-ignore lint/performance/noAwaitInLoops: one call after the other
            await rejection(
              make(api.url).sendEvent(
                approved({ orderId: "o_1" }),
                { by: "ada" },
                { dedupeKey }
              )
            )
          ).toMatchObject({ code: "strait.invalid_input", field: "dedupeKey" });
        }
        expect(api.seen).toEqual([]);
      });
    });

    test("refuses a blank idempotency key of a trigger, and sends nothing", async () => {
      await withApi({}, async (api) => {
        const calls = make(api.url);
        for (const idempotencyKey of ["", "  "]) {
          for (const trigger of [
            () => calls.trigger(charge, { cents: "1" }, { idempotencyKey }),
            () => calls.trigger(order, { id: "o_1" }, { idempotencyKey }),
            () =>
              calls.app.jobs.charge?.trigger(
                { cents: "1" },
                { idempotencyKey }
              ),
          ]) {
            expect(
              // biome-ignore lint/performance/noAwaitInLoops: one call after the other
              await rejection(Promise.resolve(trigger()))
            ).toMatchObject({
              code: "strait.invalid_input",
              field: "idempotencyKey",
            });
          }
        }
        expect(api.seen).toEqual([]);
      });
    });

    test("sends nothing for a wrong payload or for no event", async () => {
      await withApi(SENT, async (api) => {
        const { sendEvent } = make(api.url);
        expect(
          await rejection(sendEvent(approved({ orderId: "o_1" }), { by: 1 }))
        ).toMatchObject({ code: "strait.invalid_input", field: "payload" });
        const errors = await Promise.all(
          ["order.o_1.approved", approved, undefined].map((wrong) =>
            rejection(sendEvent(wrong, { by: "ada" }))
          )
        );
        expect(errors.map(({ field }) => field)).toEqual(
          errors.map(() => "event")
        );
        expect(api.seen).toHaveLength(0);
      });
    });
  });

  describe(`app (${flavor})`, () => {
    test("starts a workflow by its slug", async () => {
      await withApi(
        {
          "list-workflows": () => workflowPage([["order", "wf_order"]]),
          "trigger-workflow": () => workflowRun,
          "get-run": () =>
            run("completed", { result: { ok: true }, ...target("workflow") }),
        },
        async (api) => {
          const given = await make(api.url).app.workflows.order?.trigger({
            id: "o",
          });
          expect(await given?.output?.()).toEqual({ ok: true });
        }
      );
    });

    test("a slug that Strait does not have is not found", async () => {
      await withApi({ "list-jobs": jobs() }, async (api) => {
        expect(
          (
            await rejection(
              make(api.url).app.jobs.gone?.trigger(null) ?? Promise.resolve()
            )
          ).code
        ).toBe("not_found");
      });
    });
  });
}

describe("the Promise API", () => {
  const strait = (apiUrl: string) =>
    createClient<typeof app>({ apiKey: API_KEY, apiUrl });

  test("result gives the output or the error of the run, and rejects when the run cannot be read", async () => {
    await withApi(
      {
        "get-run": (_, count) =>
          [
            run("completed", { result: { total: "7" }, ...target() }),
            run("failed", {
              declared_error: {
                type: "card_declined",
                data: { reason: "funds", after: "3" },
              },
              ...target(),
            }),
            run("canceled", target()),
          ][count] ?? failure(404, "not_found"),
      },
      async (api) => {
        const handle = strait(api.url).run(charge, RUN);
        expect(await handle.result()).toEqual({
          ok: true,
          output: { total: 7 },
        });
        const declined = await handle.result();
        expect(
          !declined.ok &&
            declined.error._tag === "card_declined" &&
            declined.error.data.after
        ).toBe(3);
        const canceled = await handle.result();
        expect(
          !canceled.ok &&
            canceled.error._tag === "StraitError" &&
            canceled.error.code
        ).toBe("strait.run_failed");
        expect((await rejection(handle.result())).code).toBe("not_found");
      }
    );
  });

  test("an error starts at the line of the user", async () => {
    await withApi(
      {
        "list-jobs": jobs(),
        "get-run": () => run("canceled", target()),
      },
      async (api) => {
        const client = strait(api.url);
        const calls: readonly (() => Promise<unknown>)[] = [
          async function userCode() {
            await client.trigger(charge, { cents: "5" });
          },
          async function userCode() {
            await client.app.jobs.charge.trigger({ cents: "5" });
          },
          async function userCode() {
            await client.sendEvent(approved({ orderId: "o" }), {
              by: 1,
            } as never);
          },
          async function userCode() {
            await client.run("charge" as never, RUN).output();
          },
          async function userCode() {
            await client.run(charge, RUN).output();
          },
        ];
        const errors = await Promise.all(
          calls.map((call) => rejection(call()))
        );
        for (const error of errors) {
          const [first] = ((error as unknown as Error).stack ?? "")
            .split("\n")
            .filter((line) => line.trim().startsWith("at "));
          expect(first).toContain("userCode");
        }
      }
    );
  });
});
