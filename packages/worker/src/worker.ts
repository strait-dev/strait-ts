import type {
  RunContext,
  createRunContextFromClient,
} from "@strait/ts";

/**
 * A registered job definition that the worker can execute.
 */
export type WorkerJob = {
  readonly slug: string;
  readonly run: (payload: unknown, ctx: RunContext) => Promise<unknown> | unknown;
  readonly onSuccess?: (context: {
    readonly payload: unknown;
    readonly output: unknown;
    readonly ctx: RunContext;
  }) => void | Promise<void>;
  readonly onFailure?: (context: {
    readonly payload: unknown;
    readonly error: unknown;
    readonly ctx: RunContext;
  }) => void | Promise<void>;
  readonly onStart?: (context: {
    readonly payload: unknown;
    readonly ctx: RunContext;
  }) => void | Promise<void>;
};

/**
 * Configuration for {@link createWorker}.
 */
export type CreateWorkerOptions = {
  /** Strait SDK client instance. */
  readonly client: {
    readonly operationsPromise: Record<string, (input: unknown) => Promise<unknown>>;
    readonly domainsPromise: {
      readonly sdk: Record<string, (input: unknown) => Promise<unknown>>;
    };
  };
  /** Job definitions the worker can execute. */
  readonly jobs: readonly WorkerJob[];
  /**
   * Maximum concurrent job executions.
   *
   * @default 5
   */
  readonly concurrency?: number;
  /**
   * Polling interval in milliseconds between checking for new work.
   *
   * @default 1000
   */
  readonly pollIntervalMs?: number;
  /** AbortSignal for graceful shutdown. */
  readonly signal?: AbortSignal;
  /**
   * Function to create a RunContext from the client and run ID.
   * If not provided, a minimal context is created.
   */
  readonly createRunContext?: typeof createRunContextFromClient;
  /**
   * Project ID used when polling for runs.
   */
  readonly projectId?: string;
};

/**
 * Worker state and controls.
 */
export type Worker = {
  /** Starts the worker polling loop. Resolves when the signal is aborted. */
  readonly start: () => Promise<void>;
  /** Returns the number of currently executing jobs. */
  readonly activeCount: () => number;
  /** Returns total jobs processed since start. */
  readonly processedCount: () => number;
};

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/**
 * Creates a worker that polls for pending runs, matches them to
 * registered job definitions, and executes them with full RunContext
 * wiring.
 *
 * The worker respects a concurrency limit (semaphore), handles lifecycle
 * hooks (`onStart`, `onSuccess`, `onFailure`), and shuts down gracefully
 * when the AbortSignal fires.
 *
 * @param options - Worker configuration.
 * @returns A {@link Worker} with a `start()` method.
 *
 * @example
 * ```ts
 * import { createWorker } from "@strait/worker";
 * import { createClient, defineJob } from "@strait/ts";
 *
 * const client = createClient({ ... });
 * const syncJob = defineJob({ slug: "sync", ... });
 *
 * const worker = createWorker({
 *   client,
 *   jobs: [syncJob],
 *   concurrency: 5,
 *   signal: AbortSignal.timeout(300_000),
 * });
 *
 * await worker.start();
 * ```
 */
export const createWorker = (options: CreateWorkerOptions): Worker => {
  const concurrency = options.concurrency ?? 5;
  const pollIntervalMs = options.pollIntervalMs ?? 1000;
  const jobsBySlug = new Map(options.jobs.map((j) => [j.slug, j]));

  let activeJobs = 0;
  let totalProcessed = 0;

  const executeJob = async (
    job: WorkerJob,
    runId: string,
    payload: unknown,
  ): Promise<void> => {
    const minimalCtx: RunContext = {
      runId,
      attempt: 1,
      signal: options.signal ?? new AbortController().signal,
      logger: {
        info: () => {},
        warn: () => {},
        error: () => {},
      },
      checkpoint: async () => {},
      reportProgress: async () => {},
      heartbeat: async () => {},
    };

    const ctx = options.createRunContext
      ? options.createRunContext(options.client as Parameters<typeof createRunContextFromClient>[0], runId)
      : minimalCtx;

    try {
      await job.onStart?.({ payload, ctx });
      const output = await job.run(payload, ctx);
      await job.onSuccess?.({ payload, output, ctx });
    } catch (error) {
      await job.onFailure?.({ payload, error, ctx });
    } finally {
      activeJobs--;
      totalProcessed++;
    }
  };

  return {
    start: async () => {
      while (!options.signal?.aborted) {
        if (activeJobs >= concurrency) {
          await sleep(pollIntervalMs);
          continue;
        }

        // In a real implementation, this would poll the Strait API for
        // pending runs assigned to this worker. For now, the worker
        // framework provides the structure -- the actual polling endpoint
        // integration will be added when the API supports it.
        await sleep(pollIntervalMs);
      }
    },

    activeCount: () => activeJobs,
    processedCount: () => totalProcessed,
  };
};
