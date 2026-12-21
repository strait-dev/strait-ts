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

/**
 * Configuration for the Strait OpenTelemetry integration.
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
 * import { NodeSdk } from "@effect/opentelemetry";
 * import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
 * import { BatchSpanProcessor } from "@opentelemetry/sdk-trace-node";
 * import { createOtelConfig } from "@strait/ts/otel";
 *
 * const config = createOtelConfig({
 *   serviceName: "my-worker",
 *   traceEndpoint: "http://localhost:4318/v1/traces",
 * });
 *
 * const OtelLive = NodeSdk.layer(() => ({
 *   resource: { serviceName: config.serviceName },
 *   spanProcessor: new BatchSpanProcessor(
 *     new OTLPTraceExporter({ url: config.traceEndpoint }),
 *   ),
 * }));
 *
 * // Provide OtelLive to your Effect runtime to enable tracing
 * ```
 */
export const createOtelConfig = (
  options?: StraitOtelConfig
): Required<Pick<StraitOtelConfig, "serviceName">> & StraitOtelConfig => {
  const traceEndpoint =
    options?.traceEndpoint ?? "http://localhost:4318/v1/traces";
  const metricsEndpoint =
    options?.metricsEndpoint ?? "http://localhost:4318/v1/metrics";

  if (
    typeof process !== "undefined" &&
    process.env?.NODE_ENV === "production" &&
    (options?.traceEndpoint === undefined ||
      options.metricsEndpoint === undefined)
  ) {
    process.stderr?.write(
      "[strait/otel] NODE_ENV=production but OTLP endpoint defaults to http://localhost:4318. " +
        "Pass explicit traceEndpoint/metricsEndpoint or unset to disable.\n"
    );
  }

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
