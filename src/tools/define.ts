/**
 * `defineTool`: a typed tool a worker serves. The input schema checks every call before the function
 * runs and gives the JSON Schema of the catalog; the output schema checks what the function returns.
 *
 * @module
 */
import type { SchemaInput, SchemaOutput, ToolSchema } from "./schema";

/**
 * What a tool function gets besides its input.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import { defineTool, type ToolContext } from "@strait/ts/worker";
 *
 * const fetchOrder = async (input: { orderId: string }, ctx: ToolContext) =>
 *   (await fetch(`https://shop.example/orders/${input.orderId}`, { signal: ctx.signal })).json();
 * ```
 */
export interface ToolContext {
  /** The call: one attempt of the run. */
  readonly assignmentId: string;
  readonly attempt: number;
  /** When the call must end, if it has a deadline. */
  readonly deadline: Date | undefined;
  /** The same on every attempt of the run: use it to make the tool's side effects happen once. */
  readonly idempotencyKey: string;
  readonly runId: string;
  /** Aborted at the deadline, at the tool's timeout and when the call is canceled. */
  readonly signal: AbortSignal;
}

/**
 * How a tool is described: its name, its schemas and its limits.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import { defineTool } from "@strait/ts/worker";
 *
 * export const lookupOrder = defineTool(
 *   { name: "lookup_order", describe: "Finds an order by id", input: Schema.Struct({ orderId: Schema.String }), output: Schema.Unknown, timeoutMs: 10_000 },
 *   async (input) => ({ id: input.orderId }),
 * );
 * ```
 */
export interface ToolOptions<I extends ToolSchema, O extends ToolSchema> {
  /** A plain sentence about what the tool does, at most 4 KiB. */
  readonly describe?: string | undefined;
  /** Input fields that never reach logs, events or the Record, as JSON Pointers such as `/card/number`; `*` stands for every item of a list. */
  readonly hiddenFields?: readonly string[] | undefined;
  /** The input: a Standard Schema of an object, or an Effect `Schema`. Its JSON Schema goes in the catalog. */
  readonly input: I;
  /** Unique among the worker's tools: 1 to 64 letters, digits, `_` or `-`, as model providers accept. */
  readonly name: string;
  /** The output the function must return. */
  readonly output: O;
  /** How long one call may take, at most 24 hours. Unset: the server's default. */
  readonly timeoutMs?: number | undefined;
}

/**
 * A typed tool, made by {@link defineTool}. Pass it to `createWorker({ tools })`.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import { defineTool, type Tool } from "@strait/ts/worker";
 *
 * const Input = Schema.Struct({ id: Schema.String });
 * const lookup: Tool<typeof Input, typeof Input> = defineTool(
 *   { name: "lookup", input: Input, output: Input },
 *   (input) => input
 * );
 * ```
 */
export interface Tool<I extends ToolSchema, O extends ToolSchema>
  extends ToolOptions<I, O> {
  readonly _tag: "Tool";
  readonly run: (
    input: SchemaOutput<I>,
    ctx: ToolContext
  ) => SchemaInput<O> | Promise<SchemaInput<O>>;
}

/**
 * Any tool, whatever its schemas: the type of the worker's list of tools.
 *
 * @example
 * ```ts
 * import type { AnyTool } from "@strait/ts/worker";
 *
 * const tools: readonly AnyTool[] = [];
 * ```
 */
export interface AnyTool extends ToolOptions<ToolSchema, ToolSchema> {
  readonly _tag: "Tool";
  // `never` takes a function of any input: the input schema decides what reaches it.
  readonly run: (input: never, ctx: ToolContext) => unknown;
}

/**
 * Defines a typed tool. The input and the output take any Standard Schema library (Zod, Valibot,
 * ArkType, Effect Schema); the JSON Schema of the input comes through Standard JSON Schema. The
 * worker checks the tool when it starts, sends it in its catalog, and runs it for each call.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import { createWorker, defineTool } from "@strait/ts/worker";
 *
 * const refundOrder = defineTool(
 *   {
 *     name: "refund_order",
 *     describe: "Refund an order.",
 *     input: Schema.Struct({ orderId: Schema.String }),
 *     output: Schema.Struct({ refundId: Schema.String }),
 *     timeoutMs: 30_000,
 *   },
 *   async ({ orderId }, ctx) => ({ refundId: `${orderId}-${ctx.idempotencyKey}` })
 * );
 *
 * const worker = createWorker({ tools: [refundOrder] });
 * ```
 */
export const defineTool = <I extends ToolSchema, O extends ToolSchema>(
  options: ToolOptions<I, O>,
  run: (
    input: SchemaOutput<I>,
    ctx: ToolContext
  ) => SchemaInput<O> | Promise<SchemaInput<O>>
): Tool<I, O> => ({ ...options, _tag: "Tool", run });
