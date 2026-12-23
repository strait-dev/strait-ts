import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { create } from "@bufbuild/protobuf";
import { toStandardJsonSchema } from "@valibot/to-json-schema";
import { type } from "arktype";
import { Schema } from "effect";
import * as v from "valibot";
import { z } from "zod";
import type { AnyTool } from "../src/tools/define";
import { defineTool } from "../src/tools/define";
import type { WorkerHandle, WorkerOptions } from "../src/worker";
import { createWorker } from "../src/worker";
import type { TaskAssignment } from "../src/worker/_generated/worker/v1/worker_pb";
import {
  FailureReason,
  TaskAssignmentSchema,
} from "../src/worker/_generated/worker/v1/worker_pb";
import type { FakeGateway, FakeStream } from "./worker/fake-gateway";
import { goldenServer, makeFakeGateway, server } from "./worker/fake-gateway";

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
    heartbeatInterval: 60_000,
    apiUrl: "http://127.0.0.1:1",
    reconnect: { initialDelay: 5, maxDelay: 20, jitter: 0 },
    ...options,
  });
  workers.push(worker);
  return worker;
};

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

const ENCODER = new TextEncoder();
const DECODER = new TextDecoder();
const json = (value: unknown): Uint8Array =>
  ENCODER.encode(JSON.stringify(value));
const parse = (bytes: Uint8Array): unknown => JSON.parse(DECODER.decode(bytes));

/** A call of a tool: an assignment whose job slug is the tool's name. */
const call = (
  tool: string,
  input: unknown,
  overrides: Partial<Omit<TaskAssignment, "$typeName">> = {}
): ReturnType<typeof server> => {
  const golden = goldenServer("task_assignment_job");
  const base = golden.payload.value as TaskAssignment;
  return server({
    payload: {
      case: "taskAssignment",
      value: create(TaskAssignmentSchema, {
        ...base,
        jobSlug: tool,
        payloadJson: json(input),
        hmacSignature: "",
        hmacTimestamp: "",
        ...overrides,
      }),
    },
  });
};

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

const gate = () => {
  let open = (): void => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
};

const rejection = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => {
      throw new Error("expected a rejection");
    },
    (error: unknown) => error
  );

/** The tool of the worker protocol's example of `tool_catalog` (`11-not-in-use-yet.json`). */
const exampleTool = (() => {
  const example = JSON.parse(
    readFileSync(
      join(
        import.meta.dir,
        "../contracts/protocol/worker/v1/examples/11-not-in-use-yet.json"
      ),
      "utf8"
    )
  ) as {
    readonly exchange: readonly {
      readonly message: {
        readonly tool_catalog?: {
          readonly tools: readonly {
            readonly name: string;
            readonly description: string;
            readonly input_schema_json: Record<string, unknown>;
            readonly hidden_fields: readonly string[];
            readonly timeout_ms: number;
          }[];
        };
      };
    }[];
  };
  const catalog = example.exchange.find(
    (message) => message.message.tool_catalog !== undefined
  )?.message.tool_catalog;
  const [tool] = catalog?.tools ?? [];
  if (tool === undefined) {
    throw new Error("the example has no tool");
  }
  return tool;
})();

const RefundOutput = z.object({ refund_id: z.string() });

/** `refund_order` of the example, with its input in each schema library. */
const refundInputs = {
  zod: z.object({
    order_id: z.string(),
    card: z.object({ number: z.string() }).partial().optional(),
  }),
  valibot: toStandardJsonSchema(
    v.object({
      order_id: v.string(),
      card: v.optional(v.object({ number: v.optional(v.string()) })),
    })
  ),
  arktype: type({ order_id: "string", "card?": { "number?": "string" } }),
  effect: Schema.Struct({
    order_id: Schema.String,
    card: Schema.optionalKey(
      Schema.Struct({ number: Schema.optionalKey(Schema.String) })
    ),
  }),
} as const;

const refundOrder = (
  input: (typeof refundInputs)[keyof typeof refundInputs],
  run: (
    input: { readonly order_id: string },
    ctx: Parameters<AnyTool["run"]>[1]
  ) => unknown = ({ order_id }) => ({ refund_id: `re_${order_id}` })
): AnyTool =>
  defineTool(
    {
      name: exampleTool.name,
      description: exampleTool.description,
      input,
      output: RefundOutput,
      hiddenFields: exampleTool.hidden_fields,
      timeout: exampleTool.timeout_ms,
    },
    run as never
  );

describe("SDK-119: tool catalog", () => {
  test("SDK-119: the catalog is sent after connected, with the JSON Schema built from the input schema, as the protocol example", async () => {
    const gateway = makeFakeGateway();
    const worker = start(gateway, { tools: [refundOrder(refundInputs.zod)] });
    const starting = worker.start();
    const stream = await gateway.nextStream();
    await stream.next("registration");
    expect(stream.all("toolCatalog")).toHaveLength(0);
    stream.connect();
    await starting;
    const catalog = await stream.next("toolCatalog");
    expect(catalog.tools).toHaveLength(1);
    const [tool] = catalog.tools;
    expect(tool?.name).toBe(exampleTool.name);
    expect(tool?.description).toBe(exampleTool.description);
    expect(tool?.hiddenFields).toEqual([...exampleTool.hidden_fields]);
    expect(Number(tool?.timeoutMs)).toBe(exampleTool.timeout_ms);
    expect(parse(tool?.inputSchemaJson ?? new Uint8Array())).toMatchObject(
      exampleTool.input_schema_json
    );
  });
});

describe("SDK-120: any Standard Schema library", () => {
  for (const [library, input] of Object.entries(refundInputs)) {
    test(`SDK-120: ${library} builds the catalog schema and checks the calls`, async () => {
      const gateway = makeFakeGateway();
      const { stream } = await connected(gateway, {
        tools: [refundOrder(input)],
      });
      const catalog = await stream.next("toolCatalog");
      const schema = parse(
        catalog.tools[0]?.inputSchemaJson ?? new Uint8Array()
      );
      expect(schema).toMatchObject({
        type: "object",
        properties: {
          order_id: { type: "string" },
          card: { type: "object", properties: { number: { type: "string" } } },
        },
        required: ["order_id"],
      });
      stream.send(call("refund_order", { order_id: "ord_1" }));
      const result = await stream.next("taskResult");
      expect(result.status).toBe("success");
      expect(parse(result.outputJson)).toEqual({ refund_id: "re_ord_1" });
    });
  }

  test("SDK-120: a schema that gives no JSON Schema stops the start with the fix", async () => {
    const gateway = makeFakeGateway();
    const worker = start(gateway, {
      tools: [refundOrder(v.object({ order_id: v.string() }) as never)],
    });
    const error = (await rejection(worker.start())) as {
      code: string;
      message: string;
    };
    expect(error.code).toBe("tool_catalog_invalid");
    expect(error.message).toContain("toStandardJsonSchema");
    expect(gateway.streams).toHaveLength(0);
  });
});

describe("SDK-121 to SDK-124: a tool call", () => {
  test("SDK-121: an input that fails the schema is refused with its field paths before the function runs", async () => {
    const gateway = makeFakeGateway();
    let ran = false;
    const { stream } = await connected(gateway, {
      tools: [
        refundOrder(refundInputs.zod, () => {
          ran = true;
          return { refund_id: "re_1" };
        }),
      ],
    });
    stream.send(call("refund_order", { order_id: 7, card: { number: 4 } }));
    const result = await stream.next("taskResult");
    expect(result.status).toBe("failed");
    expect(result.failureReason).toBe(FailureReason.NON_RETRYABLE);
    expect(result.errorMessage).toContain("/order_id");
    expect(result.errorMessage).toContain("/card/number");
    expect(ran).toBe(false);
  });

  test("SDK-122: an output that does not match the output schema fails with a typed error and sends no output", async () => {
    const gateway = makeFakeGateway();
    const { stream } = await connected(gateway, {
      tools: [refundOrder(refundInputs.effect, () => ({ refund_id: 42 }))],
    });
    stream.send(call("refund_order", { order_id: "ord_1" }));
    const result = await stream.next("taskResult");
    expect(result.status).toBe("failed");
    expect(result.declaredError?.type).toBe("strait.tool_output_invalid");
    expect(result.declaredError?.retry).toBe(false);
    expect(result.failureReason).toBe(FailureReason.NON_RETRYABLE);
    expect(result.errorMessage).toContain("/refund_id");
    expect(result.outputJson).toHaveLength(0);
    expect(result.outputRef).toBeUndefined();
  });

  test("SDK-123: a tool that throws fails the attempt with job_error, so the retry policy applies", async () => {
    const gateway = makeFakeGateway();
    const { stream } = await connected(gateway, {
      tools: [
        refundOrder(refundInputs.arktype, () => {
          throw new Error("the payment provider is down");
        }),
      ],
    });
    stream.send(call("refund_order", { order_id: "ord_1" }));
    const result = await stream.next("taskResult");
    expect(result.status).toBe("failed");
    expect(result.failureReason).toBe(FailureReason.JOB_ERROR);
    expect(result.errorMessage).toBe("the payment provider is down");
  });

  test("SDK-124: past its timeout the tool's signal aborts, the call fails, and the late result is ignored", async () => {
    const gateway = makeFakeGateway();
    const aborted: string[] = [];
    const slow = defineTool(
      {
        name: "slow_refund",
        input: refundInputs.zod,
        output: RefundOutput,
        timeout: "30ms",
      },
      async (_input, ctx) => {
        ctx.signal.addEventListener("abort", () => aborted.push("timeout"));
        await sleep(150);
        return { refund_id: "late" };
      }
    );
    const { stream } = await connected(gateway, { tools: [slow] });
    stream.send(call("slow_refund", { order_id: "ord_1" }));
    const result = await stream.next("taskResult");
    expect(result.status).toBe("failed");
    expect(result.errorMessage).toContain("30 ms");
    expect(aborted).toEqual(["timeout"]);
    await sleep(200);
    expect(stream.all("taskResult")).toHaveLength(1);
  });

  test("SDK-124: a canceled call aborts the tool's signal and sends no result", async () => {
    const gateway = makeFakeGateway();
    const aborted: string[] = [];
    const release = gate();
    const { stream } = await connected(gateway, {
      tools: [
        refundOrder(refundInputs.zod, async (_input, ctx) => {
          ctx.signal.addEventListener("abort", () =>
            aborted.push(ctx.assignmentId)
          );
          await release.opened;
          return { refund_id: "late" };
        }),
      ],
    });
    stream.send(
      call("refund_order", { order_id: "ord_1" }, { assignmentId: "a-1" })
    );
    await stream.next("ack");
    const cancel = goldenServer("cancel_task");
    if (cancel.payload.case === "cancelTask") {
      cancel.payload.value.assignmentId = "a-1";
    }
    stream.send(cancel);
    await sleep(30);
    expect(aborted).toEqual(["a-1"]);
    release.open();
    await sleep(50);
    expect(stream.all("taskResult")).toHaveLength(0);
  });
});

describe("SDK-125: the catalog is checked at start", () => {
  const tool = (name: string, extra: Partial<AnyTool> = {}): AnyTool => ({
    ...refundOrder(refundInputs.zod),
    name,
    ...extra,
  });

  const refused = async (options: Partial<WorkerOptions>) => {
    const gateway = makeFakeGateway();
    const error = (await rejection(start(gateway, options).start())) as {
      code: string;
      message: string;
    };
    expect(error.code).toBe("tool_catalog_invalid");
    expect(gateway.streams).toHaveLength(0);
    return error.message;
  };

  test("SDK-125: two tools with the same name stop the worker at start", async () => {
    const message = await refused({
      tools: [tool("refund_order"), tool("refund_order")],
    });
    expect(message).toContain('Two tools have the name "refund_order"');
    expect(message).toContain("Fix:");
  });

  test("SDK-125: a tool named like a job of the worker stops it too", async () => {
    const message = await refused({
      jobs: [{ slug: "refund_order", run: () => null }],
      tools: [tool("refund_order")],
    });
    expect(message).toContain("slug of a job");
  });

  test("SDK-125: a name, an input or a hidden field the gateway would refuse stops it at start", async () => {
    expect(await refused({ tools: [tool("refund order")] })).toContain(
      "letters, digits"
    );
    expect(
      await refused({
        tools: [
          defineTool(
            { name: "t", input: z.string(), output: z.string() },
            (s) => s
          ),
        ],
      })
    ).toContain("does not describe an object");
    expect(
      await refused({
        tools: [tool("refund_order", { hiddenFields: ["/card/cvv"] })],
      })
    ).toContain('"/card/cvv"');
    expect(
      await refused({ tools: [tool("refund_order", { timeout: 0 })] })
    ).toContain("timeout");
  });

  test("SDK-125: a hidden field under every item of a list is accepted", async () => {
    const gateway = makeFakeGateway();
    const Card = z.object({ number: z.string() });
    const lines = defineTool(
      {
        name: "refund_lines",
        input: z.object({ lines: z.array(z.object({ card: Card })) }),
        output: RefundOutput,
        hiddenFields: ["/lines/*/card/number"],
      },
      () => ({ refund_id: "re_1" })
    );
    const { stream } = await connected(gateway, { tools: [lines] });
    const catalog = await stream.next("toolCatalog");
    expect(catalog.tools[0]?.hiddenFields).toEqual(["/lines/*/card/number"]);
  });
});

describe("SDK-126: idempotency key", () => {
  test("SDK-126: the tool gets the idempotency key of the run, the same on every attempt", async () => {
    const gateway = makeFakeGateway();
    const seen: { key: string; attempt: number }[] = [];
    const { stream } = await connected(gateway, {
      tools: [
        refundOrder(refundInputs.zod, (_input, ctx) => {
          seen.push({ key: ctx.idempotencyKey, attempt: ctx.attempt });
          if (ctx.attempt === 1) {
            throw new Error("try again");
          }
          return { refund_id: "re_1" };
        }),
      ],
    });
    stream.send(
      call(
        "refund_order",
        { order_id: "ord_1" },
        { attempt: 1, assignmentId: "a-1", idempotencyKey: "idem-run-1" }
      )
    );
    expect((await stream.next("taskResult")).status).toBe("failed");
    stream.send(
      call(
        "refund_order",
        { order_id: "ord_1" },
        { attempt: 2, assignmentId: "a-2", idempotencyKey: "idem-run-1" }
      )
    );
    expect((await stream.next("taskResult")).status).toBe("success");
    expect(seen).toEqual([
      { key: "idem-run-1", attempt: 1 },
      { key: "idem-run-1", attempt: 2 },
    ]);
  });
});

describe("SDK-128: catalog changes on redeploy", () => {
  test("SDK-128: a new build registers its code version and its new catalog; the old build finishes its running call", async () => {
    const gateway = makeFakeGateway();
    const release = gate();
    const before = defineTool(
      { name: "refund_order", input: refundInputs.zod, output: RefundOutput },
      async ({ order_id }) => {
        await release.opened;
        return { refund_id: `old_${order_id}` };
      }
    );
    const old = start(gateway, {
      workerId: "worker-old",
      codeVersion: "build-1",
      tools: [before],
    });
    const oldStarting = old.start();
    const oldStream = await gateway.nextStream();
    expect((await oldStream.next("registration")).codeVersion).toBe("build-1");
    oldStream.connect();
    await oldStarting;
    const oldCatalog = await oldStream.next("toolCatalog");
    expect(oldCatalog.tools.map((tool) => tool.name)).toEqual(["refund_order"]);
    oldStream.send(call("refund_order", { order_id: "ord_1" }));
    await oldStream.next("ack");

    const retyped = defineTool(
      {
        name: "refund_order",
        input: z.object({ order_id: z.string(), reason: z.string() }),
        output: RefundOutput,
      },
      ({ order_id }) => ({ refund_id: `new_${order_id}` })
    );
    const added = defineTool(
      {
        name: "void_order",
        input: z.object({ order_id: z.string() }),
        output: RefundOutput,
      },
      ({ order_id }) => ({ refund_id: `void_${order_id}` })
    );
    const next = start(gateway, {
      workerId: "worker-new",
      codeVersion: "build-2",
      tools: [retyped, added],
    });
    const nextStarting = next.start();
    const newStream = await gateway.nextStream();
    expect((await newStream.next("registration")).codeVersion).toBe("build-2");
    newStream.connect();
    await nextStarting;
    const newCatalog = await newStream.next("toolCatalog");
    expect(newCatalog.tools.map((tool) => tool.name)).toEqual([
      "refund_order",
      "void_order",
    ]);
    expect(
      parse(newCatalog.tools[0]?.inputSchemaJson ?? new Uint8Array())
    ).toMatchObject({ required: ["order_id", "reason"] });

    release.open();
    const result = await oldStream.next("taskResult");
    expect(result.status).toBe("success");
    expect(parse(result.outputJson)).toEqual({ refund_id: "old_ord_1" });
    expect(newStream.all("taskResult")).toHaveLength(0);
  });
});
