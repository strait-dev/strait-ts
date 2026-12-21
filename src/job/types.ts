/**
 * The types of jobs and of their run context that name no Effect type: the Promise entry and the Effect entry both
 * show them.
 *
 * @module
 */
import type { RunId } from "../client/ids";
import type { JobContext } from "../serve/job-call";
import type { StandardSchemaV1 } from "../standard-schema";
import type { RunContext } from "./promise";
import type { SchemaAdapter, SchemaInput } from "./schema";

/**
 * The trace headers of the call that started the run, to join its trace.
 *
 * @example
 * ```ts
 * import type { TraceContext } from "@strait/ts";
 *
 * const trace: TraceContext = { traceparent: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01" };
 * ```
 */
export interface TraceContext {
  readonly baggage?: string | undefined;
  readonly sentryTrace?: string | undefined;
  readonly traceparent?: string | undefined;
  readonly tracestate?: string | undefined;
}

/**
 * What the server says about the attempt, given to the run context.
 *
 * @example
 * ```ts
 * import { RunId, type RunMeta } from "@strait/ts";
 *
 * const meta: RunMeta = { runId: RunId("run_1"), attempt: 1 };
 * ```
 */
export interface RunMeta {
  /** The attempt, from 1. */
  readonly attempt: number;
  /** The last checkpoint the run saved, when there is one. */
  readonly lastCheckpoint?: unknown;
  /** When the last checkpoint was saved. */
  readonly lastCheckpointAt?: string | undefined;
  /** The error of the previous attempt, when this one is a retry. */
  readonly previousError?: string | undefined;
  /** The run. */
  readonly runId: RunId;
  /** The secrets of the job, by name. */
  readonly secrets?: Readonly<Record<string, string>> | undefined;
  /** The trace headers of the call. */
  readonly trace?: TraceContext | undefined;
}

/**
 * The level of a log line.
 *
 * @example
 * ```ts
 * import type { LogLevel } from "@strait/ts";
 *
 * const level: LogLevel = "warn";
 * ```
 */
export type LogLevel = "debug" | "info" | "warn" | "error";

/**
 * Options of `progress`.
 *
 * @example
 * ```ts
 * await ctx.progress(50, "resizing", { step: "resize", etaSecs: 30 });
 * ```
 */
export interface ProgressOptions {
  /** Seconds until the job expects to end. */
  readonly etaSecs?: number | undefined;
  /** The step the job is at. */
  readonly step?: string | undefined;
}

/**
 * Options of `output`.
 *
 * @example
 * ```ts
 * await ctx.output("report", { rows: 3 }, { schema: { type: "object" } });
 * ```
 */
export interface OutputOptions {
  /** The JSON Schema the server checks the value against. */
  readonly schema?: Readonly<Record<string, unknown>> | undefined;
}

/**
 * Options of `spawn`.
 *
 * @example
 * ```ts
 * await ctx.spawn("send-receipt", { orderId: "o_1" }, { awaitCompletion: true, awaitTimeoutSecs: 60 });
 * ```
 */
export interface SpawnOptions {
  /** Wait for the child to end before this run goes on. */
  readonly awaitCompletion?: boolean | undefined;
  /** Seconds to wait for the child, with `awaitCompletion`. */
  readonly awaitTimeoutSecs?: number | undefined;
}

/**
 * Options of `waitForEvent`.
 *
 * @example
 * ```ts
 * await ctx.waitForEvent("payment.settled", { timeoutSecs: 3600 });
 * ```
 */
export interface WaitForEventOptions {
  /** An expression the event must match. */
  readonly filter?: unknown;
  /** A URL the server calls when the event arrives. */
  readonly notifyUrl?: string | undefined;
  /** Seconds before the wait expires. The server refuses more than its maximum. */
  readonly timeoutSecs?: number | undefined;
}

/**
 * Options of `memory.set`.
 *
 * @example
 * ```ts
 * await ctx.memory.set("last-sync", "2026-12-21", { ttlSecs: 86_400 });
 * ```
 */
export interface MemorySetOptions {
  /** Seconds the key lives. */
  readonly ttlSecs?: number | undefined;
}

/**
 * Options of `chunk`.
 *
 * @example
 * ```ts
 * await ctx.chunk("Hello", { streamId: "answer" });
 * await ctx.chunk("", { streamId: "answer", done: true });
 * ```
 */
export interface ChunkOptions {
  /** Whether this is the last chunk of the stream. */
  readonly done?: boolean | undefined;
  /** The stream the chunk belongs to. */
  readonly streamId?: string | undefined;
}

/**
 * A key and its value, as `data.list` and `memory.list` give them.
 *
 * @example
 * ```ts
 * import type { KeyValue } from "@strait/ts";
 *
 * const entries: readonly KeyValue[] = await ctx.data.list();
 * ```
 */
export interface KeyValue {
  readonly key: string;
  readonly value: unknown;
}

/**
 * What a job is: its slug, the schema of its input and, when it has one, of its output.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import type { JobDefinition } from "@strait/ts";
 *
 * const definition: JobDefinition<{ readonly orderId: string }, never> = {
 *   slug: "charge-order",
 *   input: Schema.Struct({ orderId: Schema.String }),
 * };
 * ```
 */
export interface JobDefinition<I, O> {
  /** What the job does. */
  readonly description?: string | undefined;
  /** The schema of the input. The input is checked before the handler runs. */
  readonly input: SchemaInput<I>;
  /** A name for people. Default: the slug. */
  readonly name?: string | undefined;
  /** The schema of the output. The output is checked before it is sent. */
  readonly output?: SchemaInput<O> | undefined;
  /**
   * The slug of the job in Strait, unique in the project: lowercase letters, digits and dashes. A workflow's `name`
   * is the same thing, its slug in Strait.
   */
  readonly slug: string;
}

/**
 * A job, made by `defineJob`. Give it to `serve()` or `createWorker()`.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import { defineJob, type Job } from "@strait/ts";
 *
 * const Order = Schema.Struct({ orderId: Schema.String });
 * const job: Job<{ readonly orderId: string }, void> = defineJob(
 *   { slug: "charge-order", input: Order },
 *   async (input, ctx) => ctx.log.info(`charging ${input.orderId}`),
 * );
 * ```
 */
export interface Job<I, O> {
  /** What the job does. */
  readonly description: string | undefined;
  /** The input schema as a Standard Schema, which `serve()` checks the payload with. */
  readonly input: StandardSchemaV1<unknown, I>;
  readonly kind: "job";
  /** A name for people. */
  readonly name: string;
  /** The output schema. */
  readonly output: SchemaInput<O> | undefined;
  /**
   * Runs one call of `serve()` or `createWorker()` on an input already checked: builds the run context on the run
   * token of the call (or takes the worker's), sends heartbeats and logs, and stops when the server answers
   * `claim_lost` or `run_ended`. `serve()` and `createWorker()` call it; your code does not.
   */
  readonly run: (input: I, ctx: JobContext | RunContext) => Promise<O>;
  /** The input schema as an adapter, which `createWorker()` checks the payload with. */
  readonly schema: SchemaAdapter<I>;
  /** The slug, as Strait knows it and as `?strait_job=` names it. */
  readonly slug: string;
}

/**
 * A job of any input and output. It is `Job<any, any>`, not `Job<unknown, unknown>`: a job's input is both read and
 * taken, so only `any` accepts every job.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import { defineJob, type AnyJob } from "@strait/ts";
 *
 * const noop = defineJob({ slug: "noop", input: Schema.Struct({}) }, async () => null);
 * const jobs: readonly AnyJob[] = [noop];
 * ```
 */
// biome-ignore lint/suspicious/noExplicitAny: the input is read and passed in, so only `any` accepts every job.
export type AnyJob = Job<any, any>;
