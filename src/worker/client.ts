import type { StraitClientLike } from "../authoring/create-run-context-from-client";
import {
  type AnyWorkerJob,
  createDispatcher,
  type TaskHandle,
} from "./dispatch";
import { drainTasks } from "./drain";
import { type BackoffConfig, computeBackoffMs, DEFAULT_BACKOFF } from "./reconnect";
import type {
  InFlightTask,
  TaskAssignment,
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
  readonly hostname?: string;
  readonly metadata?: Readonly<Record<string, string>>;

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
  readonly heartbeatIntervalMs?: number | null;

  /** Reconnect backoff curve. Defaults to {@link DEFAULT_BACKOFF}. */
  readonly backoff?: BackoffConfig;

  /** Hard upper bound on `drain()` waits. Defaults to 30s. */
  readonly drainTimeoutMs?: number;

  /**
   * Hook used by tests to deterministically observe each reconnect
   * attempt (receives the attempt number, 0-indexed).
   */
  readonly onReconnect?: (attempt: number, delayMs: number) => void;

  /**
   * Sleep override (defaults to `setTimeout`). Lets tests bypass real
   * delays during reconnect.
   */
  readonly sleep?: (ms: number) => Promise<void>;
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

  let stopped = false;
  let active: WorkerTransport | undefined;
  let mainLoop: Promise<void> | undefined;
  let heartbeatTimer: ReturnType<typeof setInterval> | undefined;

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

  const runOnce = async (): Promise<void> => {
    const transport = await options.transportFactory();
    active = transport;
    const dispatch = createDispatcher(
      jobsBySlug,
      options.clientFactory,
      transport
    );

    await transport.send(
      buildRegistration(options, [], options.slotsTotal - tasks.size)
    );
    startHeartbeat(transport);

    try {
      for await (const message of transport.receive()) {
        if (message.kind === "task_assignment") {
          handleAssignment(message.value, options, tasks, dispatch);
        } else if (message.kind === "cancel_task") {
          for (const t of tasks) {
            if (t.runId === message.value.runId) {
              t.controller.abort();
            }
          }
        }
      }
    } finally {
      stopHeartbeat();
      active = undefined;
    }
  };

  const loop = async (): Promise<void> => {
    let attempt = 0;
    while (!stopped) {
      try {
        await runOnce();
        attempt = 0;
      } catch {
        // fall through to backoff
      }
      if (stopped) {
        break;
      }
      const delay = computeBackoffMs(attempt, backoff);
      options.onReconnect?.(attempt, delay);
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
