/**
 * The worker core on Effect: one stream at a time to a gateway, through {@link GatewayLink}.
 *
 * A stream registers (protocol version, jobs, workflows, the calls of an earlier stream), waits for
 * `connected`, then sends credits and the tool catalog, sends heartbeats, refreshes the connection
 * token, runs the calls it gets and answers each with a `task_result`. Calls belong to the worker,
 * not to a stream: a call that runs while the stream drops goes on, and the next registration
 * reports it as running, or with its result once it ended. A refusal that connecting again cannot fix
 * (a bad key, a protocol version the gateway refuses, a worker id in use) stops the worker with a
 * typed {@link WorkerError}; every other end of a stream reconnects with jittered backoff.
 *
 * @module
 */
import type { MessageInitShape } from "@bufbuild/protobuf";
import { create } from "@bufbuild/protobuf";
import { timestampFromMs } from "@bufbuild/protobuf/wkt";
import type { Scope } from "effect";
import {
  Clock,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  FiberHandle,
  FiberMap,
  Option,
  Random,
  Result,
  Schedule,
  Schema,
  Semaphore,
  Stream,
} from "effect";
import type { Mac } from "effect/crypto";
import { RunningCode } from "../running-code";
import type {
  ErrorDetail,
  InFlightTask,
  ServerMessage,
  StepSaveReply,
  TaskAssignment,
  TaskResult,
  WorkerMessage,
} from "./_generated/worker/v1/worker_pb";
import {
  AcknowledgedSchema,
  CreditsSchema,
  DrainRequestSchema,
  ErrorCode,
  HeartbeatSchema,
  InFlightTaskSchema,
  StepSaveSchema,
  TaskResultSchema,
  TokenRefreshSchema,
  ToolCatalogSchema,
  WorkerMessageSchema,
  WorkerRegistrationSchema,
} from "./_generated/worker/v1/worker_pb";
import type { JobCallDeps, TaskResultInit } from "./call";
import { runJobCall } from "./call";
import { describe, stopError, WorkerError } from "./errors";
import type { GatewayStream } from "./link";
import { GatewayClosed, GatewayLink } from "./link";
import { Limits, PROTOCOL_VERSION, ruleOf, SDK_LANGUAGE } from "./protocol";
import type { WorkerValues } from "./values";
import type {
  StepSaveInit,
  WorkflowAnswer,
  WorkflowCallScope,
} from "./workflow";
import { WorkflowCalls } from "./workflow";

/**
 * The reconnect curve: exponential from `initialDelayMs` to `maxDelayMs`, with symmetric jitter.
 *
 * @example
 * ```ts
 * import { createWorker, type ReconnectConfig } from "@strait/ts/worker";
 *
 * const reconnect: ReconnectConfig = { initialDelayMs: 500, maxDelayMs: 60_000, jitter: 0.25, maxAttempts: 20 };
 * const worker = createWorker({ jobs: [], reconnect });
 * ```
 */
export interface ReconnectConfig {
  readonly initialDelayMs: number;
  /** 0.25 spreads each delay by up to 25% both ways. */
  readonly jitter: number;
  /** Stop with `reconnects_exhausted` after this many failed streams in a row; none means never. */
  readonly maxAttempts: number | undefined;
  readonly maxDelayMs: number;
}

/** The default reconnect curve: 250 ms, 500 ms, 1 s, ... up to 30 s, jitter 25%. */
export const DEFAULT_RECONNECT: ReconnectConfig = {
  initialDelayMs: 250,
  maxDelayMs: 30_000,
  jitter: 0.25,
  maxAttempts: undefined,
};

/** The delay before reconnect attempt `attempt` (0 first), for a random value in [0, 1). */
export const reconnectDelayMs = (
  attempt: number,
  config: ReconnectConfig,
  random: number
): number => {
  const raw = config.initialDelayMs * 2 ** Math.max(0, attempt);
  const capped = Math.min(raw, config.maxDelayMs);
  const offset = (random * 2 - 1) * capped * config.jitter;
  return Math.max(0, Math.round(capped + offset));
};

/**
 * The wait after the gateway asked for `retryAfterMs`: never less than it asked, plus up to `jitter` of it, so workers
 * refused at once do not all come back at once. `random` is in [0, 1): with a jitter of 0.25, a 10 s wait is 10 to
 * 12.5 s.
 *
 * @internal
 */
export const retryAfterDelayMs = (
  retryAfterMs: number,
  jitter: number,
  random: number
): number => Math.round(retryAfterMs + random * retryAfterMs * jitter);

/**
 * Something the person who runs the worker should know; the worker goes on.
 *
 * @example
 * ```ts
 * import { createWorker, type WorkerNotice } from "@strait/ts/worker";
 *
 * const onNotice = (notice: WorkerNotice) => console.warn(notice.kind, notice.message);
 * const worker = createWorker({ jobs: [], onNotice });
 * ```
 */
export interface WorkerNotice {
  /** The error code of a refusal, such as `invalid_message`. */
  readonly code?: string | undefined;
  readonly kind: "upgrade" | "refused" | "workflow_refused";
  readonly message: string;
}

/** Everything the worker core needs; the Promise API fills it from options and the environment. */
export interface WorkerConfig {
  /** The code version the worker registers with; `""` lets the workflow module give one. */
  readonly codeVersion: string;
  /** The code version when neither `codeVersion` nor the workflow module gives one: the hash of the definitions. */
  readonly definitionsVersion?: string | undefined;
  /** How long `drain` waits for calls before it stops them. */
  readonly drainTimeoutMs: number;
  readonly heartbeatIntervalMs: number;
  readonly hostname: string;
  readonly jobs: JobCallDeps["jobs"];
  readonly metadata: Readonly<Record<string, string>>;
  readonly name: string;
  /** Told when the gateway asks for an upgrade or refuses a message. */
  readonly onNotice: (notice: WorkerNotice) => void;
  readonly queues: readonly string[];
  readonly reconnect: ReconnectConfig;
  readonly runContext: JobCallDeps["runContext"];
  readonly sdkVersion: string;
  readonly secrets: JobCallDeps["secrets"];
  /** How many calls the worker runs at once; sent as `slots_total` and as `credits`. */
  readonly slots: number;
  /** The tool catalog, sent after `connected`. */
  readonly toolCatalog?: MessageInitShape<typeof ToolCatalogSchema> | undefined;
  /** The typed tools the catalog lists, by name. */
  readonly tools: JobCallDeps["tools"];
  readonly workerId: string;
}

/** A running worker. */
export interface WorkerRuntime {
  /** Succeeds when the worker drained; fails with the error that stopped it. */
  readonly done: Effect.Effect<void, WorkerError>;
  /** Asks the gateway for no new calls, waits for the calls to end, and stops the worker. */
  readonly drain: Effect.Effect<void, WorkerError>;
  /** Succeeds once the first stream is registered; fails if the worker stops before. */
  readonly registered: Effect.Effect<void, WorkerError>;
}

/** How long answers sent on an open stream are kept, to report them again after a drop. */
const ANSWER_RETENTION_MS = 60_000;
/** The most calls one registration reports (`maxInFlightTasks` of the gateway). */
const MAX_REPORTED_CALLS = 256;
/** How long the worker waits for the gateway to end a stream it closed. */
const CLOSE_GRACE_MS = 5000;
const POLL = Schedule.spaced(Duration.millis(10));

/** A stream that must be replaced: wait `delayMs` (or back off) and connect again. */
class Reconnect extends Schema.TaggedError<
  Reconnect,
  { readonly brand: unique symbol }
>()("Reconnect", {
  delayMs: Schema.optional(Schema.Finite),
  immediate: Schema.Boolean,
}) {}

interface Call {
  answer: TaskResult | undefined;
  readonly assignment: TaskAssignment;
  sentAtMs: number;
  /** The stream the answer was sent on, and when; unset when it waits to be sent. */
  sentOn: number | undefined;
}

interface PendingSave {
  readonly assignmentId: string;
  readonly message: WorkerMessage;
  readonly reply: Deferred.Deferred<StepSaveReply>;
}

interface Session {
  closing: boolean;
  drainConfirmed: boolean;
  drainSent: boolean;
  readonly gen: number;
  registered: boolean;
  serverDraining: boolean;
  readonly stream: GatewayStream;
}

type Payload = WorkerMessage["payload"];

const message = (payload: Payload): WorkerMessage =>
  create(WorkerMessageSchema, { payload });

const isGatewayClosed = Schema.is(GatewayClosed);
const isWorkerError = Schema.is(WorkerError);

/** What a closed stream or a refusal means for the worker. */
const classify = (
  closed: Pick<
    GatewayClosed,
    | "code"
    | "status"
    | "message"
    | "retryAfterMs"
    | "minimumVersion"
    | "maximumVersion"
  >
): WorkerError | Reconnect => {
  const code = closed.code as ErrorCode;
  if (code === ErrorCode.UNSPECIFIED) {
    if (
      closed.status === "unauthenticated" ||
      closed.status === "permission_denied"
    ) {
      return stopError(ruleOf(ErrorCode.AUTH_FAILED), {
        message: closed.message,
        minimumVersion: "",
        maximumVersion: "",
      });
    }
    return Reconnect.make({ immediate: false });
  }
  const rule = ruleOf(code);
  switch (rule.action) {
    case "stop":
      return stopError(rule, closed);
    case "stop_unless_retry_after":
      return closed.retryAfterMs > 0
        ? Reconnect.make({ delayMs: closed.retryAfterMs, immediate: false })
        : stopError(rule, closed);
    default:
      return closed.retryAfterMs > 0
        ? Reconnect.make({ delayMs: closed.retryAfterMs, immediate: false })
        : Reconnect.make({ immediate: false });
  }
};

const outputFields = (
  output: WorkflowAnswer["output"]
): Pick<TaskResultInit, "outputJson" | "outputRef"> => {
  if (output === undefined) {
    return {};
  }
  return "inline" in output
    ? { outputJson: output.inline }
    : { outputRef: output.ref };
};

/**
 * What the registration reports of one call: a running call with its claim, or an answer not yet
 * sent, which this registration delivers (so it marks the answer sent on `gen`).
 */
const inFlightOf = (call: Call, gen: number): InFlightTask | undefined => {
  const { assignment, answer } = call;
  if (answer === undefined) {
    return create(InFlightTaskSchema, {
      runId: assignment.runId,
      status: "running",
      assignmentId: assignment.assignmentId,
      attempt: assignment.attempt,
      claimGeneration: assignment.claimGeneration,
    });
  }
  if (call.sentOn !== undefined) {
    return undefined;
  }
  call.sentOn = gen;
  return create(InFlightTaskSchema, {
    runId: answer.runId,
    status: answer.status === "success" ? "completed" : "failed",
    errorMessage: answer.errorMessage,
    outputJson: answer.outputJson,
    assignmentId: answer.assignmentId,
    attempt: answer.attempt,
    failureReason: answer.failureReason,
    claimGeneration: answer.claimGeneration,
    durationMs: answer.durationMs,
    ...(answer.outputRef ? { outputRef: answer.outputRef } : {}),
    ...(answer.declaredError ? { declaredError: answer.declaredError } : {}),
    ...(answer.workflowOutcome
      ? { workflowOutcome: answer.workflowOutcome }
      : {}),
  });
};

/**
 * Starts a worker in the current scope. Closing the scope stops it at once; {@link WorkerRuntime.drain}
 * stops it gracefully.
 *
 * @example
 * ```ts
 * import { Effect } from "effect"
 * import { makeWorker, type WorkerConfig } from "@strait/ts/effect"
 *
 * declare const config: WorkerConfig
 * const program = Effect.scoped(
 *   Effect.gen(function* () {
 *     const worker = yield* makeWorker(config)
 *     yield* worker.registered
 *     yield* worker.done
 *   }),
 * )
 * ```
 */
export const makeWorker = Effect.fn("makeWorker")(function* (
  config: WorkerConfig
): Effect.fn.Return<
  WorkerRuntime,
  never,
  GatewayLink | WorkerValues | WorkflowCalls | Mac.Mac | Scope.Scope
> {
  const link = yield* GatewayLink;
  const workflows = yield* WorkflowCalls;
  const callFibers = yield* FiberMap.make<string>();
  const permits = yield* Semaphore.make(config.slots);
  const registered = yield* Deferred.make<void, WorkerError>();
  const drainRequested = yield* Deferred.make<void>();
  const services = yield* Effect.context<WorkerValues | Mac.Mac>();
  const workerScope = yield* Effect.scope;

  const calls = new Map<string, Call>();
  const saves = new Map<string, PendingSave>();
  let running = 0;
  // Slots of canceled calls whose code has not returned yet. No drain waits for them.
  let held = 0;
  let current: Session | undefined;
  let gen = 0;
  let lastRegisteredGen = 0;

  const deps: JobCallDeps = {
    jobs: config.jobs,
    tools: config.tools,
    secrets: config.secrets,
    runContext: config.runContext,
  };

  const send = (session: Session, payload: Payload) =>
    session.stream.send(message(payload));

  const isDraining = Deferred.isDone(drainRequested);

  // Answers

  const sendAnswer = Effect.fn("sendAnswer")(function* (
    session: Session,
    call: Call
  ) {
    if (call.answer === undefined) {
      return;
    }
    call.sentOn = session.gen;
    call.sentAtMs = yield* Clock.currentTimeMillis;
    yield* send(session, { case: "taskResult", value: call.answer });
  });

  const deliver = Effect.fn("deliver")(function* (
    assignmentId: string,
    answer: TaskResultInit
  ) {
    const call = calls.get(assignmentId);
    if (call === undefined) {
      return;
    }
    call.answer = create(TaskResultSchema, answer);
    const live = current;
    if (live?.registered) {
      yield* sendAnswer(live, call);
    }
  });

  /** Forgets answers the gateway has: those of a stream that ended `OK`, and old ones. */
  const settleAnswers = (endedGen: number, stored: boolean, nowMs: number) => {
    for (const [id, call] of calls) {
      if (call.answer === undefined || call.sentOn === undefined) {
        continue;
      }
      if (call.sentOn === endedGen && stored) {
        calls.delete(id);
      } else if (call.sentOn === endedGen) {
        call.sentOn = undefined;
      } else if (nowMs - call.sentAtMs > ANSWER_RETENTION_MS) {
        calls.delete(id);
      }
    }
  };

  const unansweredWork = (): boolean => {
    for (const call of calls.values()) {
      if (call.answer === undefined || call.sentOn === undefined) {
        return true;
      }
    }
    return false;
  };

  // Calls

  const workflowScope = (
    assignment: TaskAssignment
  ): WorkflowCallScope | undefined => {
    const call = assignment.workflowCall;
    if (call === undefined) {
      return;
    }
    return {
      assignment,
      call,
      save: (save: StepSaveInit) =>
        Effect.gen(function* () {
          const key = `${assignment.assignmentId}:${save.saveId}`;
          const existing = saves.get(key);
          if (existing !== undefined) {
            return yield* Deferred.await(existing.reply);
          }
          const reply = yield* Deferred.make<StepSaveReply>();
          const pending: PendingSave = {
            assignmentId: assignment.assignmentId,
            message: message({
              case: "stepSave",
              value: create(StepSaveSchema, {
                ...save,
                runId: assignment.runId,
                assignmentId: assignment.assignmentId,
                claimGeneration: assignment.claimGeneration,
              }),
            }),
            reply,
          };
          saves.set(key, pending);
          const live = current;
          if (live?.registered) {
            yield* live.stream.send(pending.message);
          }
          return yield* Deferred.await(reply).pipe(
            Effect.ensuring(Effect.sync(() => saves.delete(key)))
          );
        }),
    };
  };

  /** The code version this worker runs: the configured one, else the one of its workflows, else the hash. */
  const runningVersion =
    [config.codeVersion, workflows.codeVersion, config.definitionsVersion].find(
      (version) => version !== undefined && version !== ""
    ) ?? "";

  /**
   * A call for a code version this worker does not run is answered `version_gone` with the version it runs, and
   * no workflow code runs: Strait moves the run on or holds it, as the workflow's `version_gone_policy` says.
   */
  const versionGone = (
    scope: WorkflowCallScope
  ): Option.Option<WorkflowAnswer> =>
    runningVersion === "" ||
    scope.call.codeVersion === "" ||
    scope.call.codeVersion === runningVersion
      ? Option.none()
      : Option.some({
          outcome: { outcome: "version_gone", codeVersion: runningVersion },
        });

  const runWorkflowCall = Effect.fn("runWorkflowCall")(function* (
    scope: WorkflowCallScope
  ) {
    const startedMs = yield* Clock.currentTimeMillis;
    const answer = yield* versionGone(scope).pipe(
      Option.match({
        onNone: () => workflows.run(scope),
        onSome: Effect.succeed,
      })
    );
    const endedMs = yield* Clock.currentTimeMillis;
    const { outcome, output } = answer;
    if (outcome.outcome === "failed" && outcome.error?.message) {
      config.onNotice({
        kind: "workflow_refused",
        message: outcome.error.message,
      });
    }
    const result: TaskResultInit = {
      runId: scope.assignment.runId,
      assignmentId: scope.assignment.assignmentId,
      attempt: scope.assignment.attempt,
      claimGeneration: scope.assignment.claimGeneration,
      durationMs: BigInt(Math.max(0, endedMs - startedMs)),
      status: outcome.outcome === "failed" ? "failed" : "success",
      workflowOutcome: outcome,
      ...outputFields(output),
    };
    return result;
  });

  /**
   * Runs a call in a slot. A canceled call is over at once, but its slot is free only when its code has returned:
   * code that does not follow its signal goes on, and must not run next to more calls than `slots`.
   */
  const inSlot = <A, E, R>(work: Effect.Effect<A, E, R>) =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        yield* restore(permits.take(1));
        running += 1;
        const code = new Set<Promise<unknown>>();
        const track = (promise: Promise<unknown>) => {
          code.add(promise);
          const ended = () => {
            code.delete(promise);
          };
          promise.then(ended, ended);
        };
        const exit = yield* restore(
          work.pipe(Effect.provideService(RunningCode, { track }))
        ).pipe(Effect.exit);
        running -= 1;
        if (Exit.isFailure(exit) && code.size > 0) {
          held += 1;
          yield* Effect.promise(() => Promise.allSettled(code)).pipe(
            Effect.andThen(
              Effect.suspend(() => {
                held -= 1;
                return permits.release(1);
              })
            ),
            Effect.forkIn(workerScope)
          );
        } else {
          yield* permits.release(1);
        }
        return yield* exit;
      })
    );

  const startCall = Effect.fn("startCall")(function* (
    session: Session,
    assignment: TaskAssignment
  ) {
    yield* send(session, {
      case: "ack",
      value: create(AcknowledgedSchema, {
        id: assignment.runId,
        assignmentId: assignment.assignmentId,
      }),
    });
    if (calls.has(assignment.assignmentId)) {
      // The gateway sent a call again that this worker holds: its answer follows.
      return;
    }
    calls.set(assignment.assignmentId, {
      assignment,
      answer: undefined,
      sentOn: undefined,
      sentAtMs: 0,
    });
    const scope = workflowScope(assignment);
    const work =
      scope === undefined
        ? runJobCall(assignment, deps)
        : runWorkflowCall(scope);
    const call = inSlot(work).pipe(
      Effect.flatMap((answer) => deliver(assignment.assignmentId, answer)),
      Effect.onInterrupt(() =>
        Effect.sync(() => calls.delete(assignment.assignmentId))
      ),
      Effect.withSpan("strait.worker.call", {
        attributes: {
          "strait.run_id": assignment.runId,
          "strait.assignment_id": assignment.assignmentId,
          "strait.job_slug": assignment.jobSlug,
        },
      }),
      Effect.provide(services)
    );
    yield* FiberMap.run(callFibers, assignment.assignmentId, call, {
      onlyIfMissing: true,
    });
  });

  const dropCall = Effect.fn("dropCall")(function* (assignmentId: string) {
    calls.delete(assignmentId);
    yield* FiberMap.remove(callFibers, assignmentId);
  });

  const cancelCalls = Effect.fn("cancelCalls")(function* (
    runId: string,
    assignmentId: string
  ) {
    const ids =
      assignmentId === ""
        ? [...calls.values()]
            .filter((call) => call.assignment.runId === runId)
            .map((call) => call.assignment.assignmentId)
        : [assignmentId];
    for (const id of ids) {
      yield* dropCall(id);
    }
  });

  // One stream

  const registration = (session: Session) => {
    const inFlight: InFlightTask[] = [];
    for (const call of calls.values()) {
      if (inFlight.length >= MAX_REPORTED_CALLS) {
        break;
      }
      const task = inFlightOf(call, session.gen);
      if (task !== undefined) {
        inFlight.push(task);
      }
    }
    return message({
      case: "registration",
      value: create(WorkerRegistrationSchema, {
        workerId: config.workerId,
        name: config.name,
        queues: [...config.queues],
        jobSlugs: [...config.jobs.keys()],
        sdkVersion: config.sdkVersion,
        sdkLanguage: SDK_LANGUAGE,
        hostname: config.hostname,
        slotsTotal: config.slots,
        // Without the held slots: the gateway gives a slot back when a call it knows ends, and it knows none of these.
        slotsAvailable: Math.max(0, config.slots - running),
        inFlightTasks: inFlight,
        metadata: { ...config.metadata },
        protocolVersion: PROTOCOL_VERSION,
        workflows: [...workflows.definitions],
        codeVersion: runningVersion,
      }),
    });
  };

  const heartbeat = Effect.fn("heartbeat")(function* (session: Session) {
    const now = yield* Clock.currentTimeMillis;
    yield* send(session, {
      case: "heartbeat",
      value: create(HeartbeatSchema, {
        slotsAvailable: Math.max(0, config.slots - running - held),
        sentAt: timestampFromMs(now),
      }),
    });
  });

  const tokenRefresher = (session: Session, token: string, afterMs: bigint) =>
    Effect.sleep(Duration.millis(Number(afterMs))).pipe(
      Effect.andThen(
        send(session, {
          case: "tokenRefresh",
          value: create(TokenRefreshSchema, { token }),
        }).pipe(
          Effect.repeat(Schedule.spaced(Duration.millis(Limits.tokenRetryMs)))
        )
      )
    );

  /** Closes the worker's side once no call and no answer is left (a drain of either side). */
  const closeWhenIdle = Effect.fn("closeWhenIdle")(function* (
    session: Session,
    alsoWait: Effect.Effect<void>
  ) {
    yield* alsoWait;
    yield* Effect.sync(() => running === 0 && !unansweredWork()).pipe(
      Effect.repeat({ until: (idle) => idle, schedule: POLL })
    );
    session.closing = true;
    yield* session.stream.close;
  });

  const startDrain = Effect.fn("startDrain")(function* (
    session: Session,
    fibers: FiberHandle.FiberHandle
  ) {
    if (session.drainSent) {
      return;
    }
    session.drainSent = true;
    yield* send(session, {
      case: "drain",
      value: create(DrainRequestSchema, {
        reason: "the worker is shutting down",
      }),
    });
    const confirmed = Effect.sync(() => session.drainConfirmed).pipe(
      Effect.repeat({ until: (done) => done, schedule: POLL }),
      Effect.timeoutOrElse({
        duration: Duration.millis(Limits.drainConfirmMs),
        orElse: () => Effect.void,
      }),
      Effect.asVoid
    );
    yield* FiberHandle.run(fibers, closeWhenIdle(session, confirmed));
  });

  const onConnected = Effect.fn("onConnected")(function* (
    session: Session,
    connected: Extract<
      ServerMessage["payload"],
      { case: "connected" }
    >["value"],
    side: {
      readonly token: FiberHandle.FiberHandle;
      readonly closer: FiberHandle.FiberHandle;
    }
  ) {
    session.registered = true;
    lastRegisteredGen = session.gen;
    if (connected.upgradeNotice !== "") {
      config.onNotice({ kind: "upgrade", message: connected.upgradeNotice });
      yield* Effect.logWarning(`strait worker: ${connected.upgradeNotice}`);
    }
    yield* workflows.registered(connected.workflows);
    yield* send(session, {
      case: "credits",
      value: create(CreditsSchema, { total: config.slots }),
    });
    if (config.toolCatalog !== undefined) {
      yield* send(session, {
        case: "toolCatalog",
        value: create(ToolCatalogSchema, config.toolCatalog),
      });
    }
    for (const call of calls.values()) {
      if (call.answer !== undefined && call.sentOn === undefined) {
        yield* sendAnswer(session, call);
      }
    }
    for (const save of saves.values()) {
      yield* session.stream.send(save.message);
    }
    const token = connected.connectionToken;
    if (token !== undefined && token.token !== "") {
      yield* FiberHandle.run(
        side.token,
        tokenRefresher(session, token.token, token.refreshAfterMs)
      );
    }
    yield* Effect.forkScoped(
      heartbeat(session).pipe(
        Effect.repeat(
          Schedule.spaced(Duration.millis(config.heartbeatIntervalMs))
        ),
        Effect.delay(Duration.millis(config.heartbeatIntervalMs))
      )
    );
    yield* Deferred.succeed(registered, undefined);
    if (yield* isDraining) {
      yield* startDrain(session, side.closer);
    }
  });

  const onRefusal = Effect.fn("onRefusal")(function* (detail: ErrorDetail) {
    const rule = ruleOf(detail.code);
    switch (rule.action) {
      case "drop_call":
        if (detail.assignmentId !== "") {
          yield* dropCall(detail.assignmentId);
        }
        return;
      case "drop_message": {
        const call = calls.get(detail.assignmentId);
        if (call?.answer !== undefined) {
          calls.delete(detail.assignmentId);
        }
        config.onNotice({
          kind: "refused",
          code: rule.code,
          message: describe(
            `${rule.what}: ${detail.message}${detail.field === "" ? "" : ` (${detail.field})`}`,
            rule.fix,
            rule.code
          ),
        });
        return;
      }
      default:
        return yield* classify({
          code: detail.code,
          status: "",
          message: detail.message,
          retryAfterMs: Number(detail.retryAfterMs),
          minimumVersion: detail.minimumVersion,
          maximumVersion: detail.maximumVersion,
        });
    }
  });

  const handle = Effect.fn("handle")(function* (
    session: Session,
    incoming: ServerMessage,
    side: {
      readonly token: FiberHandle.FiberHandle;
      readonly closer: FiberHandle.FiberHandle;
    }
  ) {
    const { payload } = incoming;
    switch (payload.case) {
      case "connected":
        if (!session.registered) {
          yield* onConnected(session, payload.value, side);
        }
        return;
      case "taskAssignment":
        yield* startCall(session, payload.value);
        return;
      case "cancelTask":
        yield* cancelCalls(payload.value.runId, payload.value.assignmentId);
        return;
      case "connectionToken":
        if (payload.value.token !== "") {
          yield* FiberHandle.run(
            side.token,
            tokenRefresher(
              session,
              payload.value.token,
              payload.value.refreshAfterMs
            )
          );
        }
        return;
      case "drain":
        session.serverDraining = true;
        yield* FiberHandle.run(
          side.closer,
          closeWhenIdle(session, Effect.void)
        );
        return;
      case "drainConfirmed":
        session.drainConfirmed = true;
        return;
      case "error":
        yield* onRefusal(payload.value);
        return;
      case "stepSaveReply": {
        const reply = payload.value;
        const pending = saves.get(`${reply.assignmentId}:${reply.saveId}`);
        if (pending !== undefined) {
          yield* Deferred.succeed(pending.reply, reply);
        }
        return;
      }
      default:
        // An ack, or a case a newer gateway sends: ignored, as the protocol says.
        return;
    }
  });

  type SessionEnd = "closed" | "ended" | "server_drained";

  const runSession = Effect.fn("runSession")(function* () {
    gen += 1;
    const stream = yield* link.open;
    const state: Session = {
      gen,
      stream,
      registered: false,
      closing: false,
      serverDraining: false,
      drainConfirmed: false,
      drainSent: false,
    };
    current = state;
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        if (current === state) {
          current = undefined;
        }
      })
    );
    const side = {
      token: yield* FiberHandle.make(),
      closer: yield* FiberHandle.make(),
    };
    yield* stream.send(registration(state));
    // A drain asked while the stream runs.
    yield* Effect.forkScoped(
      Deferred.await(drainRequested).pipe(
        Effect.andThen(
          Effect.sync(() => state.registered).pipe(
            Effect.repeat({ until: (ok) => ok, schedule: POLL })
          )
        ),
        Effect.andThen(startDrain(state, side.closer))
      )
    );
    const closeTimeout = Effect.sync(() => state.closing).pipe(
      Effect.repeat({ until: (closing) => closing, schedule: POLL }),
      Effect.andThen(Effect.sleep(Duration.millis(CLOSE_GRACE_MS)))
    );
    yield* stream.messages.pipe(
      Stream.interruptWhen(closeTimeout),
      Stream.runForEach((incoming) => handle(state, incoming, side))
    );
    if (state.serverDraining) {
      return "server_drained" satisfies SessionEnd;
    }
    return (state.closing ? "closed" : "ended") satisfies SessionEnd;
  });

  /** Fails with `reconnects_exhausted` once `failures` reached `reconnect.maxAttempts`. */
  const checkAttempts = (
    failures: number
  ): Effect.Effect<void, WorkerError> => {
    const max = config.reconnect.maxAttempts;
    if (max === undefined || failures < max) {
      return Effect.void;
    }
    return Effect.fail(
      WorkerError.make({
        code: "reconnects_exhausted",
        message: describe(
          `The worker could not keep a stream to the gateway after ${failures} attempts`,
          "Check STRAIT_WORKER_ADDR and the network, or raise reconnect.maxAttempts",
          "reconnects_exhausted"
        ),
      })
    );
  };

  /** The wait before the next stream after `failure` (`undefined`: the backoff), or the stop it means. */
  const delayAfter = (
    failure: GatewayClosed | Reconnect | WorkerError
  ): Effect.Effect<number | undefined, WorkerError> => {
    const decision = isGatewayClosed(failure) ? classify(failure) : failure;
    return isWorkerError(decision)
      ? Effect.fail(decision)
      : Effect.succeed(decision.delayMs);
  };

  const loop = Effect.fn("loop")(function* () {
    let failures = 0;
    while (true) {
      const outcome = yield* Effect.result(Effect.scoped(runSession()));
      const now = yield* Clock.currentTimeMillis;
      if (lastRegisteredGen === gen) {
        failures = 0;
      }
      settleAnswers(gen, Result.isSuccess(outcome), now);
      if (Result.isSuccess(outcome) && outcome.success === "server_drained") {
        continue;
      }
      const delay = Result.isFailure(outcome)
        ? yield* delayAfter(outcome.failure)
        : undefined;
      if ((yield* isDraining) && running === 0 && !unansweredWork()) {
        return;
      }
      yield* checkAttempts(failures);
      const random = yield* Random.next;
      const wait =
        delay === undefined
          ? reconnectDelayMs(failures, config.reconnect, random)
          : retryAfterDelayMs(delay, config.reconnect.jitter, random);
      failures += 1;
      yield* Effect.sleep(Duration.millis(wait));
    }
  });

  /** Stops the calls that are still running when the drain timeout passes. */
  const stopLateCalls = Effect.sleep(
    Duration.millis(config.drainTimeoutMs)
  ).pipe(Effect.andThen(FiberMap.clear(callFibers)));

  const main = yield* Effect.forkScoped(
    loop().pipe(
      Effect.tapError((error) => Deferred.fail(registered, error)),
      Effect.ensuring(Deferred.succeed(registered, undefined)),
      Effect.asVoid
    )
  );

  return {
    registered: Deferred.await(registered),
    drain: Effect.gen(function* () {
      if (yield* Deferred.succeed(drainRequested, undefined)) {
        yield* Effect.forkIn(stopLateCalls, workerScope);
      }
      return yield* Fiber.join(main);
    }),
    done: Fiber.join(main),
  } satisfies WorkerRuntime;
});
