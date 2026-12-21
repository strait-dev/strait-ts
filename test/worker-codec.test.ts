import { describe, expect, it } from "bun:test";
import { create, fromBinary, toBinary } from "@bufbuild/protobuf";
import {
  ServerMessageSchema,
  WorkerMessageSchema,
} from "../src/worker/_generated/worker/v1/worker_pb";
import {
  fromWireServerMessage,
  fromWireWorkerMessage,
  toWireWorkerMessage,
} from "../src/worker/transport/codec";
import type { ServerMessage, WorkerMessage } from "../src/worker/types";

const REGISTRATION: WorkerMessage = {
  kind: "registration",
  value: {
    workerId: "wkr_1",
    name: "billing",
    queues: ["billing", "default"],
    jobSlugs: ["charge", "refund"],
    sdkVersion: "0.3.0",
    sdkLanguage: "typescript",
    hostname: "host-1",
    slotsTotal: 4,
    slotsAvailable: 3,
    inFlightTasks: [
      {
        runId: "run_a",
        status: "completed",
        outputJson: new Uint8Array([0x01, 0x02]),
        assignmentId: "asn_a",
        attempt: 3,
      },
      {
        runId: "run_b",
        status: "failed",
        errorMessage: "boom",
      },
    ],
    metadata: { region: "us-east-1", "build-id": "abc" },
  },
};

const HEARTBEAT: WorkerMessage = {
  kind: "heartbeat",
  value: { slotsAvailable: 2, timestampUnix: 1_715_000_000 },
};

const TASK_RESULT: WorkerMessage = {
  kind: "task_result",
  value: {
    runId: "run_x",
    status: "success",
    outputJson: new Uint8Array([0xff]),
    durationMs: 1234,
    assignmentId: "asn_x",
    attempt: 2,
  },
};

const TASK_RESULT_FAILED: WorkerMessage = {
  kind: "task_result",
  value: {
    runId: "run_y",
    status: "failed",
    errorMessage: "timeout",
    durationMs: 9999,
    // assignment correlation must survive on the failure path too.
    assignmentId: "asn_y",
    attempt: 3,
  },
};

const LOG_LINE: WorkerMessage = {
  kind: "log_line",
  value: {
    runId: "run_x",
    level: "info",
    message: "processing item",
    timestampUnixMs: 1_715_000_000_500,
  },
};

const ACK: WorkerMessage = {
  kind: "ack",
  value: { id: "msg_1" },
};

describe("toWireWorkerMessage / fromWireWorkerMessage round-trip", () => {
  for (const msg of [
    REGISTRATION,
    HEARTBEAT,
    TASK_RESULT,
    TASK_RESULT_FAILED,
    LOG_LINE,
    ACK,
  ]) {
    it(`round-trips ${msg.kind}`, () => {
      const wire = toWireWorkerMessage(msg);
      const back = fromWireWorkerMessage(wire);
      expect(back).toEqual(msg);
    });

    it(`survives binary serialisation for ${msg.kind}`, () => {
      const wire = toWireWorkerMessage(msg);
      const bytes = toBinary(WorkerMessageSchema, wire);
      const decoded = fromBinary(WorkerMessageSchema, bytes);
      const back = fromWireWorkerMessage(decoded);
      expect(back).toEqual(msg);
    });
  }

  it("preserves assignmentId/attempt across the binary round-trip", () => {
    // Registration in-flight snapshot.
    const reg = fromWireWorkerMessage(
      fromBinary(
        WorkerMessageSchema,
        toBinary(WorkerMessageSchema, toWireWorkerMessage(REGISTRATION))
      )
    );
    if (reg?.kind !== "registration") {
      throw new Error("expected registration");
    }
    const [inFlight] = reg.value.inFlightTasks;
    expect(inFlight?.assignmentId).toBe("asn_a");
    expect(inFlight?.attempt).toBe(3);

    // Failed task result.
    const failed = fromWireWorkerMessage(
      fromBinary(
        WorkerMessageSchema,
        toBinary(WorkerMessageSchema, toWireWorkerMessage(TASK_RESULT_FAILED))
      )
    );
    if (failed?.kind !== "task_result") {
      throw new Error("expected task_result");
    }
    expect(failed.value.assignmentId).toBe("asn_y");
    expect(failed.value.attempt).toBe(3);
  });
});

describe("toWireWorkerMessage", () => {
  it("sets the oneof case for registration", () => {
    const wire = toWireWorkerMessage(REGISTRATION);
    expect(wire.payload.case).toBe("registration");
  });

  it("sets the oneof case for heartbeat", () => {
    const wire = toWireWorkerMessage(HEARTBEAT);
    expect(wire.payload.case).toBe("heartbeat");
  });

  it("uses camelCase taskResult on the wire (proto field name task_result)", () => {
    const wire = toWireWorkerMessage(TASK_RESULT);
    expect(wire.payload.case).toBe("taskResult");
  });

  it("uses logLine for log_line", () => {
    const wire = toWireWorkerMessage(LOG_LINE);
    expect(wire.payload.case).toBe("logLine");
  });

  it("converts numeric timestampUnix to bigint on the wire", () => {
    const wire = toWireWorkerMessage(HEARTBEAT);
    if (wire.payload.case !== "heartbeat") {
      throw new Error("expected heartbeat payload");
    }
    expect(typeof wire.payload.value.timestampUnix).toBe("bigint");
    expect(wire.payload.value.timestampUnix).toBe(1_715_000_000n);
  });

  it("converts numeric durationMs to bigint on the wire", () => {
    const wire = toWireWorkerMessage(TASK_RESULT);
    if (wire.payload.case !== "taskResult") {
      throw new Error("expected taskResult payload");
    }
    expect(wire.payload.value.durationMs).toBe(1234n);
  });

  it("substitutes empty defaults for omitted optional task-result fields", () => {
    const wire = toWireWorkerMessage(TASK_RESULT_FAILED);
    if (wire.payload.case !== "taskResult") {
      throw new Error("expected taskResult payload");
    }
    expect(wire.payload.value.outputJson).toEqual(new Uint8Array());
    expect(wire.payload.value.errorMessage).toBe("timeout");
  });
});

describe("fromWireWorkerMessage", () => {
  it("returns undefined for an unset oneof", () => {
    const wire = create(WorkerMessageSchema, {});
    expect(fromWireWorkerMessage(wire)).toBeUndefined();
  });

  it("drops in-flight tasks with unknown status values", () => {
    const wire = toWireWorkerMessage(REGISTRATION);
    if (wire.payload.case !== "registration") {
      throw new Error("expected registration");
    }
    const [firstTask] = wire.payload.value.inFlightTasks;
    if (firstTask) {
      firstTask.status = "weird";
    }
    const decoded = fromWireWorkerMessage(wire);
    if (decoded?.kind !== "registration") {
      throw new Error("expected registration kind");
    }
    expect(decoded.value.inFlightTasks).toHaveLength(1);
    expect(decoded.value.inFlightTasks[0]?.runId).toBe("run_b");
  });

  it("returns undefined for task_result with unknown status", () => {
    const wire = toWireWorkerMessage(TASK_RESULT);
    if (wire.payload.case !== "taskResult") {
      throw new Error("expected taskResult");
    }
    wire.payload.value.status = "pending";
    expect(fromWireWorkerMessage(wire)).toBeUndefined();
  });

  it("normalises empty errorMessage/outputJson to undefined on TaskResult", () => {
    const wire = toWireWorkerMessage({
      kind: "task_result",
      value: { runId: "z", status: "success", durationMs: 0 },
    });
    const decoded = fromWireWorkerMessage(wire);
    expect(decoded).toEqual({
      kind: "task_result",
      value: {
        runId: "z",
        status: "success",
        outputJson: undefined,
        errorMessage: undefined,
        durationMs: 0,
      },
    });
  });
});

describe("fromWireServerMessage", () => {
  const buildAssignment = (): ServerMessage => ({
    kind: "task_assignment",
    value: {
      runId: "run_1",
      jobSlug: "charge",
      queue: "billing",
      payloadJson: new Uint8Array([0x7b, 0x7d]),
      timeoutSecs: 30,
      runTokenJwt: "jwt-token",
      hmacSignature: "sig",
      hmacTimestamp: "1715000000",
      metadata: { trace: "abc" },
      assignmentId: "asn_1",
      attempt: 2,
    },
  });

  it("decodes a TaskAssignment payload", () => {
    const wire = create(ServerMessageSchema, {
      payload: {
        case: "taskAssignment",
        value: {
          runId: "run_1",
          jobSlug: "charge",
          queue: "billing",
          payloadJson: new Uint8Array([0x7b, 0x7d]),
          timeoutSecs: 30,
          runTokenJwt: "jwt-token",
          hmacSignature: "sig",
          hmacTimestamp: "1715000000",
          metadata: { trace: "abc" },
          assignmentId: "asn_1",
          attempt: 2,
        },
      },
    });
    expect(fromWireServerMessage(wire)).toEqual(buildAssignment());
  });

  it("decodes a CancelTask payload", () => {
    const wire = create(ServerMessageSchema, {
      payload: {
        case: "cancelTask",
        value: { runId: "run_1", reason: "user_cancel" },
      },
    });
    expect(fromWireServerMessage(wire)).toEqual({
      kind: "cancel_task",
      value: { runId: "run_1", reason: "user_cancel" },
    });
  });

  it("decodes an Acknowledged payload", () => {
    const wire = create(ServerMessageSchema, {
      payload: { case: "ack", value: { id: "ack_1" } },
    });
    expect(fromWireServerMessage(wire)).toEqual({
      kind: "ack",
      value: { id: "ack_1" },
    });
  });

  it("returns undefined for an unset oneof", () => {
    const wire = create(ServerMessageSchema, {});
    expect(fromWireServerMessage(wire)).toBeUndefined();
  });

  it("survives a binary round-trip", () => {
    const wire = create(ServerMessageSchema, {
      payload: {
        case: "cancelTask",
        value: { runId: "run_x", reason: "shutdown" },
      },
    });
    const bytes = toBinary(ServerMessageSchema, wire);
    const decoded = fromBinary(ServerMessageSchema, bytes);
    expect(fromWireServerMessage(decoded)).toEqual({
      kind: "cancel_task",
      value: { runId: "run_x", reason: "shutdown" },
    });
  });
});
