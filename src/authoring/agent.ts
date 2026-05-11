import type { RunContext } from "./job";
import { type DefineJobOptions, defineJob } from "./job";
import type { ExecutionMode } from "./to-registration-body";
import type { SchemaInput } from "./types";

/**
 * Extended run context for agent definitions, adding iteration tracking
 * and cost budget awareness on top of the base {@link RunContext}.
 */
export type AgentRunContext = RunContext & {
  readonly iteration: number;
  readonly accumulatedCostMicrousd: () => number;
  readonly isBudgetExceeded: () => boolean;
};

/**
 * Options for defining a Strait AI agent with cost budgeting,
 * iteration tracking, and automatic checkpointing.
 */
export type DefineAgentOptions<TPayload, TOutput = unknown> = {
  readonly name: string;
  readonly slug: string;
  /**
   * URL where the agent executor is hosted (orchestration via HTTPS push).
   *
   * Optional in 0.3.0+. Omit to run the agent in worker mode, where the
   * Strait control plane dispatches runs over the gRPC bidi stream.
   */
  readonly endpointUrl?: string;
  /**
   * Selects the orchestration mode used by the Strait control plane.
   * Defaults to `"http"` when {@link endpointUrl} is set, otherwise
   * `"worker"`.
   */
  readonly executionMode?: ExecutionMode;
  readonly schema: SchemaInput<TPayload>;
  readonly projectId?: string;
  readonly maxIterations?: number;
  readonly maxCostMicrousd?: number;
  readonly autoCheckpoint?: boolean;
  readonly providerName?: string;
  readonly run: (
    payload: TPayload,
    ctx: AgentRunContext
  ) => Promise<TOutput> | TOutput;
  readonly description?: string;
  readonly tags?: Readonly<Record<string, string>>;
  readonly timeoutSecs?: number;
  readonly maxAttempts?: number;
  readonly retryStrategy?: "exponential" | "fixed";
  readonly onSuccess?: DefineJobOptions<TPayload, TOutput>["onSuccess"];
  readonly onFailure?: DefineJobOptions<TPayload, TOutput>["onFailure"];
  readonly onStart?: DefineJobOptions<TPayload, TOutput>["onStart"];
};

/**
 * Defines an AI agent as a specialized job with built-in cost tracking,
 * iteration counting, and optional automatic checkpointing.
 *
 * Under the hood, this creates a standard job definition (via
 * {@link defineJob}) with agent-tuned defaults: 600s timeout, 5 max
 * attempts, exponential retry, and a `strait.kind: agent` tag.
 *
 * @param options - Agent configuration including the `run` handler,
 *   cost budget, and iteration limits.
 * @returns A job definition with agent-specific context extensions.
 *
 * @example
 * ```ts
 * const agent = defineAgent({
 *   name: "Summarizer",
 *   slug: "summarizer",
 *   endpointUrl: "https://worker.dev/agents/summarize",
 *   schema: zodSchema(z.object({ documentId: z.string() })),
 *   maxCostMicrousd: 500_000,
 *   run: async (payload, ctx) => {
 *     const summary = await generateSummary(payload.documentId, ctx);
 *     return { summary };
 *   },
 * });
 * ```
 */
export const defineAgent = <TPayload, TOutput = unknown>(
  options: DefineAgentOptions<TPayload, TOutput>
) => {
  const maxCost = options.maxCostMicrousd ?? Number.POSITIVE_INFINITY;
  const autoCheckpoint = options.autoCheckpoint ?? true;

  return defineJob<TPayload, TOutput>({
    name: options.name,
    slug: options.slug,
    endpointUrl: options.endpointUrl,
    executionMode: options.executionMode,
    schema: options.schema,
    projectId: options.projectId,
    description: options.description,
    tags: { ...options.tags, "strait.kind": "agent" },
    timeoutSecs: options.timeoutSecs ?? 600,
    maxAttempts: options.maxAttempts ?? 5,
    retryStrategy: options.retryStrategy ?? "exponential",
    onSuccess: options.onSuccess,
    onFailure: options.onFailure,
    onStart: options.onStart,
    run: (payload, ctx) => {
      let accumulatedCost = 0;
      let iteration = 0;

      const agentCtx: AgentRunContext = {
        ...ctx,
        get iteration() {
          return iteration;
        },
        accumulatedCostMicrousd: () => accumulatedCost,
        isBudgetExceeded: () => accumulatedCost >= maxCost,
        reportUsage: ctx.reportUsage
          ? async (usage) => {
              if (usage.costMicrousd) {
                accumulatedCost += usage.costMicrousd;
              }
              await ctx.reportUsage?.(usage);
            }
          : undefined,
        checkpoint: async (state) => {
          iteration++;
          if (autoCheckpoint) {
            await ctx.checkpoint(state);
          }
        },
      };

      return options.run(payload, agentCtx);
    },
  });
};
