/**
 * The one run context of a job: what it says about its call is there and the same in `serve()`, on a worker and in
 * `testJob`, for both flavors of `defineJob`.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { inspect } from "node:util";
import { create } from "@bufbuild/protobuf";
import { timestampFromMs } from "@bufbuild/protobuf/wkt";
import { Effect, Schema } from "effect";
import { defineJob as defineEffectJob } from "../src/effect/index";
import type { RunContext } from "../src/index";
import { defineJob } from "../src/index";
import type { AnyJob } from "../src/job/types";
import { serve } from "../src/serve/index";
import { testJob } from "../src/testing/index";
import type { TaskAssignment } from "../src/worker/_generated/worker/v1/worker_pb";
import { TaskAssignmentSchema } from "../src/worker/_generated/worker/v1/worker_pb";
import type { WorkerHandle } from "../src/worker/index";
import { createWorker } from "../src/worker/index";
import { RUN_TOKEN, SECRET, signedRequest } from "./serve/harness";
import { goldenServer, makeFakeGateway, server } from "./worker/fake-gateway";

type Said = Pick<
  RunContext,
  "attempt" | "deadline" | "idempotencyKey" | "runId"
>;

const said: { ctx: Said | undefined; printed: string } = {
  ctx: undefined,
  printed: "",
};

const keep = (ctx: Said) => {
  said.ctx = ctx;
  said.printed = inspect(ctx, { depth: 9, showHidden: true });
};

const JOBS: readonly (readonly [string, AnyJob])[] = [
  [
    "a Promise job",
    defineJob({ slug: "job", input: Schema.Unknown }, async (_, ctx) =>
      keep(ctx)
    ),
  ],
  [
    "an Effect job",
    defineEffectJob({ slug: "job", input: Schema.Unknown }, (_, ctx) =>
      Effect.sync(() => keep(ctx))
    ),
  ],
];

const workers: WorkerHandle[] = [];
afterEach(async () => {
  said.ctx = undefined;
  said.printed = "";
  await Promise.all(workers.splice(0).map((worker) => worker.stop()));
});

/** Runs one call of `job` on a worker. */
const onWorker = async (
  job: AnyJob,
  over: Partial<Omit<TaskAssignment, "$typeName">>
) => {
  const gateway = makeFakeGateway();
  const worker = createWorker({
    apiKey: "sk_test",
    apiUrl: "http://127.0.0.1:1",
    address: "localhost:1",
    transport: gateway.transport,
    jobs: [job],
    logger: false,
  });
  workers.push(worker);
  const starting = worker.start();
  const stream = await gateway.nextStream();
  await stream.next("registration");
  stream.connect();
  await starting;
  const golden = goldenServer("task_assignment_job").payload
    .value as TaskAssignment;
  stream.send(
    server({
      payload: {
        case: "taskAssignment",
        value: create(TaskAssignmentSchema, {
          ...golden,
          hmacSignature: "",
          hmacTimestamp: "",
          jobSlug: job.slug,
          runTokenJwt: RUN_TOKEN,
          idempotencyKey: "idem_worker",
          attempt: 2,
          timeoutMs: 0n,
          timeoutSecs: 0,
          ...over,
        }),
      },
    })
  );
  const result = await stream.next("taskResult");
  expect(result.status).toBe("success");
};

describe.each(JOBS)("%s", (_, job) => {
  test("in serve() has the key and the deadline of the call, and no token", async () => {
    const deadline = new Date(Date.now() + 60_000);
    const response = await serve({ jobs: [job], signingSecret: SECRET })(
      await signedRequest({
        job: "job",
        deadline,
        idempotencyKey: "idem_serve",
        headers: { "x-attempt": "2" },
      })
    );
    expect(response.status).toBe(200);
    expect(said.ctx).toMatchObject({
      attempt: 2,
      idempotencyKey: "idem_serve",
      deadline,
    });
    expect(said.printed).not.toContain(RUN_TOKEN);
  });

  test("on a worker has the key and the deadline of the call, and no token", async () => {
    const at = Date.now() + 60_000;
    await onWorker(job, { deadline: timestampFromMs(at) });
    expect(said.ctx).toMatchObject({
      attempt: 2,
      idempotencyKey: "idem_worker",
      deadline: new Date(at),
    });
    expect(said.printed).not.toContain(RUN_TOKEN);
  });

  test("on a worker has the timeout as its deadline when that comes first", async () => {
    const before = Date.now();
    await onWorker(job, {
      deadline: timestampFromMs(before + 60_000),
      timeoutMs: 5000n,
    });
    const left = (said.ctx?.deadline?.getTime() ?? 0) - before;
    expect(left).toBeGreaterThanOrEqual(5000);
    expect(left).toBeLessThan(30_000);
  });

  test("on a worker without a deadline has none", async () => {
    await onWorker(job, { deadline: undefined });
    expect(said.ctx).toHaveProperty("deadline", undefined);
  });

  test("in testJob has what the options say, else a key of its own and no deadline", async () => {
    await testJob(job, undefined as never);
    expect(said.ctx).toMatchObject({ idempotencyKey: "ik_test" });
    expect(said.ctx).toHaveProperty("deadline", undefined);
    const deadline = new Date("2030-01-01T00:00:00Z");
    await testJob(job, undefined as never, {
      deadline,
      idempotencyKey: "idem_test",
    });
    expect(said.ctx).toMatchObject({ idempotencyKey: "idem_test", deadline });
  });
});

test("a job without defineJob gets no run token from serve(), by name or in print", async () => {
  const response = await serve({
    signingSecret: SECRET,
    jobs: [{ slug: "plain", run: (_: unknown, ctx) => keep(ctx) }],
  })(await signedRequest({ job: "plain" }));
  expect(response.status).toBe(200);
  expect(said.ctx).toHaveProperty("idempotencyKey");
  expect(said.ctx).not.toHaveProperty("runToken");
  expect(said.printed).not.toContain(RUN_TOKEN);
});
