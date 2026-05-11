/**
 * Shared registration-body builders for the orchestration-only authoring
 * DSL (STR-506). Centralises camelCase → snake_case mapping, derivation
 * of `execution_mode`, and the rule that `endpoint_url` is optional and
 * only emitted when set.
 *
 * @module
 */
import { assertHttpsUrl } from "../internal/url/validate";
import type { SchemaAdapter } from "./types";
import { requireProjectId } from "./utils";

/**
 * Discriminator for the two orchestration modes.
 *
 * - `"http"` — the Strait control plane pushes runs over HTTPS to a
 *   user-hosted endpoint. Requires `endpoint_url`.
 * - `"worker"` — the Strait control plane dispatches runs to a worker
 *   connected over the long-lived bidi gRPC stream. `endpoint_url` is
 *   omitted.
 */
export type ExecutionMode = "http" | "worker";

/**
 * Shape of the subset of {@link DefineJobOptions} (and matching workflow /
 * agent options) consumed by these builders. Kept structural so each
 * authoring entry point can pass its own options object without coupling
 * to a richer type.
 */
export type RegistrationBodyOptions = {
  readonly slug: string;
  readonly name: string;
  readonly projectId?: string;
  readonly endpointUrl?: string;
  readonly executionMode?: ExecutionMode;
  readonly description?: string;
  readonly groupId?: string;
  readonly tags?: Readonly<Record<string, string>>;
  readonly environmentId?: string;
  readonly cron?: string;
  readonly timezone?: string;
  readonly executionWindowCron?: string;
  readonly maxConcurrency?: number;
  readonly rateLimitMax?: number;
  readonly rateLimitWindowSecs?: number;
  readonly maxAttempts?: number;
  readonly retryStrategy?: "exponential" | "fixed";
  readonly retryDelaysSecs?: readonly number[];
  readonly timeoutSecs?: number;
  readonly runTtlSecs?: number;
  readonly dedupWindowSecs?: number;
  readonly webhookUrl?: string;
  readonly webhookSecret?: string;
  readonly fallbackEndpointUrl?: string;
};

/**
 * Derives the {@link ExecutionMode} for a registration body. Explicit
 * `executionMode` always wins; otherwise the mode is `"http"` when an
 * `endpointUrl` is present and `"worker"` when it is not.
 */
export const deriveExecutionMode = (
  options: Pick<RegistrationBodyOptions, "endpointUrl" | "executionMode">
): ExecutionMode => {
  if (options.executionMode) {
    return options.executionMode;
  }
  return options.endpointUrl ? "http" : "worker";
};

/** Snake-case body shape sent to `POST /v1/jobs`. */
export type JobRegistrationBody = {
  readonly project_id: string;
  readonly name: string;
  readonly slug: string;
  readonly execution_mode: ExecutionMode;
  readonly endpoint_url?: string;
  readonly payload_schema?: Readonly<Record<string, unknown>>;
  readonly description?: string;
  readonly group_id?: string;
  readonly tags?: Readonly<Record<string, string>>;
  readonly environment_id?: string;
  readonly cron?: string;
  readonly timezone?: string;
  readonly execution_window_cron?: string;
  readonly max_concurrency?: number;
  readonly rate_limit_max?: number;
  readonly rate_limit_window_secs?: number;
  readonly max_attempts?: number;
  readonly retry_strategy?: string;
  readonly retry_delays_secs?: readonly number[];
  readonly timeout_secs?: number;
  readonly run_ttl_secs?: number;
  readonly dedup_window_secs?: number;
  readonly webhook_url?: string;
  readonly webhook_secret?: string;
  readonly fallback_endpoint_url?: string;
  readonly [key: string]: unknown;
};

/**
 * Builds an object with only the entries whose values are not `undefined`.
 * Lets the registration-body builders stay flat and free of cognitive
 * complexity from repeated conditional spreads.
 */
const compact = (
  entries: ReadonlyArray<readonly [string, unknown]>
): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const [key, value] of entries) {
    if (value !== undefined) {
      out[key] = value;
    }
  }
  return out;
};

/**
 * Builds the snake-case `JobRegistrationBody` for `POST /v1/jobs`.
 * Uses `deriveExecutionMode` and only emits `endpoint_url` when set.
 *
 * @param options - The authoring DSL options (camelCase).
 * @param projectIdOverride - Optional `register({ projectId })` override.
 * @param schema - Resolved {@link SchemaAdapter} (used to emit JSON schema
 *   for the payload, when available).
 */
export const toJobRegistrationBody = (
  options: RegistrationBodyOptions,
  projectIdOverride?: string,
  schema?: SchemaAdapter<unknown>
): JobRegistrationBody => {
  const resolvedProjectId = requireProjectId(
    options.projectId,
    projectIdOverride,
    `defineJob(${options.slug})`
  );

  if (options.endpointUrl !== undefined) {
    assertHttpsUrl(options.endpointUrl, "endpointUrl");
  }
  if (options.webhookUrl !== undefined) {
    assertHttpsUrl(options.webhookUrl, "webhookUrl");
  }
  if (options.fallbackEndpointUrl !== undefined) {
    assertHttpsUrl(options.fallbackEndpointUrl, "fallbackEndpointUrl");
  }

  return {
    project_id: resolvedProjectId,
    name: options.name,
    slug: options.slug,
    execution_mode: deriveExecutionMode(options),
    ...compact([
      ["endpoint_url", options.endpointUrl],
      ["payload_schema", schema?.toJsonSchema?.()],
      ["description", options.description],
      ["group_id", options.groupId],
      ["tags", options.tags],
      ["environment_id", options.environmentId],
      ["cron", options.cron],
      ["timezone", options.timezone],
      ["execution_window_cron", options.executionWindowCron],
      ["max_concurrency", options.maxConcurrency],
      ["rate_limit_max", options.rateLimitMax],
      ["rate_limit_window_secs", options.rateLimitWindowSecs],
      ["max_attempts", options.maxAttempts],
      ["retry_strategy", options.retryStrategy],
      ["retry_delays_secs", options.retryDelaysSecs],
      ["timeout_secs", options.timeoutSecs],
      ["run_ttl_secs", options.runTtlSecs],
      ["dedup_window_secs", options.dedupWindowSecs],
      ["webhook_url", options.webhookUrl],
      ["webhook_secret", options.webhookSecret],
      ["fallback_endpoint_url", options.fallbackEndpointUrl],
    ]),
  };
};

/** Subset of {@link DefineWorkflowOptions} consumed by the workflow builder. */
export type WorkflowRegistrationOptions = {
  readonly slug: string;
  readonly name: string;
  readonly projectId?: string;
  readonly endpointUrl?: string;
  readonly executionMode?: ExecutionMode;
  readonly description?: string;
  readonly tags?: Readonly<Record<string, string>>;
  readonly environmentId?: string;
  readonly maxConcurrentRuns?: number;
  readonly maxParallelSteps?: number;
  readonly timeoutSecs?: number;
  readonly maxAttempts?: number;
  readonly retryStrategy?: "exponential" | "fixed";
  readonly cron?: string;
  readonly timezone?: string;
  readonly webhookUrl?: string;
  readonly webhookSecret?: string;
};

/** Snake-case body shape sent to `POST /v1/workflows`. */
export type WorkflowRegistrationBody = {
  readonly project_id: string;
  readonly name: string;
  readonly slug: string;
  readonly execution_mode: ExecutionMode;
  readonly endpoint_url?: string;
  readonly steps: readonly Readonly<Record<string, unknown>>[];
  readonly description?: string;
  readonly tags?: Readonly<Record<string, string>>;
  readonly environment_id?: string;
  readonly max_concurrent_runs?: number;
  readonly max_parallel_steps?: number;
  readonly timeout_secs?: number;
  readonly max_attempts?: number;
  readonly retry_strategy?: string;
  readonly cron?: string;
  readonly timezone?: string;
  readonly webhook_url?: string;
  readonly webhook_secret?: string;
  readonly [key: string]: unknown;
};

export const toWorkflowRegistrationBody = (
  options: WorkflowRegistrationOptions,
  projectIdOverride: string | undefined,
  steps: readonly Readonly<Record<string, unknown>>[]
): WorkflowRegistrationBody => {
  const resolvedProjectId = requireProjectId(
    options.projectId,
    projectIdOverride,
    `defineWorkflow(${options.slug})`
  );

  if (options.endpointUrl !== undefined) {
    assertHttpsUrl(options.endpointUrl, "endpointUrl");
  }
  if (options.webhookUrl !== undefined) {
    assertHttpsUrl(options.webhookUrl, "webhookUrl");
  }

  const executionMode = deriveExecutionMode(options);

  return {
    project_id: resolvedProjectId,
    name: options.name,
    slug: options.slug,
    execution_mode: executionMode,
    steps,
    ...compact([
      ["endpoint_url", options.endpointUrl],
      ["description", options.description],
      ["tags", options.tags],
      ["environment_id", options.environmentId],
      ["max_concurrent_runs", options.maxConcurrentRuns],
      ["max_parallel_steps", options.maxParallelSteps],
      ["timeout_secs", options.timeoutSecs],
      ["max_attempts", options.maxAttempts],
      ["retry_strategy", options.retryStrategy],
      ["cron", options.cron],
      ["timezone", options.timezone],
      ["webhook_url", options.webhookUrl],
      ["webhook_secret", options.webhookSecret],
    ]),
  };
};
