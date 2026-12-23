/**
 * The types of jobs and of their run context that name no Effect type: the Promise entry and the Effect entry both
 * show them.
 *
 * @module
 */
import type { RunId } from "../client/ids";
import type { AnySchema, Carried, Starts } from "../definition/carried";
import type { JobContext } from "../serve/job-call";
import type { StandardSchemaV1 } from "../standard-schema";
import type { AnyDeclaredError } from "../workflow/authoring/declared";
import type { Duration, Jsonified } from "../workflow/authoring/types";
import type { RunContext } from "./promise";
import type { SchemaAdapter } from "./schema";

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
 * import { shipOrder } from "./jobs";
 *
 * await ctx.spawn(shipOrder, { orderId: "o_1" }, { waitForRun: true, timeout: "1m" });
 * ```
 */
export type SpawnOptions =
  | {
      /** Wait for the child to end before this run goes on. */
      readonly waitForRun: true;
      /**
       * How long to wait for the child at most: milliseconds, or a text such as `"10m"`. It is sent in whole seconds,
       * rounded up.
       */
      readonly timeout?: Duration | undefined;
    }
  | {
      readonly waitForRun?: false | undefined;
      readonly timeout?: undefined;
    };

/**
 * Options of `waitForEvent`.
 *
 * @example
 * ```ts
 * import { defineEvent } from "@strait/ts";
 * import { z } from "zod";
 *
 * const paid = defineEvent("order.{orderId}.paid", z.object({ amount: z.number() }));
 * await ctx.waitForEvent(paid({ orderId: "o_1" }), { timeout: "1h" });
 * ```
 */
export interface WaitForEventOptions {
  /** An expression the event must match. */
  readonly filter?: unknown;
  /** A URL the server calls when the event arrives. */
  readonly notifyUrl?: string | undefined;
  /**
   * How long to wait at most: milliseconds, or a text such as `"3d"`. It is sent in whole seconds, rounded up. The
   * server refuses more than its maximum.
   */
  readonly timeout?: Duration | undefined;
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
 * What a job is: its slug, the schema of its input and, when it has them, the schema of its output and the errors it
 * declares.
 *
 * @example
 * ```ts
 * import type { JobDefinition } from "@strait/ts";
 * import { z } from "zod";
 *
 * const definition: JobDefinition = { slug: "charge-order", input: z.object({ orderId: z.string() }) };
 * ```
 */
export interface JobDefinition<
  Slug extends string = string,
  In extends AnySchema = AnySchema,
  Out extends AnySchema | undefined = AnySchema | undefined,
  Errors extends readonly AnyDeclaredError[] = readonly AnyDeclaredError[],
> {
  /** What the job does. */
  readonly description?: string | undefined;
  /**
   * The errors the job declares, of `defineError`. A workflow that invokes the job gets them as their classes. In the
   * Effect API the code fails with these and no others.
   */
  readonly errors?: Errors;
  /** The schema of the input. The input is checked before the handler runs. */
  readonly input: In;
  /** A name for people. Default: the slug. */
  readonly name?: string | undefined;
  /**
   * The schema of the output. The output is checked before it is sent, and again by each reader, so the schema must
   * take the JSON of what it gives.
   */
  readonly output?: Out;
  /** The slug of the job in Strait, unique in the project: lowercase letters, digits and dashes. */
  readonly slug: Slug;
}

/**
 * A job, made by `defineJob`. Give it to `serve()` or `createWorker()`, and to `step.invoke`, `ctx.spawn` and
 * `defineApp`, which read its types: what a caller sends, what a reader with the job gets, and the JSON a reader with
 * only its type gets.
 *
 * @example
 * ```ts
 * import { defineJob, type Job } from "@strait/ts";
 * import { z } from "zod";
 *
 * const job: Job<"charge-order", { orderId: string }, { charged: boolean }> = defineJob(
 *   { slug: "charge-order", input: z.object({ orderId: z.string() }) },
 *   async (input) => ({ charged: input.orderId !== "" }),
 * );
 * ```
 */
export interface Job<
  Slug extends string,
  Input,
  Output,
  Errors extends readonly AnyDeclaredError[] = readonly [],
  Json = Jsonified<Output>,
  S extends Starts = "always",
> {
  /** The types of the job, for the compiler only. It is never set. */
  readonly "~types"?: Carried<Slug, Input, Output, Json, Errors, S> | undefined;
  /** What the job does. */
  readonly description: string | undefined;
  /** The errors the job declares. */
  readonly errors: Errors;
  /** The input schema as a Standard Schema, which `serve()` checks the payload with. */
  readonly input: StandardSchemaV1<unknown, unknown>;
  readonly kind: "job";
  /** A name for people. */
  readonly name: string;
  /** The output schema. */
  readonly output: AnySchema | undefined;
  /**
   * Runs one call of `serve()` or `createWorker()` on an input already checked: builds the run context on the run
   * token of the call (or takes the worker's), sends heartbeats and logs, and stops when the server answers
   * `claim_lost` or `run_ended`. `serve()` and `createWorker()` call it; your code does not.
   */
  readonly run: (
    input: unknown,
    ctx: JobContext | RunContext
  ) => Promise<unknown>;
  /** The input schema as an adapter, which `createWorker()` checks the payload with. */
  readonly schema: SchemaAdapter<unknown>;
  /** The slug, as Strait knows it and as `?strait_job=` names it. */
  readonly slug: Slug;
}

/**
 * A job of any input, output and errors. The input is `never`, which every job takes, so nothing read from it is
 * `any`.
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
export type AnyJob = Job<
  string,
  never,
  unknown,
  readonly AnyDeclaredError[],
  unknown,
  Starts
>;
