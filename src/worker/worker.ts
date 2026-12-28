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
  Fiber,
  FiberHandle,
  FiberMap,
  Logger,
  Option,
  Random,
  Redacted,
  Result,
  Schedule,
  Schema,
  Semaphore,
  Stream,
} from "effect";
import type { Mac } from "effect/crypto";
import { FailureReports, workflowReports } from "../log/failures";
import type { LoggerOption } from "../log/logger";
import { guarded, makeLog } from "../log/logger";
import { cutSecrets } from "../log/secrets";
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
  FailureReason,
  HeartbeatSchema,
  InFlightTaskSchema,
  StepSaveSchema,
  TaskAssignmentSchema,
  TaskResultSchema,
  TokenRefreshSchema,
  ToolCatalogSchema,
  WorkerMessageSchema,
  WorkerRegistrationSchema,
} from "./_generated/worker/v1/worker_pb";
import type { JobCallDeps, TaskResultInit } from "./call";
import { attemptOf, runJobCall } from "./call";
import { ConnectionLog } from "./connection-log";
import { describe, stopError, WorkerError } from "./errors";
import type { GatewayStream } from "./link";
import { GatewayClosed, GatewayLink } from "./link";
import { Limits, PROTOCOL_VERSION, ruleOf, SDK_LANGUAGE } from "./protocol";
import { closedReason } from "./reasons";
import type { SignedCallRefusal } from "./signed-call";
import { signedCalls } from "./signed-call";
import type { WorkerValues } from "./values";
import type {
  StepSaveInit,
  WorkflowAnswer,
  WorkflowCallScope,
} from "./workflow";
import { WorkflowCalls } from "./workflow";

/** The reconnect curve, in milliseconds: exponential from `initialDelayMs` to `maxDelayMs`, with symmetric jitter. */
export interface ReconnectCurve {
  readonly initialDelayMs: number;
  /** 0.25 spreads each delay by up to 25% both ways. */
  readonly jitter: number;
  /** Stop with `reconnects_exhausted` after this many failed streams in a row; none means never. */
  readonly maxAttempts: number | undefined;
  readonly maxDelayMs: number;
}

/** The default reconnect curve: 250 ms, 500 ms, 1 s, ... up to 30 s, jitter 25%. */
export const DEFAULT_RECONNECT: ReconnectCurve = {
  initialDelayMs: 250,
  maxDelayMs: 30_000,
  jitter: 0.25,
  maxAttempts: undefined,
};

/** The delay before reconnect attempt `attempt` (0 first), for a random value in [0, 1). */
export const reconnectDelayMs = (
  attempt: number,
  config: ReconnectCurve,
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
  /** The gateway, for the log lines of the connection. */
  readonly address?: string | undefined;
  /** The code version the worker registers with; `""` lets the workflow module give one. */
  readonly codeVersion: string;
  /** The code version when neither `codeVersion` nor the workflow module gives one: the hash of the definitions. */
  readonly definitionsVersion?: string | undefined;
  /** How long `drain` waits for calls before it stops them. */
  readonly drainTimeoutMs: number;
  readonly heartbeatIntervalMs: number;
  readonly hostname: string;
  readonly jobs: JobCallDeps["jobs"];
  /** Secrets that must not be in a log line or a notice, such as the API key. Those of `secrets` are known. */
  readonly knownSecrets?: readonly Redacted.Redacted<string>[] | undefined;
  /** Where the lines of the worker go. Default: the console, from level `info`. */
  readonly logger?: LoggerOption | undefined;
  readonly metadata: Readonly<Record<string, string>>;
  readonly name: string;
  /** Told when the gateway asks for an upgrade or refuses a message. */
  readonly onNotice: (notice: WorkerNotice) => void;
  readonly queues: readonly string[];
  readonly reconnect: ReconnectCurve;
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
  /** The signing secrets of workers: with one, only workflow calls that Strait signed run. Default: none. */
  readonly workerSecrets?: readonly Redacted.Redacted<string>[] | undefined;
}

/** A running worker. */
export interface WorkerRuntime {
  /** Succeeds when the worker drained; fails with the error that stopped it. */
  readonly done: Effect.Effect<void, WorkerError>;
  /** Asks the gateway for no new calls, waits for the calls to end, and stops the worker. */
  readonly drain: Effect.Effect<void, WorkerError>;
  /** Succeeds once the first stream is registered; fails if the worker stops or drains before. */
  readonly registered: Effect.Effect<void, WorkerError>;
}

/**
 * How long answers sent on an open stream are kept, to report them again after a drop. It is longer than a dead
 * connection goes unnoticed (`PING` of the link), so an answer that is forgotten has arrived.
 */
const ANSWER_RETENTION_MS = 60_000;
/** The most calls one registration reports (`maxInFlightTasks` of the gateway). */
const MAX_REPORTED_CALLS = 256;
/** How long the worker waits for the gateway to end a stream it closed. */
const CLOSE_GRACE_MS = 5000;
/** How long the gateway may take to answer a registration. */
const REGISTRATION_TIMEOUT_MS = 30_000;
/** How many connection tokens the worker keeps to cut them out of its log lines. */
const KNOWN_TOKENS = 8;
const POLL = Schedule.spaced(Duration.millis(10));

/** A stream that must be replaced: wait `delayMs` (or back off) and connect again. */
class Reconnect extends Schema.TaggedError<
  Reconnect,
  { readonly brand: unique symbol }
>()("Reconnect", {
  delayMs: Schema.optional(Schema.Finite),
  immediate: Schema.Boolean,
  reason: Schema.String,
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

/** What Effect's logger was given, as text. */
const textOfLog = (said: unknown): string =>
  (Array.isArray(said) ? said : [said]).map(String).join(" ");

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
    | "reason"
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
    return Reconnect.make({ immediate: false, reason: closedReason(closed) });
  }
  const rule = ruleOf(code);
  const reason = `${rule.what}${closed.message === "" ? "" : `: ${closed.message}`}`;
  switch (rule.action) {
    case "stop":
      return stopError(rule, closed);
    case "stop_unless_retry_after":
      return closed.retryAfterMs > 0
        ? Reconnect.make({
            delayMs: closed.retryAfterMs,
            immediate: false,
            reason,
          })
        : stopError(rule, closed);
    default:
      return closed.retryAfterMs > 0
        ? Reconnect.make({
            delayMs: closed.retryAfterMs,
            immediate: false,
            reason,
          })
        : Reconnect.make({ immediate: false, reason });
  }
};

/** What `start()` rejects with when the worker ended before it was ever connected. */
export const stoppedEarly = (lastReason?: string): WorkerError =>
  WorkerError.make({
    code: "worker_stopped",
    message: describe(
      `The worker was stopped before it was connected${lastReason === undefined ? "" : `. The last try failed: ${lastReason}`}`,
      "Call drain() or stop() after start() resolved, or handle this error when the process ends early",
      "worker_stopped"
    ),
  });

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
  // Slots of calls that are over and whose code has not returned yet. No drain waits for them.
  let held = 0;
  let current: Session | undefined;
  let gen = 0;
  let lastRegisteredGen = 0;
  let drainTimedOut = false;

  const tokens: string[] = [];
  const workerSecrets = config.workerSecrets ?? [];
  const readCall = signedCalls(workerSecrets);
  const configSecrets = [
    ...config.secrets,
    ...workerSecrets,
    ...(config.knownSecrets ?? []),
  ].map(Redacted.value);
  const knownSecrets = (): readonly string[] => [
    ...configSecrets,
    ...tokens,
    ...[...calls.values()].map((call) => call.assignment.runTokenJwt),
  ];
  const log = makeLog(config.logger, knownSecrets);
  const connection = new ConnectionLog(log, {
    address: config.address,
    queues: config.queues,
    jobs: config.jobs.size,
    workflows: workflows.definitions.length,
    tools: config.tools.size,
    slots: config.slots,
  });
  // What the workflow module logs through Effect goes where the other lines of the worker go.
  const forwarded: ReadonlySet<Logger.Logger<unknown, unknown>> = new Set([
    Logger.make(({ message: said }) => {
      log({ level: "warn", event: "notice", message: textOfLog(said) });
    }),
  ]);
  const rememberToken = (token: string) => {
    tokens.push(token);
    tokens.splice(0, tokens.length - KNOWN_TOKENS);
  };

  /** Gives a notice to the customer, without the secrets the worker knows. */
  const notify = (notice: WorkerNotice, secrets: readonly string[] = []) => {
    guarded(() =>
      config.onNotice({
        ...notice,
        message: cutSecrets(notice.message, [...knownSecrets(), ...secrets]),
      })
    );
  };
  const notifyAndLog = (notice: WorkerNotice) => {
    log({
      level: "warn",
      event: "notice",
      message: notice.message,
      code: notice.code,
    });
    notify(notice);
  };

  const deps: JobCallDeps = {
    jobs: config.jobs,
    tools: config.tools,
    secrets: config.secrets,
    runContext: config.runContext,
    knownSecrets,
    log,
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
    // The input and the journal are not needed any more, and they may be large.
    call.assignment.payloadJson = new Uint8Array();
    call.assignment.workflowCall = undefined;
    const live = current;
    if (live?.registered) {
      yield* sendAnswer(live, call);
    }
  });

  /** Forgets the answers that were sent so long ago that the gateway has them. */
  const forgetOldAnswers = (nowMs: number) => {
    for (const [id, call] of calls) {
      if (
        call.sentOn !== undefined &&
        nowMs - call.sentAtMs > ANSWER_RETENTION_MS
      ) {
        calls.delete(id);
      }
    }
  };

  /** What becomes of the answers when their stream ends: the gateway has them after `OK`, else they are sent again. */
  const settleAnswers = (endedGen: number, stored: boolean, nowMs: number) => {
    forgetOldAnswers(nowMs);
    for (const [id, call] of calls) {
      if (call.sentOn !== endedGen) {
        continue;
      }
      if (stored) {
        calls.delete(id);
      } else {
        call.sentOn = undefined;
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
    const reports = workflowReports(
      log,
      { ...attemptOf(scope.assignment, "workflow"), slug: scope.call.workflow },
      knownSecrets
    );
    const answer = yield* versionGone(scope).pipe(
      Option.match({
        onNone: () => workflows.run(scope),
        onSome: Effect.succeed,
      }),
      Effect.provideService(FailureReports, reports)
    );
    const endedMs = yield* Clock.currentTimeMillis;
    const { outcome, output } = answer;
    if (outcome.outcome === "failed" && outcome.error?.message) {
      reports.callRefused(outcome.error);
      // The secrets go before the values of the input, which may be a part of one.
      const secrets = [...knownSecrets(), scope.assignment.runTokenJwt];
      notify({
        kind: "workflow_refused",
        message: reports.cut(cutSecrets(outcome.error.message, secrets)),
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
   * Tells the gateway of the free slots at once when a held slot changes them, and not at the next heartbeat. The
   * gateway takes the messages in order and compares the number with the calls it knows, so this goes after the
   * answer of the call.
   */
  const tellSlots = Effect.suspend(() =>
    current?.registered ? heartbeat(current) : Effect.void
  );
  /** For a new stream, whose registration does not name the held slots. */
  const tellHeldSlots = Effect.suspend(() =>
    held > 0 ? tellSlots : Effect.void
  );

  /**
   * Runs a call in a slot. A call that is canceled or out of time is over at once, but its slot is free only when its
   * code has returned: code that does not follow its signal goes on, and must not run next to more calls than `slots`.
   * `onHeld` hears of a call that is over and keeps its slot.
   */
  const inSlot = <A, E, R>(work: Effect.Effect<A, E, R>, onHeld: () => void) =>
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
        if (code.size > 0) {
          held += 1;
          onHeld();
          yield* Effect.promise(() => Promise.allSettled(code)).pipe(
            Effect.andThen(
              Effect.suspend(() => {
                held -= 1;
                return permits.release(1);
              })
            ),
            Effect.andThen(tellSlots),
            Effect.forkIn(workerScope)
          );
        } else {
          yield* permits.release(1);
        }
        return yield* exit;
      })
    );

  /** Answers a workflow call that the worker does not run, by the ids beside its signed bytes. */
  const refuseCall = Effect.fn("refuseCall")(function* (
    { assignmentId, attempt, claimGeneration, runId }: TaskAssignment,
    refusal: SignedCallRefusal
  ) {
    const ids = { runId, assignmentId, attempt, claimGeneration };
    calls.set(assignmentId, {
      assignment: create(TaskAssignmentSchema, ids),
      answer: undefined,
      sentOn: undefined,
      sentAtMs: 0,
    });
    const { code, message: why } = refusal;
    log({
      level: "error",
      event: "attempt_failed",
      message: why,
      runId,
      attempt,
      code,
    });
    notify({ kind: "workflow_refused", code, message: why });
    yield* deliver(assignmentId, {
      ...ids,
      status: "failed",
      errorMessage: why,
      failureReason: FailureReason.JOB_ERROR,
    });
  });

  const startCall = Effect.fn("startCall")(function* (
    session: Session,
    received: TaskAssignment
  ) {
    yield* send(session, {
      case: "ack",
      value: create(AcknowledgedSchema, {
        id: received.runId,
        assignmentId: received.assignmentId,
      }),
    });
    if (calls.has(received.assignmentId)) {
      // The gateway sent a call again that this worker holds: its answer follows.
      return;
    }
    const read = yield* readCall(received).pipe(
      Effect.provide(services),
      Effect.result
    );
    if (Result.isFailure(read)) {
      yield* refuseCall(received, read.failure);
      return;
    }
    // Of a signed call, what the signature covers: from here on nothing beside it counts.
    const assignment = read.success;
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
    let holdsSlot = false;
    const call = inSlot(work, () => {
      holdsSlot = true;
    }).pipe(
      Effect.flatMap((answer) => deliver(assignment.assignmentId, answer)),
      Effect.andThen(
        Effect.suspend(() => (holdsSlot ? tellSlots : Effect.void))
      ),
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
    const before = held;
    calls.delete(assignmentId);
    yield* FiberMap.remove(callFibers, assignmentId);
    if (held > before) {
      yield* tellSlots;
    }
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
        // No slugs alone means every job of the queues. A call of a tool comes as a job, so a worker with tools
        // does not say that it has none.
        noJobs: config.jobs.size === 0 && config.tools.size === 0,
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
        readsSignedCalls: workerSecrets.length > 0,
      }),
    });
  };

  const heartbeat = Effect.fn("heartbeat")(function* (session: Session) {
    const now = yield* Clock.currentTimeMillis;
    forgetOldAnswers(now);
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

  const warnOfUnsignedCalls = () => {
    // A worker that checks its workflow calls and runs nothing else runs no call unchecked.
    const checksAll =
      workerSecrets.length > 0 && config.jobs.size + config.tools.size === 0;
    if (config.secrets.length === 0 && !checksAll) {
      log({
        level: "warn",
        event: "unsigned_calls",
        message:
          "The worker has no signing secret of jobs, so it runs calls whose signature nobody checked. Set STRAIT_SIGNING_SECRET, or pass signingSecret, to the signing secret of the endpoint",
      });
    }
  };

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
    connection.connected(yield* Clock.currentTimeMillis);
    if (!(yield* Deferred.isDone(registered))) {
      warnOfUnsignedCalls();
    }
    if (connected.upgradeNotice !== "") {
      notifyAndLog({ kind: "upgrade", message: connected.upgradeNotice });
    }
    yield* workflows
      .registered(connected.workflows)
      .pipe(Effect.provideService(Logger.CurrentLoggers, forwarded));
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
      rememberToken(token.token);
      yield* FiberHandle.run(
        side.token,
        tokenRefresher(session, token.token, token.refreshAfterMs)
      );
    }
    yield* tellHeldSlots;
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
        notifyAndLog({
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
          rememberToken(payload.value.token);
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
    const registrationTimeout = Effect.sleep(
      Duration.millis(REGISTRATION_TIMEOUT_MS)
    ).pipe(
      Effect.andThen(
        Effect.suspend(() =>
          state.registered
            ? Effect.never
            : Effect.fail(
                Reconnect.make({
                  immediate: false,
                  reason: `the connection timed out: the gateway did not answer within ${REGISTRATION_TIMEOUT_MS / 1000} s`,
                })
              )
        )
      )
    );
    yield* stream.messages.pipe(
      Stream.interruptWhen(closeTimeout),
      Stream.runForEach((incoming) => handle(state, incoming, side)),
      Effect.raceFirst(registrationTimeout)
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
    const to = config.address === undefined ? "" : ` at ${config.address}`;
    const why =
      connection.lastReason === undefined
        ? ""
        : `. The last reason: ${connection.lastReason}`;
    return Effect.fail(
      WorkerError.make({
        code: "reconnects_exhausted",
        message: describe(
          `The worker could not keep a stream to the gateway${to} after ${failures} attempts${why}`,
          "Check STRAIT_WORKER_ADDR and the network, or raise reconnect.maxAttempts",
          "reconnects_exhausted"
        ),
      })
    );
  };

  /**
   * Why a stream ended and the wait before the next one (`undefined`: the backoff), or the stop that its failure means.
   */
  const lossOf = (
    outcome: Result.Result<unknown, GatewayClosed | Reconnect | WorkerError>
  ): Effect.Effect<
    { readonly delayMs?: number | undefined; readonly reason: string },
    WorkerError
  > => {
    if (Result.isSuccess(outcome)) {
      return Effect.succeed({ reason: "the gateway ended the stream" });
    }
    const { failure } = outcome;
    const decision = isGatewayClosed(failure) ? classify(failure) : failure;
    return isWorkerError(decision)
      ? Effect.fail(decision)
      : Effect.succeed(decision);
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
      const { reason, delayMs } = yield* lossOf(outcome);
      connection.lastReason = reason;
      if ((yield* isDraining) && running === 0 && !unansweredWork()) {
        return;
      }
      yield* checkAttempts(failures);
      const random = yield* Random.next;
      const wait =
        delayMs === undefined
          ? reconnectDelayMs(failures, config.reconnect, random)
          : retryAfterDelayMs(delayMs, config.reconnect.jitter, random);
      failures += 1;
      connection.lost({ reason, nowMs: now, nextTryMs: wait });
      yield* Effect.sleep(Duration.millis(wait));
    }
  });

  /** Stops the calls that are still running when the drain timeout passes. */
  const stopLateCalls = Effect.sleep(
    Duration.millis(config.drainTimeoutMs)
  ).pipe(
    Effect.andThen(
      Effect.suspend(() => {
        drainTimedOut = true;
        const late = [...calls.values()].filter(
          (call) => call.answer === undefined
        ).length;
        if (late > 0) {
          log({
            level: "warn",
            event: "notice",
            message: `The drain took longer than drainTimeout (${config.drainTimeoutMs} ms): the worker stopped ${late} of its calls, and Strait gives them to another attempt`,
          });
        }
        return FiberMap.clear(callFibers);
      })
    )
  );

  /**
   * A drain while there is no connection: nothing asks the gateway, so the worker ends once its calls have ended and
   * their answers were sent on a later stream, or when the drain timeout passes.
   */
  const drainedOffline = Deferred.await(drainRequested).pipe(
    Effect.andThen(
      Effect.sync(
        () =>
          current?.registered !== true &&
          (drainTimedOut || (running === 0 && !unansweredWork()))
      ).pipe(Effect.repeat({ until: (over) => over, schedule: POLL }))
    )
  );

  const withoutSecrets = (error: WorkerError): WorkerError =>
    WorkerError.make({
      ...error,
      message: cutSecrets(error.message, knownSecrets()),
    });

  const main = yield* Effect.forkScoped(
    loop().pipe(
      Effect.raceFirst(drainedOffline),
      Effect.mapError(withoutSecrets),
      Effect.tapError((error) => {
        log({
          level: "error",
          event: "stopped",
          message: `The worker stopped. ${error.message}`,
          code: error.code,
          address: config.address,
        });
        return Deferred.fail(registered, error);
      }),
      Effect.ensuring(
        Effect.suspend(() =>
          Deferred.fail(
            registered,
            withoutSecrets(stoppedEarly(connection.lastReason))
          )
        )
      ),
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
