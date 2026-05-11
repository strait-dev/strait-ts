import { describe, expect, it } from "bun:test";
import { create } from "@bufbuild/protobuf";
import { createRouterTransport } from "@connectrpc/connect";
import {
  ServerMessageSchema,
  WorkerService,
} from "../src/worker/_generated/worker/v1/worker_pb";
import { createConnectWorkerTransport } from "../src/worker/transport/connect";
import {
  fromWireWorkerMessage,
  toWireWorkerMessage,
} from "../src/worker/transport/codec";
import type {
  ServerMessage,
  WorkerMessage,
} from "../src/worker/types";

const collect = async <T>(
  iter: AsyncIterable<T>,
  limit: number
): Promise<T[]> => {
  const out: T[] = [];
  for await (const v of iter) {
    out.push(v);
    if (out.length >= limit) {
      break;
    }
  }
  return out;
};

describe("createConnectWorkerTransport (in-memory router)", () => {
  it("registers, receives task assignments, and reports results", async () => {
    const received: WorkerMessage[] = [];

    const routerTransport = createRouterTransport((router) => {
      router.service(WorkerService, {
        async *streamTasks(requests) {
          for await (const req of requests) {
            const decoded = fromWireWorkerMessage(req);
            if (decoded) {
              received.push(decoded);
            }
            if (decoded?.kind === "registration") {
              yield create(ServerMessageSchema, {
                payload: {
                  case: "taskAssignment",
                  value: {
                    runId: "run_1",
                    jobSlug: "ping",
                    queue: "default",
                    payloadJson: new Uint8Array([0x7b, 0x7d]),
                    timeoutSecs: 30,
                    runTokenJwt: "tok",
                    hmacSignature: "sig",
                    hmacTimestamp: "1715000000",
                    metadata: {},
                  },
                },
              });
            }
            if (decoded?.kind === "task_result") {
              yield create(ServerMessageSchema, {
                payload: { case: "ack", value: { id: decoded.value.runId } },
              });
              return;
            }
          }
        },
      });
    });

    const transport = createConnectWorkerTransport({
      baseUrl: "http://localhost",
      apiKey: "test-key",
      transport: routerTransport,
    });

    const inbound = transport.receive();

    await transport.send({
      kind: "registration",
      value: {
        workerId: "wkr_1",
        name: "test",
        queues: ["default"],
        jobSlugs: ["ping"],
        sdkVersion: "0.3.0",
        sdkLanguage: "typescript",
        hostname: "host",
        slotsTotal: 1,
        slotsAvailable: 1,
        inFlightTasks: [],
        metadata: {},
      },
    });

    const iter = inbound[Symbol.asyncIterator]();
    const first = await iter.next();
    expect(first.done).toBe(false);
    const assignment = first.value as ServerMessage;
    expect(assignment.kind).toBe("task_assignment");
    if (assignment.kind !== "task_assignment") {
      throw new Error("expected task_assignment");
    }
    expect(assignment.value.runId).toBe("run_1");
    expect(assignment.value.jobSlug).toBe("ping");

    await transport.send({
      kind: "task_result",
      value: {
        runId: "run_1",
        status: "success",
        outputJson: new Uint8Array([0x70, 0x6f, 0x6e, 0x67]),
        durationMs: 5,
      },
    });

    const second = await iter.next();
    expect(second.done).toBe(false);
    const ack = second.value as ServerMessage;
    expect(ack.kind).toBe("ack");
    if (ack.kind !== "ack") {
      throw new Error("expected ack");
    }
    expect(ack.value.id).toBe("run_1");

    await transport.close();

    expect(received).toHaveLength(2);
    expect(received[0].kind).toBe("registration");
    expect(received[1].kind).toBe("task_result");
  });

  it("forwards CancelTask messages to receive()", async () => {
    const routerTransport = createRouterTransport((router) => {
      router.service(WorkerService, {
        async *streamTasks() {
          await Promise.resolve();
          yield create(ServerMessageSchema, {
            payload: {
              case: "cancelTask",
              value: { runId: "run_42", reason: "shutdown" },
            },
          });
        },
      });
    });

    const transport = createConnectWorkerTransport({
      baseUrl: "http://localhost",
      apiKey: "k",
      transport: routerTransport,
    });

    const messages = await collect(transport.receive(), 1);
    await transport.close();

    expect(messages).toEqual([
      {
        kind: "cancel_task",
        value: { runId: "run_42", reason: "shutdown" },
      },
    ]);
  });

  it("close() while receive() is awaiting completes the iterator without error", async () => {
    const noopStreamTasks = (
      requests: AsyncIterable<unknown>
    ): AsyncIterable<never> => ({
      [Symbol.asyncIterator]: () => ({
        next: async (): Promise<IteratorResult<never>> => {
          for await (const _ of requests) {
            // drain inbound; never yield a server message
          }
          return { value: undefined as never, done: true };
        },
      }),
    });

    const routerTransport = createRouterTransport((router) => {
      router.service(WorkerService, {
        streamTasks: (requests) => noopStreamTasks(requests),
      });
    });

    const transport = createConnectWorkerTransport({
      baseUrl: "http://localhost",
      apiKey: "k",
      transport: routerTransport,
    });

    const iter = transport.receive()[Symbol.asyncIterator]();
    const next = iter.next();

    await transport.close();
    const result = await next;
    expect(result.done).toBe(true);
  });

  it("encodes the registration into a wire-compatible WorkerMessage", () => {
    const wire = toWireWorkerMessage({
      kind: "registration",
      value: {
        workerId: "w",
        name: "n",
        queues: [],
        jobSlugs: [],
        sdkVersion: "0.3.0",
        sdkLanguage: "typescript",
        hostname: "",
        slotsTotal: 0,
        slotsAvailable: 0,
        inFlightTasks: [],
        metadata: {},
      },
    });
    expect(wire.payload.case).toBe("registration");
  });
});
