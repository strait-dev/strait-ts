/**
 * The Promise flavor of the run context: plain async functions. It imports no Effect type, so the Promise entry
 * carries none; the Effects of the run context run in `./bridge` (docs/effect.md).
 *
 * @module
 */
import type {
  JobRun,
  OpenedWait,
  SpawnedRun,
} from "../client/_generated/types";
import type { RunId } from "../client/ids";
import type { StraitClient } from "../client/promise";
import { contextOnSdk, detachedContext } from "./bridge";
import type { SchemaInput } from "./schema";
import type {
  ChunkOptions,
  KeyValue,
  LogLevel,
  MemorySetOptions,
  OutputOptions,
  ProgressOptions,
  RunMeta,
  SpawnOptions,
  TraceContext,
  WaitForEventOptions,
} from "./types";

/**
 * A store of keys: the run data (`ctx.data`) or the job memory (`ctx.memory`).
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 *
 * await ctx.data.set("cursor", 42);
 * const cursor = await ctx.data.get("cursor", Schema.Number); // 42, or undefined when not set
 * ```
 */
export interface Store<SetOptions> {
  /** Deletes a key. */
  readonly delete: (key: string) => Promise<void>;
  /** The value of a key, or `undefined` when it is not set. With a schema, the value is checked. */
  readonly get: {
    (key: string): Promise<unknown>;
    <A>(key: string, schema: SchemaInput<A>): Promise<A | undefined>;
  };
  /** Every key and its value. */
  readonly list: () => Promise<readonly KeyValue[]>;
  /** Sets a key. */
  readonly set: (
    key: string,
    value: unknown,
    options?: SetOptions
  ) => Promise<void>;
}

/**
 * The run context a job handler gets: what job code may do on its run. Every call that fails rejects with a
 * `StraitError`. When the server answers `claim_lost` or `run_ended`, `signal` aborts: stop the work.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import { defineJob } from "@strait/ts";
 *
 * const ImportInput = Schema.Struct({ file: Schema.String });
 * export const importFile = defineJob({ slug: "import-file", input: ImportInput }, async (input, ctx) => {
 *   ctx.log.info("starting", { file: input.file });
 *   await ctx.progress(50, "half way");
 *   await ctx.checkpoint({ line: 1000 });
 *   if (ctx.signal.aborted) return;
 *   await ctx.data.set("lines", 2000);
 * });
 * ```
 */
export interface RunContext {
  /** Adds annotations: an event of the run whose keys join its metadata. */
  readonly annotate: (
    annotations: Readonly<Record<string, string>>
  ) => Promise<void>;
  /** The attempt, from 1. */
  readonly attempt: number;
  /** Saves a checkpoint, which the next attempt reads as `lastCheckpoint`. */
  readonly checkpoint: (state: unknown) => Promise<void>;
  /** Sends a chunk of streamed output. */
  readonly chunk: (chunk: string, options?: ChunkOptions) => Promise<void>;
  /** Ends this run and starts a new one of the same job with this payload. */
  readonly continue: (payload: unknown) => Promise<JobRun>;
  /** The run data: keys that live as long as the run. */
  readonly data: Store<never>;
  /** Renews the lease of the attempt. It never rejects. */
  readonly heartbeat: () => Promise<void>;
  /** The last checkpoint the run saved. */
  readonly lastCheckpoint: unknown;
  /** When the last checkpoint was saved. */
  readonly lastCheckpointAt: string | undefined;
  /** Log lines, sent to the run's timeline in batches. They never throw. */
  readonly log: {
    readonly [L in LogLevel]: (message: string, data?: unknown) => void;
  };
  /** The job memory: keys shared by every run of the job. */
  readonly memory: Store<MemorySetOptions>;
  /** Saves a named output. */
  readonly output: (
    key: string,
    value: unknown,
    options?: OutputOptions
  ) => Promise<void>;
  /** The error of the previous attempt, when this one is a retry. */
  readonly previousError: string | undefined;
  /** Reports progress, from 0 to 100. */
  readonly progress: (
    percent: number,
    message: string,
    options?: ProgressOptions
  ) => Promise<void>;
  /**
   * Adds to the cost of this execution, in millionths of a US dollar. The context keeps the sum and sends the total. A
   * cost whose report failed stays in the sum and goes with the next report, so do not report it again.
   */
  readonly reportCost: (costMicrousd: number) => Promise<void>;
  /** The run. */
  readonly runId: RunId;
  /** The secrets of the job, by name. */
  readonly secrets: Readonly<Record<string, string>>;
  /** Aborts when the attempt must stop: the run was taken over or has ended. */
  readonly signal: AbortSignal;
  /** Triggers a child job. */
  readonly spawn: (
    jobSlug: string,
    payload: unknown,
    options?: SpawnOptions
  ) => Promise<SpawnedRun>;
  /** The trace headers of the call. */
  readonly trace: TraceContext | undefined;
  /** Opens a wait for an event. */
  readonly waitForEvent: (
    eventKey: string,
    options?: WaitForEventOptions
  ) => Promise<OpenedWait>;
}

/**
 * A client whose `sdk` domain the run context calls: a client made with the run token of the attempt.
 *
 * @example
 * ```ts
 * import { createClient, type StraitClientLike } from "@strait/ts";
 *
 * const client: StraitClientLike = createClient({ baseUrl: "https://api.strait.dev", apiKey: runToken });
 * ```
 */
export type StraitClientLike = Pick<StraitClient, "sdk">;

/**
 * Options of {@link createRunContextFromClient}.
 *
 * @example
 * ```ts
 * import { createRunContextFromClient, type CreateRunContextOptions } from "@strait/ts";
 *
 * const options: CreateRunContextOptions = { attempt: 2, signal: AbortSignal.timeout(60_000) };
 * const ctx = createRunContextFromClient(client, "run_1", options);
 * ```
 */
export interface CreateRunContextOptions
  extends Omit<RunMeta, "runId" | "attempt"> {
  /** The attempt, from 1. Default 1. */
  readonly attempt?: number | undefined;
  /** The signal of the attempt. Default: one that never aborts. */
  readonly signal?: AbortSignal | undefined;
}

/**
 * A run context on a client made with the run token. Each log line is sent at once; `runJob` batches them instead.
 *
 * @example
 * ```ts
 * import { createClient, createRunContextFromClient, RunId } from "@strait/ts";
 *
 * const client = createClient({ baseUrl: "https://api.strait.dev", apiKey: runToken });
 * const ctx = createRunContextFromClient(client, RunId("run_1"), { attempt: 2 });
 * await ctx.heartbeat();
 * ```
 */
export const createRunContextFromClient = (
  client: StraitClientLike,
  runId: RunId | string,
  options: CreateRunContextOptions = {}
): RunContext => {
  const id = runId as RunId;
  const { attempt, signal, ...rest } = options;
  return contextOnSdk(
    client.sdk,
    { ...rest, runId: id, attempt: attempt ?? 1 },
    signal ?? new AbortController().signal
  );
};

/**
 * A run context that sends nothing: its calls go to an in-memory run API. For a handler called without a run token.
 *
 * @example
 * ```ts
 * import { detachedRunContext, RunId } from "@strait/ts";
 *
 * const ctx = detachedRunContext({ runId: RunId("run_local"), attempt: 1 });
 * ```
 */
export const detachedRunContext = (
  meta: RunMeta,
  signal?: AbortSignal
): RunContext => detachedContext(meta, signal ?? new AbortController().signal);
