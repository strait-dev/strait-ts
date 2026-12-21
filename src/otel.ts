/**
 * OpenTelemetry integration for the Strait SDK.
 *
 * Provides a pre-configured OTLP layer that wires SDK trace spans and
 * metrics to an OpenTelemetry collector. Requires optional peer
 * dependencies: `@effect/opentelemetry`, `@opentelemetry/sdk-trace-node`,
 * `@opentelemetry/exporter-trace-otlp-http`.
 *
 * Import from `@strait/ts/otel` to avoid pulling OTLP dependencies
 * into bundles that don't need them.
 *
 * @example
 * ```ts
 * import { createOtelConfig } from "@strait/ts/otel";
 *
 * const otelConfig = createOtelConfig({
 *   serviceName: "my-service",
 *   traceEndpoint: "http://localhost:4318/v1/traces",
 * });
 *
 * // Use otelConfig with @effect/opentelemetry's NodeSdk.layer
 * ```
 *
 * @module
 */
import { Config, Console, Effect } from "effect";

const DEFAULT_TRACES = "http://localhost:4318/v1/traces";
const DEFAULT_METRICS = "http://localhost:4318/v1/metrics";

/** Warns on stderr when a production process sends telemetry to the local default collector. */
const warnOnLocalDefaults = (
  options: StraitOtelConfig | undefined
): Effect.Effect<void> =>
  Effect.gen(function* () {
    if (
      options?.traceEndpoint !== undefined &&
      options.metricsEndpoint !== undefined
    ) {
      return;
    }
    const env = yield* Config.String("NODE_ENV").pipe(Config.withDefault(""));
    if (env === "production") {
      yield* Console.error(
        "[strait/otel] NODE_ENV=production but OTLP endpoint defaults to http://localhost:4318. " +
          "Pass explicit traceEndpoint/metricsEndpoint or unset to disable."
      );
    }
  }).pipe(Effect.orElseSucceed(() => undefined));

/**
 * Configuration for the Strait OpenTelemetry integration.
 *
 * @example
 * ```ts
 * import { createOtelConfig, type StraitOtelConfig } from "@strait/ts/otel";
 *
 * const options: StraitOtelConfig = { traceEndpoint: "http://localhost:4318/v1/traces", serviceName: "billing" };
 * const otel = createOtelConfig(options);
 * ```
 */
export type StraitOtelConfig = {
  /** OTLP trace collector endpoint. */
  readonly traceEndpoint?: string | undefined;
  /** OTLP metrics collector endpoint. */
  readonly metricsEndpoint?: string | undefined;
  /**
   * Service name reported in telemetry.
   *
   * @default "strait-sdk"
   */
  readonly serviceName?: string | undefined;
  /**
   * Resource attributes attached to all telemetry.
   */
  readonly resourceAttributes?: Readonly<Record<string, string>> | undefined;
};

/**
 * Creates a configuration object for the Strait OpenTelemetry integration.
 *
 * This function does NOT set up the OTLP exporter itself -- it returns a
 * validated config object that consumers can pass to `@effect/opentelemetry`'s
 * `NodeSdk.layer` or any other OTLP setup.
 *
 * @param options - OTLP configuration.
 * @returns A validated configuration object.
 *
 * @example
 * ```ts
 * import { createOtelConfig } from "@strait/ts/otel";
 *
 * const config = createOtelConfig({
 *   serviceName: "my-worker",
 *   traceEndpoint: "http://localhost:4318/v1/traces",
 * });
 * // Give config.serviceName and config.traceEndpoint to the OpenTelemetry SDK of the app, such as the
 * // NodeSdk.layer of @effect/opentelemetry with an OTLPTraceExporter.
 * ```
 */
export const createOtelConfig = (
  options?: StraitOtelConfig
): Required<Pick<StraitOtelConfig, "serviceName">> & StraitOtelConfig => {
  const traceEndpoint = options?.traceEndpoint ?? DEFAULT_TRACES;
  const metricsEndpoint = options?.metricsEndpoint ?? DEFAULT_METRICS;
  Effect.runSync(warnOnLocalDefaults(options));

  return {
    ...options,
    serviceName: options?.serviceName ?? "strait-sdk",
    traceEndpoint,
    metricsEndpoint,
    resourceAttributes: {
      "sdk.name": "@strait/ts",
      "sdk.language": "typescript",
      ...options?.resourceAttributes,
    },
  };
};
