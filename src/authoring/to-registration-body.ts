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
  readonly projectId?: string | undefined;
  readonly endpointUrl?: string | undefined;
  readonly executionMode?: ExecutionMode | undefined;
  readonly description?: string | undefined;
  readonly groupId?: string | undefined;
  readonly tags?: Readonly<Record<string, string>> | undefined;
  readonly environmentId?: string | undefined;
  readonly cron?: string | undefined;
  readonly timezone?: string | undefined;
  readonly executionWindowCron?: string | undefined;
  readonly maxConcurrency?: number | undefined;
  readonly rateLimitMax?: number | undefined;
  readonly rateLimitWindowSecs?: number | undefined;
  readonly maxAttempts?: number | undefined;
  readonly retryStrategy?: "exponential" | "fixed" | undefined;
  readonly retryDelaysSecs?: readonly number[] | undefined;
  readonly timeoutSecs?: number | undefined;
  readonly runTtlSecs?: number | undefined;
  readonly dedupWindowSecs?: number | undefined;
  readonly webhookUrl?: string | undefined;
  readonly webhookSecret?: string | undefined;
  readonly fallbackEndpointUrl?: string | undefined;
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
  readonly endpoint_url?: string | undefined;
  readonly payload_schema?: Readonly<Record<string, unknown>> | undefined;
  readonly description?: string | undefined;
  readonly group_id?: string | undefined;
  readonly tags?: Readonly<Record<string, string>> | undefined;
  readonly environment_id?: string | undefined;
  readonly cron?: string | undefined;
  readonly timezone?: string | undefined;
  readonly execution_window_cron?: string | undefined;
  readonly max_concurrency?: number | undefined;
  readonly rate_limit_max?: number | undefined;
  readonly rate_limit_window_secs?: number | undefined;
  readonly max_attempts?: number | undefined;
  readonly retry_strategy?: string | undefined;
  readonly retry_delays_secs?: readonly number[] | undefined;
  readonly timeout_secs?: number | undefined;
  readonly run_ttl_secs?: number | undefined;
  readonly dedup_window_secs?: number | undefined;
  readonly webhook_url?: string | undefined;
  readonly webhook_secret?: string | undefined;
  readonly fallback_endpoint_url?: string | undefined;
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
