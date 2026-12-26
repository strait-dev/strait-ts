import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { create, toJson } from "@bufbuild/protobuf";
import { timestampFromMs, timestampMs } from "@bufbuild/protobuf/wkt";
import { Code } from "@connectrpc/connect";
import { CryptoHasher, serve } from "bun";
import { Schema } from "effect";
import { defineJob } from "../../src/job/define";
import { DeclaredErrorTypeId } from "../../src/serve/protocol";
import { defineTool } from "../../src/tools/define";
import type { WorkerHandle, WorkerJob, WorkerOptions } from "../../src/worker";
import { createWorker } from "../../src/worker";
import type { TaskAssignment } from "../../src/worker/_generated/worker/v1/worker_pb";
import {
  CancelTaskSchema,
  ErrorCode,
  FailureReason,
  TaskAssignmentSchema,
  WorkerMessageSchema,
  WorkflowCallSchema,
} from "../../src/worker/_generated/worker/v1/worker_pb";
import { callBudgetMs } from "../../src/worker/call";
import { reconnectDelayMs, retryAfterDelayMs } from "../../src/worker/worker";
import { defineWorkflow } from "../../src/workflow";
import type { FakeGateway, FakeStream } from "./fake-gateway";
import {
  goldenServer,
  goldenWorker,
  makeFakeGateway,
  server,
} from "./fake-gateway";

const workers: WorkerHandle[] = [];
afterEach(async () => {
  await Promise.all(workers.splice(0).map((worker) => worker.stop()));
});

const start = (
  gateway: FakeGateway,
  options: Partial<WorkerOptions> = {}
): WorkerHandle => {
  const worker = createWorker({
    apiKey: "sk_test_worker",
    transport: gateway.transport,
    workerId: "worker-1",
    name: "Receipts",
    queues: ["default"],
    hostname: "ip-10-0-0-1",
    metadata: { region: "us-east-1" },
    slots: 8,
    heartbeatInterval: 20,
    apiUrl: "http://127.0.0.1:1",
    reconnect: { initialDelay: 5, maxDelay: 20, jitter: 0 },
    ...options,
  });
  workers.push(worker);
  return worker;
};

/** Starts a worker, accepts its registration and gives the registered stream. */
const connected = async (
  gateway: FakeGateway,
  options: Partial<WorkerOptions> = {}
): Promise<{ worker: WorkerHandle; stream: FakeStream }> => {
  const worker = start(gateway, options);
  const starting = worker.start();
  const stream = await gateway.nextStream();
  await stream.next("registration");
  stream.connect();
  await starting;
  return { worker, stream };
};

const assignment = (
  overrides: Partial<Omit<TaskAssignment, "$typeName">> = {}
): ReturnType<typeof server> => {
  const golden = goldenServer("task_assignment_job");
  const base = golden.payload.value as TaskAssignment;
  return server({
    payload: {
      case: "taskAssignment",
      value: create(TaskAssignmentSchema, {
        ...base,
        hmacSignature: "",
        hmacTimestamp: "",
        ...overrides,
      }),
    },
  });
};

const json = (value: unknown): Uint8Array =>
  new TextEncoder().encode(JSON.stringify(value));

const text = (bytes: Uint8Array): unknown =>
  JSON.parse(new TextDecoder().decode(bytes));

const sendReceipt = (
  run: (
    input: { order_id: string },
    ctx: Parameters<NonNullable<WorkerJob["run"]>>[1]
  ) => unknown
): WorkerJob => ({ slug: "send-receipt", run });

describe("SDK-066: worker over the gRPC stream", () => {
  test("SDK-066: registers on protocol 1.0, gets an assignment and returns its result", async () => {
    const gateway = makeFakeGateway();
    const { stream } = await connected(gateway, {
      jobs: [sendReceipt((input) => ({ receipt: input.order_id }))],
    });
    expect(stream.headers.get("authorization")).toBe("Bearer sk_test_worker");
    const [registration] = stream.all("registration");
    expect(registration?.protocolVersion).toBe("1.0");
    expect(registration?.sdkLanguage).toBe("typescript");
    expect(registration?.jobSlugs).toEqual(["send-receipt"]);
    stream.send(assignment());
    const result = await stream.next("taskResult");
    expect(result.status).toBe("success");
    expect(text(result.outputJson)).toEqual({ receipt: "ord_123" });
    expect(result.claimGeneration).toBe(3n);
  });
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A promise and the function that resolves it. */
const gate = () => {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
};

const rejection = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => {
      throw new Error("expected a rejection");
    },
    (error: unknown) => error
  );

/** A worker message without the fields that change from run to run. */
const stable = (kind: "taskResult" | "heartbeat", value: object) => {
  const message = create(WorkerMessageSchema, {
    payload: { case: kind, value } as never,
  });
  const out = toJson(WorkerMessageSchema, message) as Record<
    string,
    Record<string, unknown>
  >;
  return Object.fromEntries(
    Object.entries(out).map(([name, body]) => {
      const { durationMs: _duration, sentAt: _sentAt, ...rest } = body;
      return [name, rest];
    })
  );
};

describe("SDK-068: a job gets the same call on the worker as over HTTP", () => {
  test("SDK-068: the handler gets the input, the idempotency key, the deadline and an abort signal", async () => {
    const gateway = makeFakeGateway();
    let seen: Record<string, unknown> = {};
    const { stream } = await connected(gateway, {
      jobs: [
        sendReceipt((input, ctx) => {
          seen = {
            input,
            runId: ctx.runId,
            attempt: ctx.attempt,
            key: ctx.idempotencyKey,
            deadline: ctx.deadline?.toISOString(),
            aborted: ctx.signal.aborted,
          };
          return null;
        }),
      ],
    });
    // Without the timeout of the fixture, which ends the call first: then `ctx.deadline` is the time of the timeout.
    const golden = goldenServer("task_assignment_deadline").payload
      .value as TaskAssignment;
    stream.send(assignment({ ...golden, timeoutMs: 0n, timeoutSecs: 0 }));
    const result = await stream.next("taskResult");
    expect(result.status).toBe("success");
    expect(text(result.outputJson)).toBeNull();
    expect(seen).toEqual({
      input: { order_id: "ord_123" },
      runId: "run_01h455vb4pex5vsknk084sn02q",
      attempt: 1,
      key: "example-idempotency-key",
      deadline: "2030-01-02T03:04:05.678Z",
      aborted: false,
    });
  });

  test("[worker-checkpoint] a retry gets the last checkpoint, its time and the error before it; a first attempt gets none", async () => {
    const gateway = makeFakeGateway();
    const { stream } = await connected(gateway, {
      jobs: [
        sendReceipt((_input, ctx) => ({
          checkpoint: ctx.lastCheckpoint ?? "none",
          at: ctx.lastCheckpointAt ?? "none",
          error: ctx.previousError ?? "none",
        })),
      ],
    });
    const seen = async (
      assignmentId: string,
      over: Parameters<typeof assignment>[0]
    ) => {
      stream.send(assignment({ assignmentId, ...over }));
      return text((await stream.next("taskResult")).outputJson);
    };
    const none = { checkpoint: "none", at: "none", error: "none" };
    expect(await seen("a-1", { attempt: 1 })).toEqual(none);
    expect(
      await seen("a-2", {
        attempt: 2,
        lastCheckpointJson: json({ page: 7 }),
        checkpointAt: timestampFromMs(Date.parse("2026-06-01T12:00:00Z")),
        previousError: "no stock",
      })
    ).toEqual({
      checkpoint: { page: 7 },
      at: "2026-06-01T12:00:00.000Z",
      error: "no stock",
    });
    expect(
      await seen("a-3", {
        attempt: 3,
        lastCheckpointJson: new TextEncoder().encode("{cut"),
      })
    ).toEqual(none);
  });

  test("[no-jobs] only a worker with no job and no tool says that it runs none", async () => {
    const said = async (options: Partial<WorkerOptions>) => {
      const { stream } = await connected(makeFakeGateway(), options);
      return stream.all("registration")[0]?.noJobs;
    };
    const flow = defineWorkflow({ slug: "flow" }, () => null);
    const tool = defineTool(
      {
        name: "look-up",
        input: Schema.Struct({ n: Schema.Number }),
        output: Schema.Null,
      },
      () => null
    );
    expect(await said({ workflows: [flow] })).toBe(true);
    expect(await said({ workflows: [flow], tools: [tool] })).toBe(false);
    expect(await said({ jobs: [sendReceipt(() => null)] })).toBe(false);
  });
});

describe("SDK-069: connection token", () => {
  test("SDK-069: the worker asks for a new token on the open stream after refresh_after_ms, with the newest token", async () => {
    const gateway = makeFakeGateway();
    const worker = start(gateway);
    const starting = worker.start();
    const stream = await gateway.nextStream();
    await stream.next("registration");
    stream.send(
      server({ payload: { case: "ack", value: { id: "worker-1" } } })
    );
    stream.send(
      server({
        payload: {
          case: "connected",
          value: {
            protocolVersion: "1.0",
            connectionToken: {
              token: "example-connection-token",
              refreshAfterMs: 30n,
            },
          },
        },
      })
    );
    await starting;
    const refresh = await stream.next("tokenRefresh");
    expect(
      toJson(
        WorkerMessageSchema,
        create(WorkerMessageSchema, {
          payload: { case: "tokenRefresh", value: refresh },
        })
      )
    ).toEqual(toJson(WorkerMessageSchema, goldenWorker("token_refresh")));
    const next = goldenServer("connection_token");
    if (next.payload.case === "connectionToken") {
      next.payload.value.refreshAfterMs = 30n;
    }
    stream.send(next);
    const second = await stream.next("tokenRefresh");
    expect(second.token).toBe("example-connection-token-2");
    expect(gateway.streams.length).toBe(1);
  });
});

describe("SDK-070 to SDK-072: a key the gateway refuses stops the worker", () => {
  test("SDK-070: a bad key stops the worker with auth_failed and the fix; it does not reconnect", async () => {
    const gateway = makeFakeGateway();
    const worker = start(gateway);
    const starting = worker.start();
    const stream = await gateway.nextStream();
    await stream.next("registration");
    stream.end({
      code: Code.Unauthenticated,
      detail: {
        code: ErrorCode.AUTH_FAILED,
        message: "the API key was refused",
      },
    });
    const error = (await rejection(starting)) as {
      code: string;
      message: string;
      _tag: string;
    };
    expect(error._tag).toBe("WorkerError");
    expect(error.code).toBe("auth_failed");
    expect(error.message).toContain("workers:connect");
    expect(error.message).toContain(
      "https://docs.strait.dev/errors/auth_failed"
    );
    expect(await rejection(worker.closed)).toBe(error);
    await sleep(50);
    expect(gateway.streams.length).toBe(1);
  });

  test("SDK-070: an unauthenticated status without a detail stops the worker too", async () => {
    const gateway = makeFakeGateway();
    const worker = start(gateway);
    const starting = worker.start();
    const stream = await gateway.nextStream();
    stream.end({ code: Code.Unauthenticated });
    const error = (await rejection(starting)) as { code: string };
    expect(error.code).toBe("auth_failed");
    await sleep(30);
    expect(gateway.streams.length).toBe(1);
  });

  test("SDK-071: a key revoked while connected stops the worker with credential_ended", async () => {
    const gateway = makeFakeGateway();
    const { worker, stream } = await connected(gateway);
    stream.end({
      code: Code.Unauthenticated,
      detail: {
        code: ErrorCode.CREDENTIAL_ENDED,
        message: "the API key was revoked",
      },
    });
    const error = (await rejection(worker.closed)) as {
      code: string;
      message: string;
    };
    expect(error.code).toBe("credential_ended");
    expect(error.message).toContain("new API key");
    await sleep(30);
    expect(gateway.streams.length).toBe(1);
  });

  test("SDK-072: a key that expires ends the stream at expiry; the worker refreshed until then and stops typed", async () => {
    const gateway = makeFakeGateway();
    const worker = start(gateway);
    const starting = worker.start();
    const stream = await gateway.nextStream();
    await stream.next("registration");
    stream.send(
      server({
        payload: {
          case: "connected",
          value: {
            protocolVersion: "1.0",
            connectionToken: { token: "t1", refreshAfterMs: 10n },
          },
        },
      })
    );
    await starting;
    expect((await stream.next("tokenRefresh")).token).toBe("t1");
    stream.end({
      code: Code.Unauthenticated,
      detail: {
        code: ErrorCode.CREDENTIAL_ENDED,
        message: "the API key expired",
      },
    });
    expect(((await rejection(worker.closed)) as { code: string }).code).toBe(
      "credential_ended"
    );
  });
});

describe("SDK-073 and SDK-074: protocol version", () => {
  test("SDK-073: the worker speaks the current version, 1.0, as the golden registration does", async () => {
    const gateway = makeFakeGateway();
    const { stream } = await connected(gateway);
    const golden = goldenWorker("registration");
    const [sent] = stream.all("registration");
    if (golden.payload.case !== "registration") {
      throw new Error("golden registration");
    }
    expect(sent?.protocolVersion).toBe(golden.payload.value.protocolVersion);
    expect(sent?.sdkLanguage).toBe(golden.payload.value.sdkLanguage);
    expect(sent?.workerId).toBe(golden.payload.value.workerId);
    expect(sent?.metadata).toEqual(golden.payload.value.metadata);
  });

  test("SDK-073: a gateway that accepts this version with an upgrade notice keeps the worker running and tells the person", async () => {
    const gateway = makeFakeGateway();
    const notices: string[] = [];
    const worker = start(gateway, {
      jobs: [sendReceipt(() => ({ ok: true }))],
      onNotice: (notice) => notices.push(`${notice.kind}: ${notice.message}`),
    });
    const starting = worker.start();
    const stream = await gateway.nextStream();
    await stream.next("registration");
    stream.connect(goldenServer("connected_previous"));
    await starting;
    expect(notices).toEqual(["upgrade: Upgrade the SDK."]);
    stream.send(assignment());
    expect((await stream.next("taskResult")).status).toBe("success");
  });

  test("SDK-074: a version that is too old stops the worker with upgrade_required and the versions the gateway accepts", async () => {
    const gateway = makeFakeGateway();
    const worker = start(gateway);
    const starting = worker.start();
    const stream = await gateway.nextStream();
    await stream.next("registration");
    const golden = goldenServer("error_version");
    if (golden.payload.case !== "error") {
      throw new Error("golden error");
    }
    stream.end({ code: Code.FailedPrecondition, detail: golden.payload.value });
    const error = (await rejection(starting)) as {
      code: string;
      message: string;
      minimumVersion: string;
      maximumVersion: string;
    };
    expect(error.code).toBe("upgrade_required");
    expect(error.message).toContain("Upgrade @strait/ts");
    expect(error.message).toContain("1.0 to 1.0");
    expect(error.minimumVersion).toBe("1.0");
    expect(error.maximumVersion).toBe("1.0");
    await sleep(30);
    expect(gateway.streams.length).toBe(1);
  });

  for (const [code, name] of [
    [ErrorCode.VERSION_INVALID, "version_invalid"],
    [ErrorCode.SERVER_OLDER, "server_older"],
  ] as const) {
    test(`SDK-074: ${name} stops the worker with a typed error`, async () => {
      const gateway = makeFakeGateway();
      const worker = start(gateway);
      const starting = worker.start();
      const stream = await gateway.nextStream();
      stream.end({
        code: Code.FailedPrecondition,
        detail: {
          code,
          message: "refused",
          minimumVersion: "1.0",
          maximumVersion: "1.0",
        },
      });
      expect(((await rejection(starting)) as { code: string }).code).toBe(name);
    });
  }
});

describe("SDK-075: credits", () => {
  test("SDK-075: after connected the worker sends its credit total, as the golden message", async () => {
    const gateway = makeFakeGateway();
    const { stream } = await connected(gateway, { slots: 8 });
    const credits = await stream.next("credits");
    expect(
      toJson(
        WorkerMessageSchema,
        create(WorkerMessageSchema, {
          payload: { case: "credits", value: credits },
        })
      )
    ).toEqual(toJson(WorkerMessageSchema, goldenWorker("credits")));
  });

  test("SDK-075: never more than the credit count of calls run at once; every call still gets its result", async () => {
    const gateway = makeFakeGateway();
    let runningNow = 0;
    let most = 0;
    const release = gate();
    const { stream } = await connected(gateway, {
      slots: 2,
      jobs: [
        sendReceipt(async () => {
          runningNow += 1;
          most = Math.max(most, runningNow);
          await release.opened;
          runningNow -= 1;
          return { ok: true };
        }),
      ],
    });
    expect((await stream.next("credits")).total).toBe(2);
    for (const n of [1, 2, 3, 4]) {
      stream.send(assignment({ assignmentId: `a-${n}`, runId: `run_${n}` }));
    }
    await sleep(50);
    expect(runningNow).toBe(2);
    const heartbeat = await stream.next("heartbeat");
    expect(heartbeat.slotsAvailable).toBe(0);
    release.open();
    const ids = new Set<string>();
    for (const _ of [1, 2, 3, 4]) {
      // biome-ignore lint/performance/noAwaitInLoops: results arrive one at a time
      ids.add((await stream.next("taskResult")).assignmentId);
    }
    expect(ids).toEqual(new Set(["a-1", "a-2", "a-3", "a-4"]));
    expect(most).toBe(2);
  });
});

describe("SDK-076 and SDK-077: ack, heartbeat, result", () => {
  test("SDK-076: an assignment is acked, heartbeats renew the lease, and the result completes it, as the golden messages", async () => {
    const gateway = makeFakeGateway();
    const { stream } = await connected(gateway, {
      jobs: [sendReceipt(() => ({ ok: true }))],
    });
    stream.send(goldenServer("task_assignment_job"));
    const ack = await stream.next("ack");
    expect(
      toJson(
        WorkerMessageSchema,
        create(WorkerMessageSchema, { payload: { case: "ack", value: ack } })
      )
    ).toEqual(toJson(WorkerMessageSchema, goldenWorker("ack")));
    const result = await stream.next("taskResult");
    const golden = goldenWorker("task_result_success");
    if (golden.payload.case !== "taskResult") {
      throw new Error("golden result");
    }
    // The golden assignment is attempt 2; the golden result answers attempt 1 of the same call.
    expect(stable("taskResult", { ...result, attempt: 1 })).toEqual(
      stable("taskResult", golden.payload.value)
    );
    const heartbeat = await stream.next("heartbeat");
    expect(heartbeat.slotsAvailable).toBe(8);
    const { sentAt } = heartbeat;
    if (sentAt === undefined) {
      throw new Error("the heartbeat has no sent_at");
    }
    expect(Math.abs(timestampMs(sentAt) - Date.now())).toBeLessThan(5000);
  });

  test("SDK-077: heartbeats go on while a call runs, and every attempt of a run gets the same idempotency key", async () => {
    const gateway = makeFakeGateway();
    const keys: string[] = [];
    const release = gate();
    const { stream } = await connected(gateway, {
      jobs: [
        sendReceipt(async (_input, ctx) => {
          keys.push(ctx.idempotencyKey);
          await release.opened;
          return { ok: true };
        }),
      ],
    });
    stream.send(assignment({ assignmentId: "a-1", attempt: 1 }));
    const before = stream.all("heartbeat").length;
    // Under load a heartbeat comes late, so wait for them and not for a time.
    for (
      let tries = 0;
      tries < 200 && stream.all("heartbeat").length <= before + 1;
      tries += 1
    ) {
      // biome-ignore lint/performance/noAwaitInLoops: it looks again after a pause
      await sleep(10);
    }
    expect(stream.all("heartbeat").length).toBeGreaterThan(before + 1);
    expect(stream.all("heartbeat").at(-1)?.slotsAvailable).toBe(7);
    release.open();
    await stream.next("taskResult");
    stream.send(
      assignment({ assignmentId: "a-2", attempt: 2, claimGeneration: 4n })
    );
    const second = await stream.next("taskResult");
    expect(second.attempt).toBe(2);
    expect(second.claimGeneration).toBe(4n);
    expect(keys).toEqual([
      "example-idempotency-key",
      "example-idempotency-key",
    ]);
  });
});

describe("SDK-076: failed results", () => {
  test("SDK-076: a declared error is sent typed, with its retry choice and data, as the golden result", async () => {
    const gateway = makeFakeGateway();
    const { stream } = await connected(gateway, {
      jobs: [
        sendReceipt(() => {
          throw Object.assign(new Error("no funds"), {
            [DeclaredErrorTypeId]: {
              type: "card_declined",
              message: "no funds",
              retry: false,
              data: { code: 51 },
            },
          });
        }),
      ],
    });
    stream.send(assignment({ attempt: 1 }));
    const result = await stream.next("taskResult");
    const golden = goldenWorker("task_result_declared");
    if (golden.payload.case !== "taskResult") {
      throw new Error("golden result");
    }
    expect(result.status).toBe("failed");
    expect(result.declaredError).toEqual(golden.payload.value.declaredError);
    expect(result.failureReason).toBe(FailureReason.NON_RETRYABLE);
  });

  test("SDK-076: an input that fails the job's schema fails the call, not retried, before the handler runs", async () => {
    const gateway = makeFakeGateway();
    let ran = false;
    const { stream } = await connected(gateway, {
      jobs: [
        {
          slug: "send-receipt",
          schema: {
            parse: () =>
              Promise.reject(new Error("order_id: expected a number")),
          },
          run: () => {
            ran = true;
          },
        },
      ],
    });
    stream.send(assignment());
    const result = await stream.next("taskResult");
    expect(result.status).toBe("failed");
    expect(result.failureReason).toBe(FailureReason.NON_RETRYABLE);
    expect(result.errorMessage).toContain("order_id: expected a number");
    expect(ran).toBe(false);
  });

  test("SDK-076: a call past its deadline aborts the handler's signal and fails", async () => {
    const gateway = makeFakeGateway();
    let aborted = false;
    const { stream } = await connected(gateway, {
      jobs: [
        sendReceipt(
          (_input, ctx) =>
            new Promise((resolve) => {
              ctx.signal.addEventListener("abort", () => {
                aborted = true;
                resolve(null);
              });
            })
        ),
      ],
    });
    stream.send(assignment({ timeoutMs: 30n }));
    const result = await stream.next("taskResult");
    expect(result.status).toBe("failed");
    expect(result.errorMessage).toContain("deadline");
    expect(aborted).toBe(true);
  });

  test("SDK-076: a signed call with a wrong signature fails without running the handler", async () => {
    const gateway = makeFakeGateway();
    let ran = false;
    const { stream } = await connected(gateway, {
      signingSecret: "whsec_test",
      jobs: [
        sendReceipt(() => {
          ran = true;
        }),
      ],
    });
    stream.send(
      assignment({
        hmacTimestamp: String(Math.floor(Date.now() / 1000)),
        hmacSignature: `v1=${"0".repeat(64)}`,
      })
    );
    const result = await stream.next("taskResult");
    expect(result.status).toBe("failed");
    expect(result.errorMessage).toContain("signature");
    expect(result.errorMessage).toContain("endpoint_signing_secret");
    expect(ran).toBe(false);
  });
});

describe("SDK-078 and SDK-079: results across a drop", () => {
  test("SDK-078: a result carries the claim of its call; a stale-assignment refusal drops the call, so it is never sent again", async () => {
    const gateway = makeFakeGateway();
    const { stream } = await connected(gateway, {
      jobs: [sendReceipt(() => ({ ok: true }))],
    });
    stream.send(assignment({ claimGeneration: 9n }));
    const result = await stream.next("taskResult");
    expect(result.claimGeneration).toBe(9n);
    stream.send(
      server({
        payload: {
          case: "error",
          value: {
            code: ErrorCode.STALE_ASSIGNMENT,
            message: "the answer was dropped",
            runId: result.runId,
            assignmentId: result.assignmentId,
          },
        },
      })
    );
    await sleep(20);
    stream.end({
      code: Code.Unavailable,
      detail: { code: ErrorCode.UNAVAILABLE },
    });
    const next = await gateway.nextStream();
    const registration = await next.next("registration");
    expect(registration.inFlightTasks).toEqual([]);
  });

  test("SDK-079: a result sent just before the stream drops is reported again on the next stream, so it wins", async () => {
    const gateway = makeFakeGateway();
    const { stream } = await connected(gateway, {
      jobs: [sendReceipt(() => ({ receipt: "rcpt_1" }))],
    });
    stream.send(assignment());
    const result = await stream.next("taskResult");
    stream.end({ code: Code.Unavailable });
    const next = await gateway.nextStream();
    const registration = await next.next("registration");
    expect(registration.inFlightTasks).toHaveLength(1);
    const [reported] = registration.inFlightTasks;
    expect(reported?.status).toBe("completed");
    expect(reported?.assignmentId).toBe(result.assignmentId);
    expect(reported?.claimGeneration).toBe(3n);
    expect(text(reported?.outputJson ?? new Uint8Array())).toEqual({
      receipt: "rcpt_1",
    });
  });

  /** A worker that sent an answer 61 s ago by its clock. */
  const answeredLongAgo = async () => {
    const gateway = makeFakeGateway();
    const { stream } = await connected(gateway, {
      jobs: [sendReceipt(() => ({ receipt: "rcpt_1" }))],
    });
    stream.send(assignment());
    await stream.next("taskResult");
    setSystemTime(new Date(Date.now() + 61_000));
    return { gateway, stream };
  };
  const reportedAfter = async (gateway: FakeGateway, stream: FakeStream) => {
    stream.end({ code: Code.Unavailable });
    const next = await gateway.nextStream();
    return (await next.next("registration")).inFlightTasks;
  };

  test("SDK-079: a result sent more than 60 s before the drop is not reported again", async () => {
    try {
      const { gateway, stream } = await answeredLongAgo();
      expect(await reportedAfter(gateway, stream)).toEqual([]);
    } finally {
      setSystemTime();
    }
  });

  test("SDK-079: a heartbeat forgets a result that old, so a long stream does not keep them all", async () => {
    try {
      const { gateway, stream } = await answeredLongAgo();
      await sleep(60);
      // Only a heartbeat saw the later time.
      setSystemTime();
      expect(await reportedAfter(gateway, stream)).toEqual([]);
    } finally {
      setSystemTime();
    }
  });

  test("SDK-079: results sent on a stream that ended OK are not reported again", async () => {
    const gateway = makeFakeGateway();
    const { stream } = await connected(gateway, {
      jobs: [sendReceipt(() => ({ ok: true }))],
    });
    stream.send(assignment());
    await stream.next("taskResult");
    stream.end();
    const next = await gateway.nextStream();
    expect((await next.next("registration")).inFlightTasks).toEqual([]);
  });
});

describe("SDK-080: reconnect", () => {
  test("SDK-080: the reconnect delay doubles to its cap, with symmetric jitter", () => {
    const config = {
      initialDelayMs: 250,
      maxDelayMs: 30_000,
      jitter: 0.25,
      maxAttempts: undefined,
    };
    expect(
      [0, 1, 2, 3, 10].map((n) => reconnectDelayMs(n, config, 0.5))
    ).toEqual([250, 500, 1000, 2000, 30_000]);
    expect(reconnectDelayMs(0, config, 0)).toBe(188);
    expect(reconnectDelayMs(0, config, 0.999_999)).toBe(312);
  });

  test("SDK-084: the wait after retry_after_ms is never shorter than asked, with up to 25% more", () => {
    expect(retryAfterDelayMs(10_000, 0.25, 0)).toBe(10_000);
    expect(retryAfterDelayMs(10_000, 0.25, 0.5)).toBe(11_250);
    expect(retryAfterDelayMs(10_000, 0.25, 0.999_999)).toBe(12_500);
    expect(retryAfterDelayMs(80, 0, 0.9)).toBe(80);
  });

  test("SDK-080: after drops the worker connects again and reports its running call, which goes on and answers on the new stream", async () => {
    const gateway = makeFakeGateway();
    const release = gate();
    let starts = 0;
    const { stream } = await connected(gateway, {
      jobs: [
        sendReceipt(async () => {
          starts += 1;
          await release.opened;
          return { ok: true };
        }),
      ],
    });
    stream.send(assignment({ claimGeneration: 5n }));
    await stream.next("ack");
    stream.end({
      code: Code.Unavailable,
      detail: { code: ErrorCode.UNAVAILABLE },
    });
    const second = await gateway.nextStream();
    second.end({ code: Code.Unavailable });
    const third = await gateway.nextStream();
    const registration = await third.next("registration");
    expect(
      registration.inFlightTasks.map((t) => [t.status, t.claimGeneration])
    ).toEqual([["running", 5n]]);
    third.connect();
    release.open();
    const result = await third.next("taskResult");
    expect(result.claimGeneration).toBe(5n);
    expect(starts).toBe(1);
  });

  test("SDK-080: a worker that cannot keep a stream stops after maxAttempts with reconnects_exhausted", async () => {
    const gateway = makeFakeGateway();
    const worker = start(gateway, {
      reconnect: {
        initialDelay: 1,
        maxDelay: 1,
        jitter: 0,
        maxAttempts: 2,
      },
    });
    const starting = worker.start();
    for (const _ of [1, 2, 3]) {
      // biome-ignore lint/performance/noAwaitInLoops: each reconnect opens the next stream
      (await gateway.nextStream()).end({ code: Code.Unavailable });
    }
    expect(((await rejection(starting)) as { code: string }).code).toBe(
      "reconnects_exhausted"
    );
  });
});

const cancelOf = (assignmentId: string, runId: string) =>
  server({
    payload: {
      case: "cancelTask",
      value: create(CancelTaskSchema, { assignmentId, runId }),
    },
  });

describe("SDK-081: cancel", () => {
  test("SDK-081: a cancel aborts the handler of its call only, and the canceled call sends no result", async () => {
    const gateway = makeFakeGateway();
    const aborted: string[] = [];
    const release = gate();
    const { stream } = await connected(gateway, {
      jobs: [
        sendReceipt(async (_input, ctx) => {
          ctx.signal.addEventListener("abort", () =>
            aborted.push(ctx.assignmentId)
          );
          await release.opened;
          return { ok: ctx.assignmentId };
        }),
      ],
    });
    stream.send(assignment({ assignmentId: "a-1" }));
    stream.send(assignment({ assignmentId: "a-2", attempt: 2 }));
    await stream.next("ack");
    await stream.next("ack");
    const cancel = goldenServer("cancel_task");
    if (cancel.payload.case === "cancelTask") {
      cancel.payload.value.assignmentId = "a-1";
    }
    stream.send(cancel);
    await sleep(30);
    expect(aborted).toEqual(["a-1"]);
    release.open();
    const result = await stream.next("taskResult");
    expect(result.assignmentId).toBe("a-2");
    await sleep(30);
    expect(stream.all("taskResult").map((r) => r.assignmentId)).toEqual([
      "a-2",
    ]);
  });

  test("SDK-081: a cancel without a call stops the calls of its run only", async () => {
    const gateway = makeFakeGateway();
    const release = gate();
    const { stream } = await connected(gateway, {
      jobs: [
        sendReceipt(async (_input, ctx) => {
          await release.opened;
          return { ok: ctx.assignmentId };
        }),
      ],
    });
    stream.send(assignment({ assignmentId: "a-1", runId: "run_1" }));
    stream.send(assignment({ assignmentId: "a-2", runId: "run_2" }));
    await stream.next("ack");
    await stream.next("ack");
    stream.send(cancelOf("", "run_1"));
    await sleep(20);
    release.open();
    await stream.next("taskResult");
    await sleep(30);
    expect(stream.all("taskResult").map((r) => r.assignmentId)).toEqual([
      "a-2",
    ]);
  });

  /** A worker with one slot whose first call runs on until `release` opens; its signal is not followed. */
  const stubborn = async (
    timeoutMs?: number,
    jobOf: (run: (runId: string) => unknown) => WorkerJob = (run) =>
      sendReceipt((_input, ctx) => run(ctx.runId)),
    options: Partial<WorkerOptions> = {}
  ) => {
    const gateway = makeFakeGateway();
    const release = gate();
    const started: string[] = [];
    let now = 0;
    let most = 0;
    const { stream, worker } = await connected(gateway, {
      slots: 1,
      ...options,
      jobs: [
        jobOf(async (runId) => {
          const assignmentId = runId.replace("run_", "a-");
          started.push(assignmentId);
          now += 1;
          most = Math.max(most, now);
          if (assignmentId === "a-1") {
            await release.opened;
          }
          now -= 1;
          return { ok: assignmentId };
        }),
      ],
    });
    stream.send(
      assignment({
        assignmentId: "a-1",
        runId: "run_1",
        ...(timeoutMs === undefined ? {} : { timeoutMs: BigInt(timeoutMs) }),
      })
    );
    await stream.next("ack");
    await sleep(10);
    expect(started).toEqual(["a-1"]);
    return { gateway, most: () => most, release, started, stream, worker };
  };

  test("SDK-081: a canceled call keeps its slot until its handler returns, so no more than slots handlers run", async () => {
    const { most, release, started, stream } = await stubborn();
    stream.send(cancelOf("a-1", "run_1"));
    stream.send(assignment({ assignmentId: "a-2", runId: "run_2" }));
    await stream.next("ack");
    await sleep(60);
    expect(started).toEqual(["a-1"]);
    expect(stream.all("heartbeat").at(-1)?.slotsAvailable).toBe(0);
    release.open();
    expect((await stream.next("taskResult")).assignmentId).toBe("a-2");
    expect(most()).toBe(1);
    await sleep(60);
    expect(stream.all("heartbeat").at(-1)?.slotsAvailable).toBe(1);
    expect(stream.all("taskResult").map((r) => r.assignmentId)).toEqual([
      "a-2",
    ]);
  });

  test("SDK-081: a call that ran out of time answers at once and keeps its slot until its handler returns", async () => {
    const { most, release, started, stream } = await stubborn(40);
    const late = await stream.next("taskResult");
    expect([late.assignmentId, late.status]).toEqual(["a-1", "failed"]);
    stream.send(assignment({ assignmentId: "a-2", runId: "run_2" }));
    await sleep(60);
    expect(started).toEqual(["a-1"]);
    expect(stream.all("heartbeat").at(-1)?.slotsAvailable).toBe(0);
    release.open();
    expect((await stream.next("taskResult")).assignmentId).toBe("a-2");
    expect(most()).toBe(1);
  });

  test("SDK-081: a call of a defineJob job keeps its slot until its handler returns, canceled or out of time", async () => {
    const defined = (run: (runId: string) => unknown): WorkerJob =>
      defineJob(
        { slug: "send-receipt", input: Schema.Unknown },
        async (_input, ctx) => {
          await run(ctx.runId);
        }
      );
    for (const timeoutMs of [undefined, 40]) {
      // biome-ignore lint/performance/noAwaitInLoops: one worker after the other
      const { most, release, started, stream } = await stubborn(
        timeoutMs,
        defined
      );
      if (timeoutMs === undefined) {
        stream.send(cancelOf("a-1", "run_1"));
      } else {
        expect((await stream.next("taskResult")).status).toBe("failed");
      }
      stream.send(assignment({ assignmentId: "a-2", runId: "run_2" }));
      await sleep(60);
      expect(started).toEqual(["a-1"]);
      expect(stream.all("heartbeat").at(-1)?.slotsAvailable).toBe(0);
      release.open();
      expect((await stream.next("taskResult")).assignmentId).toBe("a-2");
      expect(most()).toBe(1);
      await sleep(60);
      expect(stream.all("heartbeat").at(-1)?.slotsAvailable).toBe(1);
    }
  });

  /** What the stream says of the free slots and the answers, in its order. */
  const slotNews = (stream: FakeStream) =>
    stream.received.flatMap(({ payload }): (number | string)[] => {
      if (payload.case === "heartbeat") {
        return [payload.value.slotsAvailable];
      }
      return payload.case === "taskResult" ? ["result"] : [];
    });
  const quiet = { heartbeatInterval: "1m" } as const;

  test("SDK-081: a held slot is told at once, after the result of the call, and again when its code returns", async () => {
    const { release, stream } = await stubborn(40, undefined, quiet);
    await stream.next("taskResult");
    await sleep(20);
    expect(slotNews(stream)).toEqual(["result", 0]);
    release.open();
    await sleep(20);
    expect(slotNews(stream)).toEqual(["result", 0, 1]);
  });

  test("SDK-081: a slot that a canceled call holds is told at once, and a call that ends in time tells nothing", async () => {
    const { release, stream } = await stubborn(undefined, undefined, quiet);
    stream.send(cancelOf("a-1", "run_1"));
    await sleep(20);
    expect(slotNews(stream)).toEqual([0]);
    release.open();
    await sleep(20);
    expect(slotNews(stream)).toEqual([0, 1]);
    stream.send(assignment({ assignmentId: "a-2", runId: "run_2" }));
    await stream.next("taskResult");
    await sleep(20);
    expect(slotNews(stream)).toEqual([0, 1, "result"]);
  });

  test("SDK-081: a new connection hears at once of a slot that is held", async () => {
    const { gateway, release, stream } = await stubborn(
      undefined,
      undefined,
      quiet
    );
    stream.send(cancelOf("a-1", "run_1"));
    await sleep(20);
    stream.end({
      code: Code.Unavailable,
      detail: { code: ErrorCode.UNAVAILABLE },
    });
    const second = await gateway.nextStream();
    await second.next("registration");
    second.connect();
    await sleep(20);
    expect(slotNews(second)).toEqual([0]);
    release.open();
    await sleep(20);
    expect(slotNews(second)).toEqual([0, 1]);
  });

  test("SDK-081: a call canceled while it waits for a slot never starts and takes no slot", async () => {
    const { release, started, stream } = await stubborn();
    stream.send(assignment({ assignmentId: "a-2", runId: "run_2" }));
    stream.send(assignment({ assignmentId: "a-3", runId: "run_3" }));
    stream.send(cancelOf("a-2", "run_2"));
    await sleep(20);
    release.open();
    const results = [
      (await stream.next("taskResult")).assignmentId,
      (await stream.next("taskResult")).assignmentId,
    ];
    expect(results).toEqual(["a-1", "a-3"]);
    expect(started).toEqual(["a-1", "a-3"]);
  });

  test("SDK-081: after a reconnect a canceled call that runs on is not reported, and the registration names every slot", async () => {
    const { gateway, release, stream } = await stubborn();
    stream.send(cancelOf("a-1", "run_1"));
    await sleep(20);
    stream.end({
      code: Code.Unavailable,
      detail: { code: ErrorCode.UNAVAILABLE },
    });
    const second = await gateway.nextStream();
    const registration = await second.next("registration");
    expect(registration.inFlightTasks).toEqual([]);
    expect(registration.slotsAvailable).toBe(1);
    second.connect();
    release.open();
    await sleep(30);
    expect(second.all("taskResult")).toEqual([]);
  });

  test("SDK-081: a canceled call that never returns does not hold up a drain", async () => {
    const { stream, worker } = await stubborn();
    stream.send(cancelOf("a-1", "run_1"));
    await sleep(20);
    const draining = worker.drain();
    await stream.next("drain");
    stream.send(goldenServer("drain_confirmed"));
    await stream.workerClosed();
    stream.end();
    await draining;
    await worker.closed;
  });

  test("SDK-081: a canceled workflow call keeps its slot until the function of its step returns", async () => {
    const gateway = makeFakeGateway();
    const release = gate();
    const events: string[] = [];
    const flow = defineWorkflow({ slug: "flow" }, (_input: unknown, step) =>
      step.run("long", async () => {
        events.push("step started");
        await release.opened;
        events.push("step returned");
        return 1;
      })
    );
    const { stream } = await connected(gateway, {
      slots: 1,
      codeVersion: "v1",
      workflows: [flow],
      jobs: [
        sendReceipt(() => {
          events.push("job started");
          return { ok: true };
        }),
      ],
    });
    const golden = goldenServer("task_assignment_workflow_call").payload
      .value as TaskAssignment;
    stream.send(
      assignment({
        assignmentId: "a-1",
        runId: "run_1",
        jobSlug: golden.jobSlug,
        payloadJson: json(null),
        workflowCall: create(WorkflowCallSchema, {
          workflow: "flow",
          codeVersion: "v1",
          budgetMs: 30_000n,
          limits: golden.workflowCall?.limits,
        }),
      })
    );
    await stream.next("ack");
    await sleep(30);
    expect(events).toEqual(["step started"]);
    stream.send(cancelOf("a-1", "run_1"));
    stream.send(assignment({ assignmentId: "a-2", runId: "run_2" }));
    await sleep(30);
    expect(events).toEqual(["step started"]);
    release.open();
    expect((await stream.next("taskResult")).assignmentId).toBe("a-2");
    expect(events).toEqual(["step started", "step returned", "job started"]);
  });
});

const VALUES_PATH = /^\/v2\/sdk\/runs\/(?<run>[^/]+)\/values(?:\/(?<id>.+))?$/u;

describe("SDK-082: message size limits", () => {
  const values = new Map<string, Uint8Array>();
  let api: ReturnType<typeof serve> | undefined;
  const apiUrl = () => {
    api ??= serve({
      port: 0,
      fetch: async (request) => {
        const url = new URL(request.url);
        const match = VALUES_PATH.exec(url.pathname);
        if (
          !match ||
          request.headers.get("authorization") !== "Bearer example-run-token"
        ) {
          return new Response("no", { status: 401 });
        }
        if (request.method === "POST") {
          const bytes = new Uint8Array(await request.arrayBuffer());
          const sha = new CryptoHasher("sha256").update(bytes).digest("hex");
          if (sha !== request.headers.get("strait-value-sha256")) {
            return new Response("bad hash", { status: 422 });
          }
          const key = `strait-value://${match.groups?.run}-${values.size}`;
          values.set(key.slice(key.lastIndexOf("/") + 1), bytes);
          return Response.json(
            { key, size: bytes.length, sha256: sha },
            { status: 201 }
          );
        }
        const bytes = values.get(match.groups?.id ?? "");
        return bytes
          ? new Response(new Uint8Array(bytes))
          : new Response("gone", { status: 404 });
      },
    });
    return `http://127.0.0.1:${api.port}`;
  };

  test("SDK-082: an output over 1 MiB is uploaded and sent by reference", async () => {
    const gateway = makeFakeGateway();
    const big = "x".repeat(1.5 * 1024 * 1024);
    const { stream } = await connected(gateway, {
      apiUrl: apiUrl(),
      jobs: [sendReceipt(() => ({ big }))],
    });
    stream.send(assignment());
    const result = await stream.next("taskResult", 5000);
    expect(result.status).toBe("success");
    expect(result.outputJson.length).toBe(0);
    const ref = result.outputRef;
    expect(ref?.sizeBytes).toBe(BigInt(big.length + 10));
    expect(ref?.sha256.length).toBe(32);
    expect(
      text(values.get(ref?.uri.split("/").at(-1) ?? "") ?? new Uint8Array())
    ).toEqual({ big });
  });

  test("SDK-082: a payload by reference is read, checked against its hash, and given to the handler", async () => {
    const gateway = makeFakeGateway();
    const payload = json({ order_id: "ord_big" });
    values.set("payload-1", payload);
    const sha = new Uint8Array(
      new CryptoHasher("sha256").update(payload).digest()
    );
    let input: unknown;
    const { stream } = await connected(gateway, {
      apiUrl: apiUrl(),
      jobs: [
        sendReceipt((i) => {
          input = i;
          return null;
        }),
      ],
    });
    stream.send(
      assignment({
        payloadJson: new Uint8Array(),
        payloadRef: {
          $typeName: "strait.worker.v1.ValueRef",
          uri: "strait-value://payload-1",
          sizeBytes: BigInt(payload.length),
          sha256: sha,
        },
      })
    );
    expect((await stream.next("taskResult")).status).toBe("success");
    expect(input).toEqual({ order_id: "ord_big" });
  });

  test("SDK-082: a payload whose bytes do not match its reference fails the call with strait.value_unavailable", async () => {
    const gateway = makeFakeGateway();
    values.set("payload-2", json({ order_id: "tampered" }));
    let ran = false;
    const { stream } = await connected(gateway, {
      apiUrl: apiUrl(),
      jobs: [
        sendReceipt(() => {
          ran = true;
        }),
      ],
    });
    stream.send(
      assignment({
        payloadJson: new Uint8Array(),
        payloadRef: {
          $typeName: "strait.worker.v1.ValueRef",
          uri: "strait-value://payload-2",
          sizeBytes: 3n,
          sha256: new Uint8Array(32),
        },
      })
    );
    const result = await stream.next("taskResult");
    expect(result.status).toBe("failed");
    expect(result.declaredError?.type).toBe("strait.value_unavailable");
    expect(ran).toBe(false);
  });

  test("SDK-082: an output over 10 MiB fails the call, not retried, with strait.value_too_large", async () => {
    const gateway = makeFakeGateway();
    const { stream } = await connected(gateway, {
      apiUrl: apiUrl(),
      jobs: [sendReceipt(() => "y".repeat(11 * 1024 * 1024))],
    });
    stream.send(assignment());
    const result = await stream.next("taskResult", 5000);
    expect(result.status).toBe("failed");
    expect(result.declaredError?.type).toBe("strait.value_too_large");
    expect(result.declaredError?.retry).toBe(false);
    expect(result.failureReason).toBe(FailureReason.NON_RETRYABLE);
  });

  test("SDK-082: error text over 8 KiB is cut at a character boundary with the gateway's marker", async () => {
    const gateway = makeFakeGateway();
    const { stream } = await connected(gateway, {
      jobs: [
        sendReceipt(() => {
          throw new Error("é".repeat(9000));
        }),
      ],
    });
    stream.send(assignment());
    const result = await stream.next("taskResult");
    const bytes = new TextEncoder().encode(result.errorMessage);
    expect(bytes.length).toBeLessThanOrEqual(8192);
    expect(result.errorMessage.endsWith("...[truncated]")).toBe(true);
    expect(result.errorMessage).not.toContain("\uFFFD");
    expect(result.failureReason).toBe(FailureReason.JOB_ERROR);
  });

  test("SDK-082: an output the gateway refuses as too large is not sent again, and the stream stays open", async () => {
    const gateway = makeFakeGateway();
    const notices: string[] = [];
    const { stream } = await connected(gateway, {
      jobs: [sendReceipt(() => ({ ok: true }))],
      onNotice: (notice) => notices.push(notice.code ?? notice.kind),
    });
    stream.send(assignment());
    await stream.next("taskResult");
    stream.send(goldenServer("error"));
    await sleep(20);
    expect(notices).toEqual(["output_too_large"]);
    stream.send(assignment({ assignmentId: "a-next" }));
    expect((await stream.next("taskResult")).assignmentId).toBe("a-next");
    stream.end({ code: Code.Unavailable });
    const next = await gateway.nextStream();
    const reported = (await next.next("registration")).inFlightTasks.map(
      (t) => t.assignmentId
    );
    expect(reported).toEqual(["a-next"]);
    api?.stop(true);
  });
});

describe("SDK-083: drain both ways", () => {
  test("SDK-083: on a server drain the worker finishes its call, sends the result on the same stream, closes and connects again", async () => {
    const gateway = makeFakeGateway();
    const release = gate();
    const { stream } = await connected(gateway, {
      jobs: [
        sendReceipt(async () => {
          await release.opened;
          return { receipt_id: "rcpt_1" };
        }),
      ],
    });
    stream.send(assignment());
    await stream.next("ack");
    stream.send(goldenServer("drain"));
    await sleep(20);
    release.open();
    const result = await stream.next("taskResult");
    expect(text(result.outputJson)).toEqual({ receipt_id: "rcpt_1" });
    await stream.workerClosed();
    stream.end();
    const next = await gateway.nextStream();
    expect((await next.next("registration")).inFlightTasks).toEqual([]);
  });

  test("SDK-083: a worker drain sends drain, gets no new calls, finishes its call, closes and stops", async () => {
    const gateway = makeFakeGateway();
    const release = gate();
    const { worker, stream } = await connected(gateway, {
      jobs: [
        sendReceipt(async () => {
          await release.opened;
          return { ok: true };
        }),
      ],
    });
    stream.send(assignment());
    await stream.next("ack");
    const draining = worker.drain();
    const drain = await stream.next("drain");
    expect(drain.reason).not.toBe("");
    stream.send(goldenServer("drain_confirmed"));
    release.open();
    expect((await stream.next("taskResult")).status).toBe("success");
    await stream.workerClosed();
    stream.end();
    await draining;
    await worker.closed;
    await sleep(30);
    expect(gateway.streams.length).toBe(1);
  });

  test("SDK-083: a worker drain against a gateway that never confirms still closes after its calls end", async () => {
    const gateway = makeFakeGateway();
    const { worker, stream } = await connected(gateway);
    const draining = worker.drain();
    await stream.next("drain");
    await stream.workerClosed(7000);
    stream.end();
    await draining;
  }, 10_000);
});

describe("SDK-084: connection limit", () => {
  test("SDK-084: a connection over the limit stops the worker with quota_exceeded", async () => {
    const gateway = makeFakeGateway();
    const worker = start(gateway);
    const starting = worker.start();
    (await gateway.nextStream()).end({
      code: Code.ResourceExhausted,
      detail: {
        code: ErrorCode.QUOTA_EXCEEDED,
        message: "the project has 50 workers connected",
      },
    });
    const error = (await rejection(starting)) as {
      code: string;
      message: string;
    };
    expect(error.code).toBe("quota_exceeded");
    expect(error.message).toContain("50 workers");
  });

  test("SDK-084: with retry_after_ms the worker waits that long and connects again", async () => {
    const gateway = makeFakeGateway();
    const worker = start(gateway);
    const starting = worker.start();
    const first = await gateway.nextStream();
    const ended = Date.now();
    first.end({
      code: Code.ResourceExhausted,
      detail: { code: ErrorCode.QUOTA_EXCEEDED, retryAfterMs: 80n },
    });
    const second = await gateway.nextStream();
    expect(Date.now() - ended).toBeGreaterThanOrEqual(70);
    await second.next("registration");
    second.connect();
    await starting;
  });
});

describe("workflow calls before the workflow module", () => {
  test("a workflow call gets a typed refusal: failed, not retried, with the reason", async () => {
    const gateway = makeFakeGateway();
    const notices: string[] = [];
    // The version the golden call asks for, so the call reaches the refusal and not version_gone.
    const { stream } = await connected(gateway, {
      codeVersion: "2026-12-14.1",
      onNotice: (n) => notices.push(n.kind),
    });
    stream.send(goldenServer("task_assignment_workflow_call"));
    const result = await stream.next("taskResult");
    expect(result.status).toBe("failed");
    expect(result.workflowOutcome?.outcome).toBe("failed");
    expect(result.workflowOutcome?.error?.retry).toBe(false);
    expect(result.workflowOutcome?.error?.message).toContain('"checkout"');
    expect(notices).toEqual(["workflow_refused"]);
  });
});

describe("what a drop or a slow gateway must not break", () => {
  test("a call the gateway sends again after its answer is acked and does not run again", async () => {
    const gateway = makeFakeGateway();
    let runs = 0;
    const { stream } = await connected(gateway, {
      jobs: [
        sendReceipt(() => {
          runs += 1;
          return { ok: true };
        }),
      ],
    });
    stream.send(assignment());
    await stream.next("taskResult");
    stream.send(assignment());
    await stream.next("ack");
    await sleep(30);
    expect(stream.all("ack")).toHaveLength(2);
    expect(runs).toBe(1);
  });

  test("a save that got no answer before the stream dropped is sent on the next stream, and the step runs once", async () => {
    const gateway = makeFakeGateway();
    let runs = 0;
    const flow = defineWorkflow({ slug: "flow" }, (_input: unknown, step) =>
      step.run("charge", () => {
        runs += 1;
        return 1;
      })
    );
    const { stream } = await connected(gateway, {
      codeVersion: "v1",
      workflows: [flow],
    });
    const golden = goldenServer("task_assignment_workflow_call").payload
      .value as TaskAssignment;
    stream.send(
      assignment({
        jobSlug: golden.jobSlug,
        payloadJson: json(null),
        workflowCall: create(WorkflowCallSchema, {
          workflow: "flow",
          codeVersion: "v1",
          budgetMs: 30_000n,
          limits: golden.workflowCall?.limits,
        }),
      })
    );
    const first = await stream.next("stepSave");
    stream.end({ code: Code.Unavailable });
    const next = await gateway.nextStream();
    await next.next("registration");
    next.connect();
    const second = await next.next("stepSave");
    expect(second).toEqual(first);
    expect(runs).toBe(1);
  });

  test("a drain waits for the call that runs before the worker closes its side", async () => {
    const gateway = makeFakeGateway();
    const release = gate();
    const { worker, stream } = await connected(gateway, {
      jobs: [
        sendReceipt(async () => {
          await release.opened;
          return { ok: true };
        }),
      ],
    });
    stream.send(assignment());
    await stream.next("ack");
    const draining = worker.drain();
    await stream.next("drain");
    stream.send(goldenServer("drain_confirmed"));
    let closed = false;
    const closing = stream.workerClosed().then(() => {
      closed = true;
    });
    await sleep(80);
    expect(closed).toBe(false);
    release.open();
    expect((await stream.next("taskResult")).status).toBe("success");
    await closing;
    stream.end();
    await draining;
  });

  test("a gateway that is down says when to come back, and the worker waits that long", async () => {
    const gateway = makeFakeGateway();
    const { stream } = await connected(gateway);
    const ended = Date.now();
    stream.end({
      code: Code.Unavailable,
      detail: { code: ErrorCode.UNAVAILABLE, retryAfterMs: 120n },
    });
    await gateway.nextStream();
    expect(Date.now() - ended).toBeGreaterThanOrEqual(110);
  });

  test("the time of a call is the nearest of its deadline and its timeout, in milliseconds or in seconds", () => {
    const budget = (
      overrides: Partial<Omit<TaskAssignment, "$typeName" | "deadline">> & {
        readonly deadlineMs?: number;
      }
    ) =>
      callBudgetMs(
        create(TaskAssignmentSchema, {
          ...overrides,
          ...(overrides.deadlineMs === undefined
            ? {}
            : { deadline: timestampFromMs(overrides.deadlineMs) }),
        }),
        1_000_000
      );
    expect(budget({})).toBeUndefined();
    expect(budget({ timeoutSecs: 30 })).toBe(30_000);
    expect(budget({ timeoutMs: 1500n, timeoutSecs: 30 })).toBe(1500);
    expect(budget({ timeoutSecs: 30, deadlineMs: 1_010_000 })).toBe(10_000);
    expect(budget({ timeoutSecs: 30, deadlineMs: 1_090_000 })).toBe(30_000);
    // A deadline that has passed leaves no time, not a negative one.
    expect(budget({ deadlineMs: 999_000 })).toBe(0);
  });
});
