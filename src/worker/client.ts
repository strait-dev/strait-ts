import type { StraitClientLike } from "../authoring/create-run-context-from-client";
import type { ErrorContext } from "../errors";
import type { AnyWorkerJob, TaskHandle } from "./dispatch";
import { createDispatcher } from "./dispatch";
import { drainTasks } from "./drain";
import type { BackoffConfig } from "./reconnect";
import { computeBackoffMs, DEFAULT_BACKOFF } from "./reconnect";
import type { WorkerTracingHooks } from "./tracing";
import { withSpan } from "./tracing";
import type {
  InFlightTask,
  TaskAssignment,
  TaskResult,
  WorkerMessage,
  WorkerTransport,
} from "./types";

const SDK_VERSION = "0.3.0";
const SDK_LANGUAGE = "typescript";
const DEFAULT_HEARTBEAT_INTERVAL_MS = 10_000;
const DEFAULT_DRAIN_TIMEOUT_MS = 30_000;

/** Configuration accepted by {@link createWorker}. */
export type WorkerOptions = {
  readonly workerId: string;
  readonly name: string;
  readonly queues: readonly string[];
  readonly slotsTotal: number;
  readonly hostname?: string | undefined;
  readonly metadata?: Readonly<Record<string, string>> | undefined;

  /** Job definitions the worker can execute. */
  readonly jobs: readonly AnyWorkerJob[];

  /**
   * Factory that opens a fresh duplex worker stream. Called once on
   * `start()` and again after every disconnect. Each call must return a
   * fully connected {@link WorkerTransport}.
   */
  readonly transportFactory: () => Promise<WorkerTransport> | WorkerTransport;

  /**
   * Builds a per-run, JWT-scoped Strait client used by the dispatcher
   * to wire `RunContext` (heartbeat / checkpoint / etc).
   */
  readonly clientFactory: (runTokenJwt: string) => StraitClientLike;

  /**
   * Heartbeat interval in milliseconds. Defaults to 10s. Set `null` to
   * disable heartbeats (mostly useful in tests).
   */
  readonly heartbeatIntervalMs?: number | null | undefined;

  /** Reconnect backoff curve. Defaults to {@link DEFAULT_BACKOFF}. */
  readonly backoff?: BackoffConfig | undefined;

  /** Hard upper bound on `drain()` waits. Defaults to 30s. */
  readonly drainTimeoutMs?: number | undefined;

  /**
   * Hook used by tests to deterministically observe each reconnect
   * attempt (receives the attempt number, 0-indexed).
   */
  readonly onReconnect?:
    | ((attempt: number, delayMs: number) => void)
    | undefined;

  /**
   * Sleep override (defaults to `setTimeout`). Lets tests bypass real
   * delays during reconnect.
   */
  readonly sleep?: ((ms: number) => Promise<void>) | undefined;

  /**
   * Optional OpenTelemetry tracing hooks. When `tracing.tracer` is
   * supplied, the worker emits spans for the stream lifecycle, each
   * dispatched task, and each reconnect attempt. Without it, no spans
   * are emitted and there is zero overhead.
   */
  readonly tracing?: WorkerTracingHooks | undefined;

  /**
   * HMAC secret used by the dispatcher to verify each `task_assignment`
   * received over the bidi stream. Must match the control plane's
   * worker-dispatch signing secret.
   *
   * When **unset**, signature verification is skipped — a startup
   * warning is logged. Production deployments MUST set this.
   */
  readonly taskSigningSecret?: string | undefined;

  /**
   * Optional logger used for one-shot warnings (e.g. when
   * `taskSigningSecret` is unset). Falls back to `console.warn`.
   */
  readonly logger?: {
    readonly warn: (msg: string) => void;
  };

  /**
   * Invoked when the reconnect loop gives up after exhausting
   * `backoff.maxAttempts`. Receives the number of attempts that were
   * made. The worker stops itself after this fires.
   */
  readonly onPermanentFailure?: ((attempts: number) => void) | undefined;

  /**
   * Invoked whenever a task fails inside the dispatcher (preflight
   * validation, signature verification, or the user-supplied `run`
   * handler throws). The raw cause is forwarded here so callers can
   * route it to Sentry / structured logs — the wire `TaskResult` only
   * carries a sanitized message.
   */
  readonly onError?: ((error: unknown, ctx: ErrorContext) => void) | undefined;

  /**
   * Invoked after the dispatcher sends a {@link TaskResult} back to the
   * server (success or failure). Useful for observability — and lets tests
   * await task completion deterministically instead of sleeping. Errors
   * thrown here never affect dispatch.
   */
  readonly onTaskResult?: ((result: TaskResult) => void) | undefined;
};

/** Public handle returned by {@link createWorker}. */
export type WorkerHandle = {
  readonly start: () => Promise<void>;
  readonly drain: (timeoutMs?: number) => Promise<void>;
  readonly stop: () => Promise<void>;
};

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

const buildRegistration = (
  options: WorkerOptions,
  inFlight: readonly InFlightTask[],
  slotsAvailable: number
): WorkerMessage => ({
  kind: "registration",
  value: {
    workerId: options.workerId,
    name: options.name,
    queues: options.queues,
    jobSlugs: options.jobs.map((j) => j.slug),
    sdkVersion: SDK_VERSION,
    sdkLanguage: SDK_LANGUAGE,
    hostname: options.hostname ?? "",
    slotsTotal: options.slotsTotal,
    slotsAvailable,
    inFlightTasks: inFlight,
    metadata: options.metadata ?? {},
  },
});

const handleAssignment = (
  assignment: TaskAssignment,
  options: WorkerOptions,
  tasks: Set<TaskHandle>,
  dispatch: (a: TaskAssignment) => TaskHandle
): void => {
  if (tasks.size >= options.slotsTotal) {
    // Server sent more work than we advertised; drop and let it be
    // re-dispatched after our next heartbeat reports correct slots.
    return;
  }

  const handle = dispatch(assignment);
  tasks.add(handle);
  handle.promise.finally(() => tasks.delete(handle));
};

/**
 * Creates a long-lived worker that opens a bidi stream against the
 * Strait worker plane, reports registration + heartbeats, and dispatches
 * each assigned task through {@link createDispatcher}.
 *
 * The worker keeps the stream alive: when the transport ends the loop
 * reconnects with exponential backoff (see {@link computeBackoffMs}).
 *
 * @example
 * ```ts
 * const worker = createWorker({
 *   workerId: "wkr_1",
 *   name: "billing-worker",
 *   queues: ["billing"],
 *   slotsTotal: 4,
 *   jobs: [chargeJob, refundJob],
 *   transportFactory: () => createConnectTransport({
 *     baseUrl: "https://api.strait.dev",
 *     apiKey: process.env.STRAIT_API_KEY!,
 *   }),
 *   clientFactory: (jwt) => createClient({ apiKey: jwt }),
 * });
 *
 * await worker.start();
 * process.on("SIGTERM", () => worker.drain().then(() => worker.stop()));
 * ```
 */
export const createWorker = (options: WorkerOptions): WorkerHandle => {
  const jobsBySlug = new Map(options.jobs.map((j) => [j.slug, j] as const));
  const tasks = new Set<TaskHandle>();
  const sleep = options.sleep ?? defaultSleep;
  const heartbeatInterval =
    options.heartbeatIntervalMs === undefined
      ? DEFAULT_HEARTBEAT_INTERVAL_MS
      : options.heartbeatIntervalMs;
  const drainTimeoutMs = options.drainTimeoutMs ?? DEFAULT_DRAIN_TIMEOUT_MS;
  const backoff = options.backoff ?? DEFAULT_BACKOFF;
  const noopWarn = (_msg: string): void => {
    // Intentional no-op: silence the default warning channel.
  };
  const logger = options.logger ?? { warn: noopWarn };

  if (!options.taskSigningSecret) {
    logger.warn(
      "[strait] createWorker: taskSigningSecret is not set. " +
        "Task-assignment HMAC verification is disabled — production deployments must set taskSigningSecret."
    );
  }

  let stopped = false;
  let active: WorkerTransport | undefined;
  let mainLoop: Promise<void> | undefined;
  let heartbeatTimer: ReturnType<typeof setInterval> | undefined;

  // Run IDs assigned on the **current** transport instance. Reset every
  // time we (re)open the stream so a stale `cancel_task` for a run from
  // a previous connection cannot abort a fresh task that happens to
  // share the same runId (L-9).
  let currentTransportRunIds = new Set<string>();

  const startHeartbeat = (transport: WorkerTransport): void => {
    if (heartbeatInterval === null) {
      return;
    }
    heartbeatTimer = setInterval(() => {
      transport
        .send({
          kind: "heartbeat",
          value: {
            slotsAvailable: options.slotsTotal - tasks.size,
            timestampUnix: Math.floor(Date.now() / 1000),
          },
        })
        .catch(() => undefined);
    }, heartbeatInterval);
  };

  const stopHeartbeat = (): void => {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = undefined;
    }
  };

  const handleCancel = (runId: string): void => {
    if (!currentTransportRunIds.has(runId)) {
      return;
    }
    for (const t of tasks) {
      if (t.runId === runId) {
        t.controller.abort();
      }
    }
  };

  const consumeStream = async (
    transport: WorkerTransport,
    dispatch: ReturnType<typeof createDispatcher>
  ): Promise<void> => {
    for await (const message of transport.receive()) {
      if (message.kind === "task_assignment") {
        currentTransportRunIds.add(message.value.runId);
        handleAssignment(message.value, options, tasks, dispatch);
      } else if (message.kind === "cancel_task") {
        handleCancel(message.value.runId);
      }
    }
  };

  const buildInFlightSnapshot = (): readonly InFlightTask[] =>
    Array.from(tasks).map((t) => ({
      runId: t.runId,
      status: "in_progress" as const,
      assignmentId: t.assignmentId,
      attempt: t.attempt,
    }));

  const openStream = async (): Promise<void> => {
    const transport = await options.transportFactory();
    active = transport;
    currentTransportRunIds = new Set<string>();
    const dispatch = createDispatcher(
      jobsBySlug,
      options.clientFactory,
      transport,
      options.tracing,
      { taskSigningSecret: options.taskSigningSecret },
      options.onError,
      options.onTaskResult
    );

    await transport.send(
      buildRegistration(
        options,
        buildInFlightSnapshot(),
        options.slotsTotal - tasks.size
      )
    );
    startHeartbeat(transport);

    try {
      await consumeStream(transport, dispatch);
    } finally {
      stopHeartbeat();
      active = undefined;
    }
  };

  const runOnce = (): Promise<void> =>
    withSpan(
      options.tracing,
      "strait.worker.stream",
      { "worker.id": options.workerId, "worker.name": options.name },
      openStream
    );

  const loop = async (): Promise<void> => {
    let attempt = 0;
    while (!stopped) {
      try {
        // biome-ignore lint/performance/noAwaitInLoops: sequential by design
        await runOnce();
        attempt = 0;
      } catch {
        // fall through to backoff
      }
      if (stopped) {
        break;
      }
      if (backoff.maxAttempts !== undefined && attempt >= backoff.maxAttempts) {
        stopped = true;
        options.onPermanentFailure?.(attempt);
        break;
      }
      const delay = computeBackoffMs(attempt, backoff);
      options.onReconnect?.(attempt, delay);
      await withSpan(
        options.tracing,
        "strait.worker.reconnect",
        {
          "worker.id": options.workerId,
          "worker.reconnect.attempt": attempt,
          "worker.reconnect.delay_ms": delay,
        },
        () => undefined
      );
      attempt += 1;
      await sleep(delay);
    }
  };

  return {
    start: async () => {
      if (mainLoop) {
        return;
      }
      mainLoop = loop();
      await Promise.resolve();
    },
    drain: async (timeoutMs?: number) => {
      stopped = true;
      await drainTasks(tasks, timeoutMs ?? drainTimeoutMs);
      await active?.close().catch(() => undefined);
      await mainLoop?.catch(() => undefined);
    },
    stop: async () => {
      stopped = true;
      await active?.close().catch(() => undefined);
      await mainLoop?.catch(() => undefined);
    },
  };
};
