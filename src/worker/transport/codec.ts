import { create } from "@bufbuild/protobuf";
import {
  type Acknowledged as WireAcknowledged,
  AcknowledgedSchema,
  type CancelTask as WireCancelTask,
  type Heartbeat as WireHeartbeat,
  HeartbeatSchema,
  InFlightTaskSchema,
  type LogLine as WireLogLine,
  LogLineSchema,
  type ServerMessage as WireServerMessage,
  type TaskAssignment as WireTaskAssignment,
  type TaskResult as WireTaskResult,
  TaskResultSchema,
  type WorkerMessage as WireWorkerMessage,
  type WorkerRegistration as WireWorkerRegistration,
  WorkerMessageSchema,
  WorkerRegistrationSchema,
} from "../_generated/worker/v1/worker_pb";
import type {
  Acknowledged,
  CancelTask,
  Heartbeat,
  InFlightTask,
  LogLine,
  ServerMessage,
  TaskAssignment,
  TaskResult,
  WorkerMessage,
  WorkerRegistration,
} from "../types";

const inFlightStatusFromWire = (
  status: string
): InFlightTask["status"] | undefined => {
  if (status === "completed" || status === "failed" || status === "abandoned") {
    return status;
  }
  return;
};

const taskStatusFromWire = (status: string): TaskResult["status"] | undefined =>
  status === "success" || status === "failed" ? status : undefined;

const toWireRegistration = (
  value: WorkerRegistration
): WireWorkerRegistration =>
  create(WorkerRegistrationSchema, {
    workerId: value.workerId,
    name: value.name,
    queues: [...value.queues],
    jobSlugs: [...value.jobSlugs],
    sdkVersion: value.sdkVersion,
    sdkLanguage: value.sdkLanguage,
    hostname: value.hostname,
    slotsTotal: value.slotsTotal,
    slotsAvailable: value.slotsAvailable,
    inFlightTasks: value.inFlightTasks.map((t) =>
      create(InFlightTaskSchema, {
        runId: t.runId,
        status: t.status,
        errorMessage: t.errorMessage ?? "",
        outputJson: t.outputJson ?? new Uint8Array(),
      })
    ),
    metadata: { ...value.metadata },
  });

const toWireHeartbeat = (value: Heartbeat): WireHeartbeat =>
  create(HeartbeatSchema, {
    slotsAvailable: value.slotsAvailable,
    timestampUnix: BigInt(value.timestampUnix),
  });

const toWireTaskResult = (value: TaskResult): WireTaskResult =>
  create(TaskResultSchema, {
    runId: value.runId,
    status: value.status,
    outputJson: value.outputJson ?? new Uint8Array(),
    errorMessage: value.errorMessage ?? "",
    durationMs: BigInt(value.durationMs),
  });

const toWireLogLine = (value: LogLine): WireLogLine =>
  create(LogLineSchema, {
    runId: value.runId,
    level: value.level,
    message: value.message,
    timestampUnixMs: BigInt(value.timestampUnixMs),
  });

const toWireAcknowledged = (value: Acknowledged): WireAcknowledged =>
  create(AcknowledgedSchema, { id: value.id });

/**
 * Maps an SDK {@link WorkerMessage} into the wire-format
 * {@link WireWorkerMessage} produced by the generated proto stubs.
 */
export const toWireWorkerMessage = (
  message: WorkerMessage
): WireWorkerMessage => {
  switch (message.kind) {
    case "registration":
      return create(WorkerMessageSchema, {
        payload: {
          case: "registration",
          value: toWireRegistration(message.value),
        },
      });
    case "heartbeat":
      return create(WorkerMessageSchema, {
        payload: { case: "heartbeat", value: toWireHeartbeat(message.value) },
      });
    case "task_result":
      return create(WorkerMessageSchema, {
        payload: { case: "taskResult", value: toWireTaskResult(message.value) },
      });
    case "log_line":
      return create(WorkerMessageSchema, {
        payload: { case: "logLine", value: toWireLogLine(message.value) },
      });
    case "ack":
      return create(WorkerMessageSchema, {
        payload: { case: "ack", value: toWireAcknowledged(message.value) },
      });
    default: {
      const exhaustive: never = message;
      throw new Error(
        `unknown worker message kind: ${(exhaustive as WorkerMessage).kind}`
      );
    }
  }
};

const fromWireTaskAssignment = (wire: WireTaskAssignment): TaskAssignment => ({
  runId: wire.runId,
  jobSlug: wire.jobSlug,
  queue: wire.queue,
  payloadJson: wire.payloadJson,
  timeoutSecs: wire.timeoutSecs,
  runTokenJwt: wire.runTokenJwt,
  hmacSignature: wire.hmacSignature,
  hmacTimestamp: wire.hmacTimestamp,
  metadata: { ...wire.metadata },
});

const fromWireCancelTask = (wire: WireCancelTask): CancelTask => ({
  runId: wire.runId,
  reason: wire.reason,
});

const fromWireAcknowledged = (wire: WireAcknowledged): Acknowledged => ({
  id: wire.id,
});

/**
 * Maps a wire-format {@link WireServerMessage} into the SDK
 * {@link ServerMessage} discriminated union. Returns `undefined` when
 * the wire payload is missing — callers should treat that as a no-op
 * (proto3 oneof can be unset).
 */
export const fromWireServerMessage = (
  wire: WireServerMessage
): ServerMessage | undefined => {
  const payload = wire.payload;
  switch (payload.case) {
    case "taskAssignment":
      return {
        kind: "task_assignment",
        value: fromWireTaskAssignment(payload.value),
      };
    case "cancelTask":
      return {
        kind: "cancel_task",
        value: fromWireCancelTask(payload.value),
      };
    case "ack":
      return {
        kind: "ack",
        value: fromWireAcknowledged(payload.value),
      };
    default:
      return;
  }
};

/**
 * Inverse of {@link toWireWorkerMessage} — used by the in-memory test
 * harness in {@link test/worker-codec.test.ts} to round-trip and by
 * a fake server to inspect what the SDK pushed.
 *
 * Returns `undefined` for unset oneof or unrecognised tag values
 * (e.g. an enum-style status that the SDK can't represent yet).
 */
export const fromWireWorkerMessage = (
  wire: WireWorkerMessage
): WorkerMessage | undefined => {
  const payload = wire.payload;
  switch (payload.case) {
    case "registration": {
      const v = payload.value;
      const inFlight: InFlightTask[] = [];
      for (const t of v.inFlightTasks) {
        const status = inFlightStatusFromWire(t.status);
        if (status === undefined) {
          continue;
        }
        inFlight.push({
          runId: t.runId,
          status,
          errorMessage: t.errorMessage === "" ? undefined : t.errorMessage,
          outputJson: t.outputJson.length === 0 ? undefined : t.outputJson,
        });
      }
      return {
        kind: "registration",
        value: {
          workerId: v.workerId,
          name: v.name,
          queues: [...v.queues],
          jobSlugs: [...v.jobSlugs],
          sdkVersion: v.sdkVersion,
          sdkLanguage: v.sdkLanguage,
          hostname: v.hostname,
          slotsTotal: v.slotsTotal,
          slotsAvailable: v.slotsAvailable,
          inFlightTasks: inFlight,
          metadata: { ...v.metadata },
        },
      };
    }
    case "heartbeat":
      return {
        kind: "heartbeat",
        value: {
          slotsAvailable: payload.value.slotsAvailable,
          timestampUnix: Number(payload.value.timestampUnix),
        },
      };
    case "taskResult": {
      const status = taskStatusFromWire(payload.value.status);
      if (status === undefined) {
        return;
      }
      return {
        kind: "task_result",
        value: {
          runId: payload.value.runId,
          status,
          outputJson:
            payload.value.outputJson.length === 0
              ? undefined
              : payload.value.outputJson,
          errorMessage:
            payload.value.errorMessage === ""
              ? undefined
              : payload.value.errorMessage,
          durationMs: Number(payload.value.durationMs),
        },
      };
    }
    case "logLine":
      return {
        kind: "log_line",
        value: {
          runId: payload.value.runId,
          level: payload.value.level,
          message: payload.value.message,
          timestampUnixMs: Number(payload.value.timestampUnixMs),
        },
      };
    case "ack":
      return {
        kind: "ack",
        value: { id: payload.value.id },
      };
    default:
      return;
  }
};

export {
  CancelTaskSchema,
  ServerMessageSchema,
  TaskAssignmentSchema,
  WorkerMessageSchema,
} from "../_generated/worker/v1/worker_pb";
