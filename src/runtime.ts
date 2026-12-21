import { Context, Effect, Layer, Logger, References, Schema } from "effect";
import type { CircuitBreaker } from "./composition/circuit-breaker";
import { createCircuitBreaker } from "./composition/circuit-breaker";
import type { StraitClientConfig, StraitClientConfigInput } from "./config";
import { normalizeBaseUrl, StraitClientConfigSchema } from "./config";
import { ValidationError } from "./errors";

/**
 * Minimal fetch-compatible function signature used throughout the SDK.
 *
 * Matches the global `fetch` API so callers can supply the built-in
 * implementation or a custom replacement for testing / environments without
 * a native fetch (older Node.js, service workers, etc.).
 */
export type FetchLike = (
  input: RequestInfo | URL,
  init?: RequestInit
) => Promise<Response>;

/**
 * Runtime context required by every SDK operation.
 *
 * Carries the validated client configuration and the `fetch` implementation
 * used for all HTTP calls.
 */
export type StraitRuntime = {
  readonly config: StraitClientConfig;
  readonly fetch: FetchLike;
  /**
   * Per-runtime circuit breaker. Built once at runtime construction
   * when `config.circuitBreaker` is set; `undefined` means no breaker.
   */
  readonly circuitBreaker?: CircuitBreaker | undefined;
};

/**
 * Effect context tag for the SDK runtime.
 *
 * The runtime is pure infrastructure injected at the application boundary:
 * it has no business logic and no dependencies of its own.
 */
export class StraitRuntimeTag extends Context.Service<
  StraitRuntimeTag,
  StraitRuntime
>()("StraitRuntime") {}

const decodeConfig = Schema.decodeUnknownEffect(StraitClientConfigSchema);

const withCircuitBreaker = (
  circuitBreaker: CircuitBreaker | undefined
): { readonly circuitBreaker?: CircuitBreaker | undefined } =>
  circuitBreaker ? { circuitBreaker } : {};

/**
 * Validates raw configuration input and produces a fully resolved
 * {@link StraitRuntime}.
 *
 * Returns an `Effect` that fails with {@link ValidationError} if the
 * input does not match {@link StraitClientConfigSchema}.
 */
export const createRuntime = (
  input: StraitClientConfigInput,
  options?: {
    readonly fetch?: FetchLike | undefined;
    readonly circuitBreaker?: CircuitBreaker | undefined;
  }
): Effect.Effect<StraitRuntime, ValidationError, never> =>
  decodeConfig(input).pipe(
    Effect.map((decoded) => ({
      config: {
        ...decoded,
        baseUrl: normalizeBaseUrl(decoded.baseUrl),
      },
      fetch: options?.fetch ?? globalThis.fetch,
      ...withCircuitBreaker(
        options?.circuitBreaker ??
          (decoded.circuitBreaker
            ? createCircuitBreaker(decoded.circuitBreaker)
            : undefined)
      ),
    })),
    Effect.catchTag("SchemaError", (cause) => {
      const formatted = cause.message;
      return Effect.fail(
        new ValidationError({
          message: formatted,
          issues: [formatted],
        })
      );
    })
  );

/**
 * Creates an Effect {@link Layer} that provides {@link StraitRuntimeTag}
 * from raw configuration input.
 */
export const runtimeLayer = (
  input: StraitClientConfigInput,
  options?: {
    readonly fetch?: FetchLike | undefined;
    readonly circuitBreaker?: CircuitBreaker | undefined;
  }
): Layer.Layer<StraitRuntimeTag, ValidationError, never> =>
  Layer.effect(StraitRuntimeTag, createRuntime(input, options));

/**
 * Provides the SDK runtime to an effect, eliminating the
 * {@link StraitRuntimeTag} requirement from its context.
 *
 * This is the primary entry point used by `createClient` to bind
 * operations to a concrete configuration.
 */
export const provideRuntime = <A, E, R>(
  effect: Effect.Effect<A, E, R | StraitRuntimeTag>,
  input: StraitClientConfigInput,
  options?: {
    readonly fetch?: FetchLike | undefined;
    readonly logger?: Logger.Logger<unknown, unknown> | undefined;
    readonly circuitBreaker?: CircuitBreaker | undefined;
  }
): Effect.Effect<A, E | ValidationError, Exclude<R, StraitRuntimeTag>> => {
  const runtimeProvided = Effect.provide(effect, runtimeLayer(input, options));
  const withLogger =
    options?.logger || input.debug
      ? Effect.provide(
          runtimeProvided,
          Logger.layer([options?.logger ?? Logger.consoleStructured])
        )
      : runtimeProvided;

  return input.debug
    ? Effect.provideService(withLogger, References.MinimumLogLevel, "Debug")
    : withLogger;
};
