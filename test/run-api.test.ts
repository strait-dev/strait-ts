/**
 * The run API of job code (`/v2/sdk/runs/{run_id}/...`), through `defineJob`, the run context and `runJob`, against a
 * scripted API on the wire and against the in-memory run API.
 */
import { describe, expect, spyOn, test } from "bun:test";
import { Effect, Schema } from "effect";
import type { StraitError } from "../src/client/errors";
import { RunId } from "../src/client/ids";
import { createClient } from "../src/client/promise";
import { defineEvent } from "../src/definition/event";
import { isStraitError } from "../src/job/context";
import { defineJob } from "../src/job/define";
import { defineEffectJob } from "../src/job/define-effect";
import type { JobOutcome } from "../src/job/job";
import { makeFinisher, runJob } from "../src/job/job";
import { createRunContextFromClient } from "../src/job/promise";
import type { RunApiShape } from "../src/job/run-api";
import { makeMemoryRunApi } from "../src/job/run-api";
import type { AnyServeJob } from "../src/serve";
import { serve } from "../src/serve";
import type { WorkerJob, WorkerRunContext } from "../src/worker";
import { defineError } from "../src/workflow/authoring/declared";
import { SECRET, signedRequest } from "./serve/harness";
import type { Route } from "./support/fake-api";
import {
  apiError,
  BASE_URL,
  fakeApi,
  fixtures,
  httpRunApi,
  json,
  RUN_ID,
  RUN_TOKEN,
} from "./support/fake-api";

const Order = Schema.Struct({ orderId: Schema.String });
const sendReceipt = defineJob(
  { slug: "send-receipt", input: Order },
  () => null
);
const orderPaid = defineEvent(
  "order.paid",
  Schema.Struct({ amount: Schema.Number })
)();
const NoFunds = defineError("no_funds");

const sdkPath = (rest: string) => `/v2/sdk/runs/${RUN_ID}/${rest}`;

/** Answers every run API route with a valid body; `override` takes a request first. */
const routes =
  (override?: (request: Parameters<Route>[0]) => Response | undefined): Route =>
  (request) => {
    const answer = override?.(request);
    if (answer !== undefined) {
      return answer;
    }
    const tail = request.path.slice(sdkPath("").length);
    if (tail === "heartbeat") {
      return json(200, fixtures.status);
    }
    if (tail === "events") {
      return json(201, { accepted: 1, dropped: 0 });
    }
    if (tail === "progress") {
      return json(201, fixtures.event);
    }
    if (tail === "checkpoints") {
      return json(201, fixtures.checkpoint);
    }
    if (tail === "outputs") {
      return json(201, fixtures.output);
    }
    if (tail === "complete" || tail === "fail") {
      return json(200, fixtures.jobRun());
    }
    if (tail === "continue") {
      return json(201, fixtures.jobRun("queued"));
    }
    if (tail === "spawn") {
      return json(201, fixtures.spawned);
    }
    if (tail === "wait-for-event") {
      return json(200, fixtures.wait);
    }
    if (tail === "cost") {
      return json(200, fixtures.cost);
    }
    return apiError(
      404,
      "not_found",
      `no route for ${request.method} ${request.path}`
    );
  };

/** The Promise run context on a client made with the run token, over a fake fetch. */
const wireContext = (route: Route) => {
  const api = fakeApi(route);
  const client = createClient({
    apiUrl: BASE_URL,
    apiKey: RUN_TOKEN,
    fetch: api.fetch,
    retry: { maxRetries: 0 },
  });
  return {
    ctx: createRunContextFromClient(client, RUN_ID, { attempt: 2 }),
    seen: api.seen,
  };
};

const run = (
  job: Parameters<typeof runJob>[0],
  input: unknown,
  api: RunApiShape,
  options?: Parameters<typeof runJob>[4]
): Promise<JobOutcome> =>
  Effect.runPromise(
    runJob(job, input, api, { runId: RUN_ID, attempt: 1 }, options)
  );

const rejection = async (promise: Promise<unknown>): Promise<StraitError> => {
  try {
    await promise;
  } catch (error) {
    if (isStraitError(error)) {
      return error;
    }
    throw error;
  }
  throw new Error("expected the call to reject with a StraitError");
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("run API", () => {
  test("SDK-085: claim_lost from a heartbeat aborts the handler and the attempt reports nothing", async () => {
    const api = fakeApi(
      routes((request) =>
        request.path.endsWith("/heartbeat")
          ? apiError(409, "claim_lost", "another attempt holds the run")
          : undefined
      )
    );
    let aborted = false;
    const job = defineJob(
      { slug: "long-task", input: Order },
      (_input, ctx) =>
        new Promise<string>((resolve) => {
          ctx.signal.addEventListener("abort", () => {
            aborted = true;
            resolve("late");
          });
        })
    );

    const outcome = await run(
      job,
      { orderId: "o_1" },
      await httpRunApi(api.fetch),
      {
        heartbeatMs: 5,
        report: true,
      }
    );

    expect(outcome.kind).toBe("aborted");
    expect(outcome.kind === "aborted" && outcome.reason.code).toBe(
      "claim_lost"
    );
    expect(aborted).toBe(true);
    expect(
      api.seen.some(
        (request) =>
          request.path.endsWith("/complete") || request.path.endsWith("/fail")
      )
    ).toBe(false);
  });

  test("SDK-085: run_ended on a call of the handler ends the attempt even when the handler catches it", async () => {
    const api = fakeApi(
      routes((request) =>
        request.path.endsWith("/checkpoints")
          ? apiError(410, "run_ended", "the run was canceled")
          : undefined
      )
    );
    const job = defineJob(
      { slug: "catches", input: Order },
      async (_input, ctx) => {
        await ctx.checkpoint({ step: 1 }).catch(() => undefined);
        return "done anyway";
      }
    );

    const outcome = await run(
      job,
      { orderId: "o_1" },
      await httpRunApi(api.fetch),
      { report: true }
    );

    expect(outcome.kind).toBe("aborted");
    expect(outcome.kind === "aborted" && outcome.reason.code).toBe("run_ended");
    expect(api.seen.map((request) => request.path)).toEqual([
      sdkPath("checkpoints"),
    ]);
  });

  test("SDK-085: a job of defineJob is a ServeJob, and serve() gives its context the run token of the call and serve({ apiUrl })", async () => {
    const api = fakeApi(routes());
    const realFetch = globalThis.fetch;
    const realUrl = process.env.STRAIT_API_URL;
    globalThis.fetch = api.fetch as typeof globalThis.fetch;
    // serve({ apiUrl }) comes before the environment.
    process.env.STRAIT_API_URL = "https://env.strait.invalid";
    try {
      const sendEmail = defineJob(
        { slug: "send-email", input: Schema.Struct({ to: Schema.String }) },
        async (input, ctx) => {
          await ctx.checkpoint({ to: input.to });
          ctx.log.info("sent", { to: input.to });
          return { sent: true };
        }
      );
      const typed: AnyServeJob = sendEmail;
      const any: AnyServeJob = sendEmail;
      expect(typed.slug).toBe(any.slug);

      const response = await serve({
        jobs: [sendEmail],
        signingSecret: SECRET,
        apiUrl: BASE_URL,
      })(
        await signedRequest({
          job: "send-email",
          runId: RUN_ID,
          runToken: RUN_TOKEN,
        })
      );

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ sent: true });
      expect(api.seen.map((request) => request.path)).toEqual([
        sdkPath("checkpoints"),
        sdkPath("events"),
      ]);
      expect(
        api.seen.every(
          (request) =>
            request.headers.get("authorization") === `Bearer ${RUN_TOKEN}`
        )
      ).toBe(true);
      expect(api.seen.every((request) => request.url.origin === BASE_URL)).toBe(
        true
      );
    } finally {
      globalThis.fetch = realFetch;
      if (realUrl === undefined) {
        delete process.env.STRAIT_API_URL;
      } else {
        process.env.STRAIT_API_URL = realUrl;
      }
    }
  });

  test("a signed call without X-Run-Token fails with strait.missing_run_token, declared and not retried, even when the handler catches it", async () => {
    const api = fakeApi(routes());
    const realFetch = globalThis.fetch;
    globalThis.fetch = api.fetch as typeof globalThis.fetch;
    try {
      // The handler catches the error and returns: its result is dropped, the call still fails.
      const sendEmail = defineJob(
        { slug: "send-email", input: Schema.Struct({ to: Schema.String }) },
        async (input, ctx) => {
          await ctx.checkpoint({ to: input.to }).catch(() => undefined);
          return { sent: true };
        }
      );

      const response = await serve({
        jobs: [sendEmail],
        signingSecret: SECRET,
        apiUrl: BASE_URL,
      })(
        await signedRequest({
          job: "send-email",
          runId: RUN_ID,
          runToken: undefined,
        })
      );

      expect(response.status).toBe(422);
      expect(response.headers.get("content-type")).toContain(
        "application/vnd.strait.error+json"
      );
      const body = (await response.json()) as {
        readonly type: string;
        readonly retry: boolean;
        readonly message: string;
      };
      expect(body.type).toBe("strait.missing_run_token");
      expect(body.retry).toBe(false);
      expect(body.message).toContain("X-Run-Token");
      expect(body.message).toContain("Forward every X-* and Strait-* header");
      expect(api.seen).toEqual([]);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test("an unsigned local call without a run token runs on the in-memory run API", async () => {
    const api = fakeApi(routes());
    const realFetch = globalThis.fetch;
    const realEnv = process.env.NODE_ENV;
    const realSecret = process.env.STRAIT_SIGNING_SECRET;
    globalThis.fetch = api.fetch as typeof globalThis.fetch;
    process.env.NODE_ENV = "development";
    delete process.env.STRAIT_SIGNING_SECRET;
    const warn = spyOn(console, "warn").mockImplementation(() => undefined);
    const log = spyOn(console, "log").mockImplementation(() => undefined);
    try {
      const sendEmail = defineJob(
        { slug: "send-email", input: Schema.Struct({ to: Schema.String }) },
        async (input, ctx) => {
          await ctx.checkpoint({ to: input.to });
          await ctx.data.set("to", input.to);
          return { sent: await ctx.data.get("to") };
        }
      );

      const response = await serve({ jobs: [sendEmail] })(
        await signedRequest({
          job: "send-email",
          runId: RUN_ID,
          runToken: undefined,
          signature: null,
        })
      );

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ sent: "ada@example.com" });
      expect(api.seen).toEqual([]);
    } finally {
      warn.mockRestore();
      log.mockRestore();
      globalThis.fetch = realFetch;
      if (realEnv === undefined) {
        delete process.env.NODE_ENV;
      } else {
        process.env.NODE_ENV = realEnv;
      }
      if (realSecret !== undefined) {
        process.env.STRAIT_SIGNING_SECRET = realSecret;
      }
    }
  });

  test("SDK-085: a job of defineJob is a WorkerJob, runs on the worker's run API and stops on claim_lost", async () => {
    const api = fakeApi(
      routes((request) =>
        request.path === sdkPath("progress")
          ? apiError(409, "claim_lost", "another worker holds the run")
          : undefined
      )
    );
    const { promise: caught, resolve: markCaught } =
      Promise.withResolvers<boolean>();
    const charge = defineJob(
      { slug: "charge", input: Order },
      async (input, ctx) => {
        await ctx.checkpoint({ orderId: input.orderId });
        await ctx.progress(50, "half way").catch(() => {
          markCaught(ctx.signal.aborted);
        });
        return "charged";
      }
    );
    const asWorkerJob: WorkerJob = charge;
    expect(asWorkerJob.slug).toBe("charge");

    // What createWorker does with a call: check the input with job.schema, then call job.run with the run
    // context of runContextFor, spread with the fields of the call.
    const checked = await charge.schema.parse({ orderId: "o_1" });
    const workerCtx = createRunContextFromClient(
      createClient({ apiUrl: BASE_URL, apiKey: RUN_TOKEN, fetch: api.fetch }),
      RUN_ID,
      { attempt: 2 }
    );
    const call: WorkerRunContext = {
      ...workerCtx,
      idempotencyKey: "idem_1",
      assignmentId: "asg_1",
      deadline: undefined,
    };
    const thrown = await charge.run(checked, call).then(
      () => undefined,
      (error: unknown) => error
    );

    expect(isStraitError(thrown) && thrown.code).toBe("claim_lost");
    // The run rejects as soon as the server says claim_lost; the handler sees an aborted signal when its call fails.
    expect(await caught).toBe(true);
    expect(api.seen.map((request) => request.path)).toEqual([
      sdkPath("checkpoints"),
      sdkPath("progress"),
    ]);
    expect(
      api.seen.every(
        (request) =>
          request.headers.get("authorization") === `Bearer ${RUN_TOKEN}`
      )
    ).toBe(true);
    const refused = await charge.schema.parse({ orderId: 1 }).then(
      () => undefined,
      (error: unknown) => error
    );
    expect(isStraitError(refused) && refused.code).toBe("strait.invalid_input");
    expect(isStraitError(refused) && refused.field).toBe("orderId");
  });

  test("SDK-085: every call of the run API carries the run token of the attempt", async () => {
    const { ctx, seen } = wireContext(routes());
    await ctx.heartbeat();
    await ctx.checkpoint({ step: 1 });
    await ctx.progress(10, "started");
    ctx.log.info("hello");
    await sleep(5);

    expect(seen.length).toBe(4);
    for (const request of seen) {
      expect(request.headers.get("authorization")).toBe(`Bearer ${RUN_TOKEN}`);
      expect(request.path.startsWith(`/v2/sdk/runs/${RUN_ID}/`)).toBe(true);
    }
  });

  test("SDK-087: runJob sends heartbeats while the handler runs", async () => {
    const api = fakeApi(routes());
    const job = defineJob({ slug: "slow", input: Order }, async () => {
      await sleep(60);
      return "ok";
    });

    const outcome = await run(
      job,
      { orderId: "o_1" },
      await httpRunApi(api.fetch),
      { heartbeatMs: 10 }
    );

    expect(outcome).toEqual({ kind: "completed", output: "ok" });
    const beats = api.seen.filter(
      (request) => request.path === sdkPath("heartbeat")
    );
    expect(beats.length).toBeGreaterThanOrEqual(2);
    expect(beats.every((request) => request.method === "POST")).toBe(true);
  });

  test("SDK-087: a heartbeat the server fails does not crash the job", async () => {
    const api = fakeApi(
      routes((request) =>
        request.path.endsWith("/heartbeat")
          ? apiError(500, "internal_error", "store unavailable")
          : undefined
      )
    );
    const job = defineJob(
      { slug: "beats", input: Order },
      async (input, ctx) => {
        await ctx.heartbeat();
        await sleep(30);
        return input.orderId;
      }
    );

    const outcome = await run(
      job,
      { orderId: "o_9" },
      await httpRunApi(api.fetch),
      { heartbeatMs: 5 }
    );

    expect(outcome).toEqual({ kind: "completed", output: "o_9" });
    expect(
      api.seen.filter((request) => request.path.endsWith("/heartbeat")).length
    ).toBeGreaterThanOrEqual(2);
  });

  test("SDK-088: runJob records the result once with complete, or the error with fail", async () => {
    const ok = await Effect.runPromise(makeMemoryRunApi({ runId: RUN_ID }));
    const charge = defineJob({ slug: "charge", input: Order }, (input) => ({
      charged: input.orderId,
    }));
    expect(
      await run(charge, { orderId: "o_1" }, ok.api, { report: true })
    ).toEqual({
      kind: "completed",
      output: { charged: "o_1" },
    });
    const okCalls = await Effect.runPromise(ok.calls);
    expect(okCalls.filter((call) => call.name === "complete")).toEqual([
      { name: "complete", input: { charged: "o_1" } },
    ]);

    const bad = await Effect.runPromise(makeMemoryRunApi({ runId: RUN_ID }));
    const declined = defineJob({ slug: "declined", input: Order }, () => {
      throw new Error("card declined");
    });
    const outcome = await run(declined, { orderId: "o_1" }, bad.api, {
      report: true,
    });
    expect(outcome.kind === "failed" && outcome.error).toBe("card declined");
    expect(outcome.kind === "failed" && outcome.retryable).toBe(true);
    const badCalls = await Effect.runPromise(bad.calls);
    expect(badCalls.filter((call) => call.name === "fail")).toEqual([
      { name: "fail", input: "card declined" },
    ]);
    expect(badCalls.some((call) => call.name === "complete")).toBe(false);
  });

  test("SDK-088: a second complete fails with strait.already_finished; a conflict means already recorded; not_found fails", async () => {
    const conflict = fakeApi(
      routes((request) =>
        request.path.endsWith("/complete")
          ? apiError(409, "conflict", "the run already has a result")
          : undefined
      )
    );
    const finisher = await Effect.runPromise(
      makeFinisher(await httpRunApi(conflict.fetch))
    );
    await Effect.runPromise(finisher.complete({ ok: true }));
    const second = await Effect.runPromise(Effect.flip(finisher.fail("late")));
    expect(second.code).toBe("strait.already_finished");
    expect(conflict.seen.map((request) => request.path)).toEqual([
      sdkPath("complete"),
    ]);
    expect(conflict.seen[0]?.json).toEqual({ result: { ok: true } });

    const missing = fakeApi(
      routes((request) =>
        request.path.endsWith("/fail")
          ? apiError(404, "not_found", "no such run")
          : undefined
      )
    );
    const other = await Effect.runPromise(
      makeFinisher(await httpRunApi(missing.fetch))
    );
    const error = await Effect.runPromise(Effect.flip(other.fail("boom")));
    expect(error.code).toBe("not_found");
    expect(missing.seen[0]?.json).toEqual({ error: "boom" });
  });

  test("SDK-088: an input that does not match its schema fails the attempt without a retry", async () => {
    const memory = await Effect.runPromise(makeMemoryRunApi({ runId: RUN_ID }));
    let called = false;
    const job = defineJob({ slug: "checked", input: Order }, () => {
      called = true;
    });

    const outcome = await run(job, { orderId: 42 }, memory.api);

    expect(called).toBe(false);
    expect(outcome.kind).toBe("failed");
    expect(outcome.kind === "failed" && outcome.retryable).toBe(false);
    expect(outcome.kind === "failed" && outcome.error).toContain(
      "does not match its schema"
    );
  });

  test("SDK-089: log lines go to POST /events in batches of at most 500", async () => {
    const api = fakeApi(routes());
    const job = defineJob({ slug: "chatty", input: Order }, (_input, ctx) => {
      for (let line = 0; line < 1201; line += 1) {
        ctx.log.info(`line ${line}`, { line });
      }
      ctx.log.warn("careful");
    });

    await run(job, { orderId: "o_1" }, await httpRunApi(api.fetch), {
      flushMs: 60_000,
    });

    const batches = api.seen.filter(
      (request) => request.path === sdkPath("events")
    );
    const events = batches.map(
      (request) => (request.json as { events: unknown[] }).events
    );
    expect(events.map((batch) => batch.length)).toEqual([500, 500, 202]);
    const [firstBatch, , lastBatch] = events;
    expect(firstBatch?.[0]).toEqual({
      type: "log",
      level: "info",
      message: "line 0",
      data: { line: 0 },
    });
    expect(lastBatch?.at(-1)).toEqual({
      type: "log",
      level: "warn",
      message: "careful",
    });
  });

  test("SDK-089: progress is sent from 0 to 100 and refused outside it before any request", async () => {
    const { ctx, seen } = wireContext(routes());
    await ctx.progress(50, "half way", { step: "resize", etaSecs: 30 });

    expect(seen[0]?.path).toBe(sdkPath("progress"));
    expect(seen[0]?.json).toEqual({
      percent: 50,
      message: "half way",
      step: "resize",
      eta_secs: 30,
    });

    const errors = await Promise.all(
      [-1, 101, Number.NaN].map((percent) =>
        rejection(ctx.progress(percent, "bad"))
      )
    );
    for (const error of errors) {
      expect(error.code).toBe("strait.invalid_input");
      expect(error.field).toBe("percent");
    }
    expect(seen.length).toBe(1);
  });

  test("SDK-090: annotate is an annotation event; checkpoint and output go to their routes", async () => {
    const { ctx, seen } = wireContext(routes());
    await ctx.annotate({ customer: "acme", region: "eu" });
    await ctx.checkpoint({ line: 1000 });
    await ctx.output("report", { rows: 3 }, { schema: { type: "object" } });

    expect(seen.map((request) => request.path)).toEqual([
      sdkPath("events"),
      sdkPath("checkpoints"),
      sdkPath("outputs"),
    ]);
    expect(seen[0]?.json).toEqual({
      events: [
        { type: "annotation", annotations: { customer: "acme", region: "eu" } },
      ],
    });
    expect(seen[1]?.json).toEqual({ state: { line: 1000 } });
    expect(seen[2]?.json).toEqual({
      output_key: "report",
      value: { rows: 3 },
      schema: { type: "object" },
    });
  });

  test("SDK-090: annotate refuses more than 50 annotations, long keys and long values before sending", async () => {
    const { ctx, seen } = wireContext(routes());
    const many = Object.fromEntries(
      Array.from({ length: 51 }, (_, index) => [`k${index}`, "v"])
    );

    const errors = await Promise.all(
      [many, { ["k".repeat(129)]: "v" }, { key: "v".repeat(1025) }, {}].map(
        (annotations) => rejection(ctx.annotate(annotations))
      )
    );
    for (const error of errors) {
      expect(error.code).toBe("strait.invalid_input");
      expect(error.field).toBe("annotations");
    }
    expect(seen.length).toBe(0);
  });

  test("SDK-091: run data and job memory get, set, delete and list on the v2 routes and pages", async () => {
    const { ctx, seen } = wireContext(
      routes((request) => {
        const { path } = request;
        if (path === sdkPath("state") && request.method === "GET") {
          return json(200, {
            data: [fixtures.state("cursor", 42)],
            has_more: false,
          });
        }
        if (path === sdkPath("state") && request.method === "POST") {
          return json(200, fixtures.state("cursor", 42));
        }
        if (path === sdkPath("state/cursor") && request.method === "GET") {
          return json(200, fixtures.state("cursor", 42));
        }
        if (path === sdkPath("state/missing")) {
          return apiError(404, "not_found", "no such key");
        }
        if (path === sdkPath("state/cursor") && request.method === "DELETE") {
          return json(204, undefined);
        }
        if (path === sdkPath("memory") && request.method === "GET") {
          return json(200, {
            data: [fixtures.memory("seen", ["a"])],
            has_more: false,
          });
        }
        if (path === sdkPath("memory/seen") && request.method === "POST") {
          return json(200, fixtures.memory("seen", ["a"]));
        }
        if (path === sdkPath("memory/seen") && request.method === "GET") {
          return json(200, fixtures.memory("seen", ["a"]));
        }
        if (path === sdkPath("memory/seen") && request.method === "DELETE") {
          return json(204, undefined);
        }
      })
    );

    await ctx.data.set("cursor", 42);
    expect(await ctx.data.get("cursor", Schema.Number)).toBe(42);
    expect(await ctx.data.get("missing")).toBeUndefined();
    expect(await ctx.data.list()).toEqual([{ key: "cursor", value: 42 }]);
    await ctx.data.delete("cursor");
    await ctx.memory.set("seen", ["a"], { ttlSecs: 3600 });
    expect(await ctx.memory.get("seen")).toEqual(["a"]);
    expect(await ctx.memory.list()).toEqual([{ key: "seen", value: ["a"] }]);
    await ctx.memory.delete("seen");

    expect(seen.map((request) => `${request.method} ${request.path}`)).toEqual([
      `POST ${sdkPath("state")}`,
      `GET ${sdkPath("state/cursor")}`,
      `GET ${sdkPath("state/missing")}`,
      `GET ${sdkPath("state")}`,
      `DELETE ${sdkPath("state/cursor")}`,
      `POST ${sdkPath("memory/seen")}`,
      `GET ${sdkPath("memory/seen")}`,
      `GET ${sdkPath("memory")}`,
      `DELETE ${sdkPath("memory/seen")}`,
    ]);
    expect(seen[0]?.json).toEqual({ key: "cursor", value: 42 });
    expect(seen[5]?.json).toEqual({ value: ["a"], ttl_secs: 3600 });
  });

  test("SDK-091: a key that is empty or holds a NUL character is refused before any request", async () => {
    const { ctx, seen } = wireContext(routes());
    const errors = await Promise.all(
      ["", "a\u0000b"].flatMap((key) => [
        rejection(ctx.data.set(key, 1)),
        rejection(ctx.memory.get(key)),
      ])
    );
    for (const error of errors) {
      expect(error.code).toBe("strait.invalid_input");
      expect(error.field).toBe("key");
    }
    expect(seen.length).toBe(0);
  });

  test("SDK-092: spawn sends the job slug and the payload; continue sends the new payload", async () => {
    const { ctx, seen } = wireContext(routes());
    const child = await ctx.spawn(
      sendReceipt,
      { orderId: "o_1" },
      { waitForRun: true, timeout: "1m" }
    );
    const next = await ctx.continue({ page: 2 } as never);

    expect(child.id).toBe(RunId("run_2"));
    expect(child.parent_run_id).toBe(RUN_ID);
    expect(next.status).toBe("queued");
    expect(seen.map((request) => request.path)).toEqual([
      sdkPath("spawn"),
      sdkPath("continue"),
    ]);
    expect(seen[0]?.json).toEqual({
      job_slug: "send-receipt",
      payload: { orderId: "o_1" },
      await_completion: true,
      await_timeout_secs: 60,
    });
    expect(seen[1]?.json).toEqual({ payload: { page: 2 } });
  });

  test("spawn and waitForEvent refuse a timeout that is no duration and the option names of 0.7", async () => {
    const { ctx, seen } = wireContext(routes());
    const order = { orderId: "o_1" };
    const errors = await Promise.all([
      rejection(
        ctx.spawn(sendReceipt, order, {
          waitForRun: true,
          timeout: "1 minute" as never,
        })
      ),
      rejection(ctx.waitForEvent(orderPaid, { timeout: -1 })),
      rejection(
        ctx.spawn(sendReceipt, order, { awaitCompletion: true } as never)
      ),
      rejection(ctx.waitForEvent(orderPaid, { timeoutSecs: 60 } as never)),
    ]);
    expect(errors.map((error) => [error.code, error.field])).toEqual([
      ["strait.invalid_input", "timeout"],
      ["strait.invalid_input", "timeout"],
      ["strait.invalid_input", "awaitCompletion"],
      ["strait.invalid_input", "timeoutSecs"],
    ]);
    expect(errors[2]?.message).toContain(
      "ctx.spawn takes waitForRun, not awaitCompletion"
    );
    expect(seen).toEqual([]);
  });

  test("spawn checks the input with the schema of the job before it sends anything", async () => {
    const { ctx, seen } = wireContext(routes());
    const error = await rejection(
      ctx.spawn(sendReceipt, { orderId: 1 } as never)
    );
    expect(error.code).toBe("strait.invalid_input");
    expect(error.message).toContain('the job "send-receipt"');
    expect(error.message).toContain("orderId");
    expect(seen).toEqual([]);
  });

  test("SDK-093: waitForEvent opens a wait and a timeout above the maximum is the server's validation error", async () => {
    const { ctx, seen } = wireContext(
      routes((request) =>
        request.path.endsWith("/wait-for-event") &&
        (request.json as { timeout_secs?: number }).timeout_secs === 10_000_000
          ? apiError(
              400,
              "validation_failed",
              "timeout_secs is above the maximum",
              { field: "timeout_secs" }
            )
          : undefined
      )
    );

    const wait = await ctx.waitForEvent(orderPaid, {
      timeout: "10m",
      filter: { amount: { gt: 10 } },
    });
    expect(wait).toEqual(fixtures.wait);
    expect(seen[0]?.json).toEqual({
      event_key: "order.paid",
      timeout_secs: 600,
      filter_expr: { amount: { gt: 10 } },
    });

    const error = await rejection(
      ctx.waitForEvent(orderPaid, { timeout: 10_000_000_000 })
    );
    expect(error.code).toBe("validation_failed");
    expect(error.field).toBe("timeout_secs");
    expect(error.requestId).toBe("req_test_1");
  });

  test("an Effect job runs on the same runtime and its handler error fails the attempt", async () => {
    const memory = await Effect.runPromise(makeMemoryRunApi({ runId: RUN_ID }));
    const job = defineEffectJob(
      { slug: "effect-job", input: Order, errors: [NoFunds] },
      (input, ctx) =>
        ctx.log
          .info(`charging ${input.orderId}`)
          .pipe(Effect.andThen(Effect.fail(new NoFunds())))
    );

    const outcome = await run(job, { orderId: "o_1" }, memory.api);

    expect(outcome.kind === "failed" && outcome.error).toBe("no_funds");
    const calls = await Effect.runPromise(memory.calls);
    expect(calls).toEqual([
      {
        name: "events",
        input: [{ type: "log", level: "info", message: "charging o_1" }],
      },
    ]);
  });
});
