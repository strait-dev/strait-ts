/**
 * The gateway of a test worker, in memory: it takes the registration, sends each call when the worker has a slot for
 * it, and keeps the calls over a lost connection, as the gateway of Strait does.
 *
 * @module
 * @internal
 */
import type { MessageInitShape } from "@bufbuild/protobuf";
import { create } from "@bufbuild/protobuf";
import type { Cause } from "effect";
import { Deferred, Effect, Layer, Queue, Stream } from "effect";
import type {
  InFlightTask,
  ServerMessage,
  TaskAssignment,
  TaskResult,
  WorkerMessage,
  WorkerRegistration,
} from "../worker/_generated/worker/v1/worker_pb";
import {
  ServerMessageSchema,
  TaskResultSchema,
} from "../worker/_generated/worker/v1/worker_pb";
import { GatewayClosed, GatewayLink } from "../worker/link";
import { PROTOCOL_VERSION } from "../worker/protocol";
import { TestEngineErrorClass } from "./errors";

type Outbox = Queue.Queue<ServerMessage, GatewayClosed | Cause.Done>;

/** One stream of the worker. */
interface Line {
  draining: boolean;
  readonly outbox: Outbox;
  registered: boolean;
}

interface OpenCall {
  readonly assignment: TaskAssignment;
  readonly result: Deferred.Deferred<TaskResult, TestEngineErrorClass>;
  /** True once a stream carried it to the worker. */
  sent: boolean;
}

/** What a test does with the gateway. */
export interface TestGateway {
  /** Sends a call to the worker and gives its result. When it is interrupted, the call is canceled. */
  readonly call: (
    assignment: TaskAssignment
  ) => Effect.Effect<TaskResult, TestEngineErrorClass>;
  /** Breaks the connection, and ends when the worker is registered again. */
  readonly drop: Effect.Effect<void, TestEngineErrorClass>;
  /** Ends every call that is open: the worker stopped. */
  readonly end: Effect.Effect<void>;
  readonly link: Layer.Layer<GatewayLink>;
}

const stopped = (what: string) =>
  new TestEngineErrorClass({
    code: "strait.test_worker_stopped",
    message: `The test worker stopped ${what}. Await the calls before drain() or stop(), or raise drainTimeout.`,
  });

const lost = GatewayClosed.make({
  status: "unavailable",
  message: "the test dropped the connection",
  code: 0,
  field: "",
  retryAfterMs: 0,
  minimumVersion: "",
  maximumVersion: "",
});

/** A call that ended while the worker had no connection, as its next registration reports it. */
const resultOf = (task: InFlightTask): TaskResult =>
  create(TaskResultSchema, {
    runId: task.runId,
    status: task.status === "completed" ? "success" : "failed",
    outputJson: task.outputJson,
    errorMessage: task.errorMessage,
    durationMs: task.durationMs,
    assignmentId: task.assignmentId,
    attempt: task.attempt,
    failureReason: task.failureReason,
    claimGeneration: task.claimGeneration,
    ...(task.outputRef === undefined ? {} : { outputRef: task.outputRef }),
    ...(task.declaredError === undefined
      ? {}
      : { declaredError: task.declaredError }),
  });

/** A gateway for one worker with this many slots. */
export const makeTestGateway = (slots: number): TestGateway => {
  const calls = new Map<string, OpenCall>();
  const waiting = new Set<Deferred.Deferred<void, TestEngineErrorClass>>();
  let line: Line | undefined;
  let ended = false;

  const send = (
    to: Line,
    payload: NonNullable<
      MessageInitShape<typeof ServerMessageSchema>["payload"]
    >
  ) =>
    Queue.offerUnsafe(
      to.outbox,
      create(ServerMessageSchema, { payload } as MessageInitShape<
        typeof ServerMessageSchema
      >)
    );

  /** Sends the calls that wait, while the worker has a slot. */
  const dispatch = () => {
    if (line === undefined || !line.registered || line.draining) {
      return;
    }
    let free = slots - [...calls.values()].filter(({ sent }) => sent).length;
    for (const call of calls.values()) {
      if (free <= 0) {
        return;
      }
      if (!call.sent) {
        free -= 1;
        call.sent = true;
        send(line, { case: "taskAssignment", value: call.assignment });
      }
    }
  };

  const settle = (result: TaskResult) =>
    Effect.suspend(() => {
      const call = calls.get(result.assignmentId);
      if (call === undefined) {
        return Effect.void;
      }
      calls.delete(result.assignmentId);
      dispatch();
      return Effect.asVoid(Deferred.succeed(call.result, result));
    });

  const cancel = (to: Line, runId: string, assignmentId: string) =>
    send(to, {
      case: "cancelTask",
      value: { runId, assignmentId, reason: "canceled" },
    });

  const register = Effect.fn("register")(function* (
    on: Line,
    { inFlightTasks, workerId }: WorkerRegistration
  ) {
    on.registered = true;
    send(on, { case: "ack", value: { id: workerId } });
    send(on, {
      case: "connected",
      value: { protocolVersion: PROTOCOL_VERSION },
    });
    const reported = new Set(inFlightTasks.map((task) => task.assignmentId));
    for (const [id, call] of calls) {
      // A call that the lost connection never brought to the worker goes to it again.
      call.sent = reported.has(id);
    }
    for (const task of inFlightTasks) {
      if (task.status !== "running") {
        yield* settle(resultOf(task));
      } else if (!calls.has(task.assignmentId)) {
        cancel(on, task.runId, task.assignmentId);
      }
    }
    dispatch();
    for (const waiter of waiting) {
      yield* Deferred.succeed(waiter, undefined);
    }
    waiting.clear();
  });

  const receive = (on: Line, { payload }: WorkerMessage): Effect.Effect<void> =>
    Effect.suspend(() => {
      if (line !== on) {
        return Effect.void;
      }
      switch (payload.case) {
        case "registration":
          return register(on, payload.value);
        case "taskResult":
          return settle(payload.value);
        case "drain":
          on.draining = true;
          send(on, { case: "drainConfirmed", value: {} });
          return Effect.void;
        default:
          return Effect.void;
      }
    });

  const open = Effect.gen(function* () {
    const on: Line = {
      outbox: yield* Queue.unbounded<
        ServerMessage,
        GatewayClosed | Cause.Done
      >(),
      registered: false,
      draining: false,
    };
    line = on;
    return {
      send: (message: WorkerMessage) => receive(on, message),
      close: Effect.asVoid(Queue.end(on.outbox)),
      messages: Stream.fromQueue(on.outbox),
    };
  });

  return {
    link: Layer.succeed(GatewayLink, { open }),
    call: (assignment) =>
      Effect.gen(function* () {
        if (ended) {
          return yield* stopped("before this call");
        }
        const result = yield* Deferred.make<TaskResult, TestEngineErrorClass>();
        const { assignmentId, runId } = assignment;
        const call: OpenCall = { assignment, result, sent: false };
        calls.set(assignmentId, call);
        dispatch();
        return yield* Deferred.await(result).pipe(
          Effect.onInterrupt(() =>
            Effect.sync(() => {
              calls.delete(assignmentId);
              if (call.sent && line?.registered) {
                cancel(line, runId, assignmentId);
              }
              dispatch();
            })
          )
        );
      }),
    drop: Effect.gen(function* () {
      if (ended) {
        return yield* stopped("before its connection was dropped");
      }
      const again = yield* Deferred.make<void, TestEngineErrorClass>();
      waiting.add(again);
      const dropped = line;
      line = undefined;
      if (dropped !== undefined) {
        yield* Queue.fail(dropped.outbox, lost);
      }
      yield* Deferred.await(again);
    }),
    end: Effect.gen(function* () {
      ended = true;
      for (const { result } of calls.values()) {
        yield* Deferred.fail(result, stopped("before this call ended"));
      }
      for (const waiter of waiting) {
        yield* Deferred.fail(waiter, stopped("before it was connected again"));
      }
      calls.clear();
      waiting.clear();
    }),
  };
};
