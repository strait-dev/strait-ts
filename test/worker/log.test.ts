/** What a worker says: its connection, its failed attempts and its warnings; and how it starts and ends without one. */
import { afterEach, describe, expect, test } from "bun:test";
import { create } from "@bufbuild/protobuf";
import { Code } from "@connectrpc/connect";
import { sleep } from "bun";
import { Schema } from "effect";
import { straitError } from "../../src/client/errors";
import { DeclaredErrorTypeId } from "../../src/serve/protocol";
import { defineTool } from "../../src/tools/define";
import type { LogEntry, WorkerHandle, WorkerOptions } from "../../src/worker";
import { createWorker, WorkerError } from "../../src/worker";
import type { TaskAssignment } from "../../src/worker/_generated/worker/v1/worker_pb";
import {
  CancelTaskSchema,
  ErrorCode,
  TaskAssignmentSchema,
} from "../../src/worker/_generated/worker/v1/worker_pb";
import { ConnectionLog } from "../../src/worker/connection-log";
import { defineWorkflow } from "../../src/workflow";
import type * as Wire from "../../src/workflow/protocol/wire";
import { rejection } from "../client/flavors";
import { sendOnStream } from "../workflow/stream-gateway";
import type { FakeGateway } from "./fake-gateway";
import { goldenServer, makeFakeGateway, server } from "./fake-gateway";

const CUT_MESSAGE =
  /^The job "print" failed: card \[input\], \[secret\].{0,2}$/u;
const KEY = "sk_test_worker_0123456789";
const TOKEN = "run-token-0123456789";
const RUN = "run_01h455vb4pex5vsknk084sn02q";

const workers: WorkerHandle[] = [];
afterEach(async () => {
  await Promise.all(workers.splice(0).map((worker) => worker.stop()));
});

const make = (gateway: FakeGateway, options: Partial<WorkerOptions> = {}) => {
  const entries: LogEntry[] = [];
  const worker = createWorker({
    apiKey: KEY,
    transport: gateway.transport,
    apiUrl: "http://127.0.0.1:1",
    reconnect: { initialDelay: 1, maxDelay: 1, jitter: 0 },
    logger: (entry) => entries.push(entry),
    ...options,
  });
  workers.push(worker);
  return { worker, entries };
};

const connected = async (options: Partial<WorkerOptions> = {}) => {
  const gateway = makeFakeGateway();
  const made = make(gateway, options);
  const starting = made.worker.start();
  const stream = await gateway.nextStream();
  await stream.next("registration");
  stream.connect();
  await starting;
  return { ...made, gateway, stream };
};

const assignment = (jobSlug: string, payload: unknown) => {
  const golden = goldenServer("task_assignment_job").payload
    .value as TaskAssignment;
  return server({
    payload: {
      case: "taskAssignment",
      value: create(TaskAssignmentSchema, {
        ...golden,
        jobSlug,
        attempt: 3,
        runTokenJwt: TOKEN,
        payloadJson: new TextEncoder().encode(JSON.stringify(payload)),
        hmacSignature: "",
        hmacTimestamp: "",
      }),
    },
  });
};

/** Runs one call and gives its result and the entries of its failure. */
const called = async (
  options: Partial<WorkerOptions>,
  slug: string,
  payload: unknown = {}
) => {
  const { stream, entries } = await connected(options);
  stream.send(assignment(slug, payload));
  const result = await stream.next("taskResult");
  return {
    result,
    failures: entries.filter((entry) => entry.event === "attempt_failed"),
  };
};

const throwing = (value: unknown) => [
  {
    slug: "print",
    run: () => {
      throw value;
    },
  },
];

describe("the connection", () => {
  test("one line when it is connected, and one warning that calls are not checked", async () => {
    const { entries, gateway, stream } = await connected({
      queues: ["mail", "print"],
      jobs: throwing(1),
      slots: 4,
    });
    expect(entries).toEqual([
      {
        level: "info",
        event: "connected",
        message:
          "The worker is connected to the gateway: queues mail, print; 1 job; 0 workflows; 4 slots",
      },
      {
        level: "warn",
        event: "unsigned_calls",
        message: expect.stringContaining("STRAIT_SIGNING_SECRET"),
      },
    ]);
    stream.end();
    const next = await gateway.nextStream();
    next.connect();
    await next.next("credits");
    expect(entries.slice(2).map(({ event }) => event)).toEqual([
      "disconnected",
      "reconnected",
    ]);
  });

  test("no warning with a signing secret, and none for a drain of the gateway", async () => {
    const { entries, gateway, stream } = await connected({
      signingSecret: "whsec_0123456789",
    });
    stream.send(goldenServer("drain"));
    await stream.workerClosed();
    stream.end();
    const next = await gateway.nextStream();
    next.connect();
    await next.next("credits");
    expect(entries.map(({ event }) => event)).toEqual(["connected"]);
  });

  test("a gateway that does not answer: the reason once, and the last one in reconnects_exhausted", async () => {
    const { worker, entries } = make(makeFakeGateway(), {
      transport: undefined,
      address: "localhost:1",
      reconnect: {
        initialDelay: 1,
        maxDelay: 1,
        jitter: 0,
        maxAttempts: 4,
      },
    });
    const error = (await rejection(worker.start())) as WorkerError;
    expect(error.code).toBe("reconnects_exhausted");
    expect(error.message).toContain("http://localhost:1");
    expect(error.message).toContain("the connection was refused");
    expect(entries.map(({ event }) => event)).toEqual([
      "connect_failed",
      "stopped",
    ]);
    expect(entries[0]).toMatchObject({
      level: "warn",
      address: "http://localhost:1",
      message: expect.stringContaining("Next try in 1 ms"),
    });
  });

  test("a bad key stops it, with the reason and without the key", async () => {
    const gateway = makeFakeGateway();
    const { worker, entries } = make(gateway);
    const starting = rejection(worker.start());
    (await gateway.nextStream()).end({
      code: Code.Unauthenticated,
      detail: { code: ErrorCode.AUTH_FAILED, message: `no key ${KEY}` },
    });
    const error = (await starting) as WorkerError;
    expect(error.message).not.toContain(KEY);
    expect(entries).toEqual([
      {
        level: "error",
        event: "stopped",
        code: "auth_failed",
        message: `The worker stopped. ${error.message}`,
      },
    ]);
  });

  test("the same reason is said again after growing intervals, another one at once", () => {
    const said: number[] = [];
    let now = 0;
    const log = new ConnectionLog(() => said.push(now), {
      address: "x",
      queues: [],
      jobs: 0,
      slots: 1,
      tools: 0,
      workflows: 0,
    });
    const run = (until: number, reason: string) => {
      for (; now < until; now += 1000) {
        log.lost({ reason, nowMs: now, nextTryMs: 1000 });
      }
    };
    run(200_000, "refused");
    expect(said).toEqual([0, 10_000, 30_000, 70_000, 150_000]);
    said.length = 0;
    run(205_000, "not found");
    expect(said).toEqual([200_000]);
  });
});

describe("a failed attempt is one entry", () => {
  test("of a job that throws", async () => {
    const { result, failures } = await called(
      { jobs: throwing(Object.assign(new Error("no paper"), { code: "E_P" })) },
      "print"
    );
    expect(result.errorMessage).toBe("no paper");
    expect(failures).toEqual([
      {
        level: "error",
        event: "attempt_failed",
        message: 'The job "print" failed: no paper',
        runId: RUN,
        slug: "print",
        attempt: 3,
        code: "E_P",
        stack: expect.stringContaining("log.test.ts"),
      },
    ]);
  });

  test("of an Error whose message holds a secret: Strait gets it without", async () => {
    const { result } = await called(
      { jobs: throwing(new Error(`bad key ${KEY} for ${TOKEN}`)) },
      "print"
    );
    expect(result.errorMessage).toBe("bad key [secret] for [secret]");
  });

  test("of a thrown object: readable in the log and in Strait, without the secrets", async () => {
    const { result, failures } = await called(
      { jobs: throwing({ why: "no paper", key: KEY, token: TOKEN }) },
      "print"
    );
    for (const text of [result.errorMessage, failures[0]?.message ?? ""]) {
      expect(text).toContain("no paper");
      expect(text).not.toContain(KEY);
      expect(text).not.toContain(TOKEN);
    }
    expect(failures[0]?.code).toBe("strait.job_failed");
  });

  test("without the input, a secret or a part of one", async () => {
    const card = "4242 4242 4242 4242";
    const { failures } = await called(
      { jobs: throwing(new Error(`card ${card}, ${btoa(TOKEN)}`)) },
      "print",
      { card, part: TOKEN.slice(0, 12) }
    );
    // The last character of the base64 holds bits of the last byte only.
    expect(failures[0]?.message).toMatch(CUT_MESSAGE);
    expect(failures[0]?.stack).not.toContain("4242");
  });

  test("of a declared error whose data has a Date: its type and retry choice stay", async () => {
    const error = Object.assign(new Error("declined"), {
      [DeclaredErrorTypeId]: {
        type: "card_declined",
        retry: false,
        data: { at: new Date(0), note: undefined },
      },
    });
    const { result, failures } = await called(
      { jobs: throwing(error) },
      "print"
    );
    expect(result.declaredError).toMatchObject({
      type: "card_declined",
      retry: false,
    });
    expect(new TextDecoder().decode(result.declaredError?.dataJson)).toBe(
      '{"at":"1970-01-01T00:00:00.000Z"}'
    );
    expect(failures[0]?.code).toBe("card_declined");
  });

  test("of an output that is not JSON, with its place", async () => {
    const { result, failures } = await called(
      { jobs: [{ slug: "print", run: () => ({ items: [{ total: 1n }] }) }] },
      "print"
    );
    expect(result.errorMessage).toContain("output.items[0].total");
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({ code: "strait.not_json" });
  });

  test("of a tool and of an input that do not match: the field and never the value", async () => {
    const tool = defineTool(
      {
        name: "look-up",
        input: Schema.Struct({ count: Schema.Number }),
        output: Schema.Struct({ count: Schema.Number }),
      },
      () => ({ count: "wrong" }) as unknown as { count: number }
    );
    const input = await called({ tools: [tool] }, "look-up", { count: "bad" });
    expect(input.failures).toHaveLength(1);
    expect(input.failures[0]?.message).toContain("/count");
    expect(input.failures[0]?.message).not.toContain("bad");
    const output = await called({ tools: [tool] }, "look-up", { count: 1 });
    expect(output.failures[0]).toMatchObject({
      code: "strait.tool_output_invalid",
      message: expect.not.stringContaining("wrong"),
    });
  });

  test("of a job this worker does not have", async () => {
    const { failures } = await called({}, "print");
    expect(failures.map(({ code }) => code)).toEqual(["strait.unknown_job"]);
  });

  test("whose run went to another attempt is a warning", async () => {
    const { failures } = await called(
      { jobs: throwing(straitError("claim_lost", "Another attempt has it")) },
      "print"
    );
    expect(failures.map(({ level }) => level)).toEqual(["warn"]);
  });

  test("a canceled call is none", async () => {
    let aborted = false;
    const { stream, entries } = await connected({
      jobs: [
        {
          slug: "print",
          run: (_input, ctx) =>
            new Promise((_resolve, reject) => {
              ctx.signal.addEventListener("abort", () => {
                aborted = true;
                reject(new Error("aborted"));
              });
            }),
        },
      ],
    });
    stream.send(assignment("print", {}));
    await stream.next("ack");
    await sleep(20);
    stream.send(
      server({
        payload: {
          case: "cancelTask",
          value: create(CancelTaskSchema, { runId: RUN }),
        },
      })
    );
    await sleep(30);
    expect(aborted).toBe(true);
    expect(entries.some(({ event }) => event === "attempt_failed")).toBe(false);
  });
});

describe("a workflow call", () => {
  const CALL: Wire.Call = {
    protocol: "1.0",
    run_id: RUN,
    workflow: "flow",
    code_version: "v1",
    claim: 1,
    attempt: 1,
    idempotency_key: "ik_flow",
    budget_ms: 20_000,
    timeout_ms: 60_000,
    input: { name: "Ada Lovelace" },
    journal: [],
    steps: 0,
    limits: { inline_bytes: 32_768, steps: 1000, branches: 200 },
  };
  const run = async (body: Parameters<typeof defineWorkflow>[1]) => {
    const entries: LogEntry[] = [];
    const notices: string[] = [];
    const { outcome } = await sendOnStream({
      call: CALL,
      workflow: defineWorkflow({ slug: "flow" }, body as never),
      token: TOKEN,
      apiUrl: "http://127.0.0.1:1",
      save: (text) => {
        const { steps = [] } = JSON.parse(text) as {
          readonly steps?: readonly Record<string, unknown>[];
        };
        const saved = steps.map(({ state, error }) => ({
          fresh: true,
          state,
          ...(error === undefined ? {} : { error }),
        }));
        return Promise.resolve({
          status: 200,
          body: JSON.stringify({ saved }),
        });
      },
      createWorker: (given) =>
        createWorker({
          ...given,
          apiKey: KEY,
          logger: (entry) => entries.push(entry),
          onNotice: (notice) => {
            notices.push(notice.message);
            throw new Error("a notice that throws breaks nothing");
          },
        }),
    });
    return {
      outcome,
      notices,
      failures: entries.filter(({ event }) => event === "attempt_failed"),
    };
  };

  test("that throws is one entry with the stack of the customer", async () => {
    const { outcome, failures, notices } = await run(() => {
      throw new Error(`no paper for Ada Lovelace, ${KEY}`);
    });
    expect(outcome.outcome).toBe("failed");
    expect(failures).toEqual([
      {
        level: "error",
        event: "attempt_failed",
        message: 'The workflow "flow" failed: no paper for [input], [secret]',
        runId: RUN,
        slug: "flow",
        attempt: 1,
        code: "strait.job_failed",
        stack: expect.stringContaining("log.test.ts"),
      },
    ]);
    expect(notices).toEqual(["no paper for [input], [secret]"]);
  });

  test("a step that fails and ends the call is one entry, with the name of the step", async () => {
    const { outcome, failures } = await run((_input, step) =>
      step.run("print", () => {
        // biome-ignore lint/style/useThrowOnlyError: customers do, and the SDK must cope
        throw { why: "no paper", key: KEY };
      })
    );
    expect(outcome.error?.message).toContain("no paper");
    expect(outcome.error?.message).not.toContain(KEY);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({
      slug: "flow",
      step: "print",
      stepAttempt: 1,
      message: expect.stringContaining('The step "print" of the workflow'),
    });
  });

  test("a step that fails and is caught is one entry, and the call none", async () => {
    const { outcome, failures } = await run(async (_input, step) => {
      await step
        .run("print", () => {
          throw new Error("no paper");
        })
        .catch(() => undefined);
      return 1;
    });
    expect(outcome.outcome).toBe("completed");
    expect(failures.map(({ step }) => step)).toEqual(["print"]);
  });
});

describe("start and drain without a connection", () => {
  const code = async (promise: Promise<unknown>) =>
    ((await rejection(promise)) as WorkerError).code;

  test("start() rejects with worker_stopped, also when stop() comes at once", async () => {
    const { worker } = make(makeFakeGateway());
    const starting = code(worker.start());
    await worker.stop();
    expect(await starting).toBe("worker_stopped");
    await worker.closed;
  });

  test("a drain waits for the call that runs, and sends its result on the next stream", async () => {
    let end: (value: unknown) => void = () => undefined;
    const { worker, gateway, stream } = await connected({
      jobs: [
        {
          slug: "print",
          run: () =>
            new Promise((resolve) => {
              end = resolve;
            }),
        },
      ],
      reconnect: { initialDelay: 50, maxDelay: 50, jitter: 0 },
    });
    stream.send(assignment("print", {}));
    await stream.next("ack");
    await sleep(20);
    stream.end({ code: Code.Unavailable });
    await sleep(10);
    let drained = false;
    const draining = worker.drain().then(() => {
      drained = true;
    });
    await sleep(20);
    expect(drained).toBe(false);
    end({ ok: true });
    const next = await gateway.nextStream();
    const { inFlightTasks } = await next.next("registration");
    expect(inFlightTasks.map(({ status }) => status)).toEqual(["completed"]);
    next.connect();
    await next.workerClosed(7000);
    next.end();
    await draining;
  }, 10_000);

  test("a drain ends at drainTimeout, and says how many calls it stopped", async () => {
    const { worker, entries, stream } = await connected({
      jobs: [{ slug: "print", run: () => new Promise(() => undefined) }],
      drainTimeout: 40,
      reconnect: { initialDelay: 5000, maxDelay: 5000, jitter: 0 },
    });
    stream.send(assignment("print", {}));
    await stream.next("ack");
    await sleep(20);
    stream.end();
    await sleep(10);
    await worker.drain();
    expect(entries.at(-1)?.message).toContain("stopped 1 of its calls");
  }, 2000);
});

describe("a setting that cannot be used fails start() with its names", () => {
  const cases: readonly (readonly [
    Partial<WorkerOptions>,
    readonly string[],
  ])[] = [
    [
      { apiUrl: "http://api.example.com" },
      ["apiUrl", "STRAIT_API_URL", "allowHttp", "STRAIT_ALLOW_HTTP"],
    ],
    [{ apiUrl: "nothing" }, ["apiUrl", "STRAIT_BASE_URL"]],
    [{ apiKey: `${KEY}\n` }, ["apiKey", "STRAIT_API_KEY"]],
    [
      { transport: undefined, address: "http://x.example" },
      ["address", "STRAIT_WORKER_ADDR", "allowHttp", "STRAIT_ALLOW_HTTP"],
    ],
    [{ signingSecret: "" }, ["signingSecret", "STRAIT_SIGNING_SECRET"]],
    [{ signingSecret: [] }, ["signingSecret"]],
    [{ queues: ["a", " "] }, ["queues"]],
    [{ heartbeatInterval: 0 }, ["heartbeatInterval"]],
    [{ drainTimeout: Number.NaN }, ["drainTimeout"]],
    [{ reconnect: { jitter: 2 } }, ["reconnect.jitter"]],
    [{ reconnect: { maxAttempts: -1 } }, ["reconnect.maxAttempts"]],
    [{ reconnect: { maxDelay: -1 } }, ["reconnect.maxDelay"]],
  ];
  for (const [options, names] of cases) {
    test(names.join(" and "), async () => {
      const { worker, entries } = make(makeFakeGateway(), options);
      const error = (await rejection(worker.start())) as WorkerError;
      expect(error).toBeInstanceOf(WorkerError);
      expect(error.code).toBe("worker_config_invalid");
      for (const name of names) {
        expect(error.message).toContain(name);
      }
      expect(error.message).not.toContain(KEY);
      expect(entries).toEqual([]);
    });
  }
});
