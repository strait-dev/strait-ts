/**
 * Worker observability hooks. Opt-in OpenTelemetry-style tracing.
 *
 * The shapes are deliberately minimal and structurally compatible with
 * `@opentelemetry/api` so callers can pass an OTel tracer directly:
 *
 * @example
 * ```ts
 * import { trace } from "@opentelemetry/api";
 * import { createWorker } from "@strait/ts/worker";
 *
 * const worker = createWorker({
 *   // ...
 *   tracing: { tracer: trace.getTracer("my-worker") },
 * });
 * ```
 *
 * When `tracer` is `undefined` (the default), every span helper is a
 * pass-through that adds zero overhead and pulls in no runtime
 * dependency.
 */

/** Subset of OpenTelemetry's `Attributes` type. */
export type SpanAttributes = Readonly<
  Record<string, string | number | boolean | undefined>
>;

/** Subset of OpenTelemetry's `Span` interface used by the worker. */
export type Span = {
  setAttribute: (key: string, value: string | number | boolean) => unknown;
  setAttributes?: (attributes: SpanAttributes) => unknown;
  setStatus?: (status: {
    code: number;
    message?: string | undefined;
  }) => unknown;
  recordException?: (exception: unknown) => unknown;
  end: () => unknown;
};

/** Subset of OpenTelemetry's `Tracer` interface used by the worker. */
export type Tracer = {
  startActiveSpan: {
    <T>(name: string, fn: (span: Span) => T): T;
    <T>(
      name: string,
      options: { attributes?: SpanAttributes | undefined },
      fn: (span: Span) => T
    ): T;
  };
};

/** Worker tracing hook bundle, attached to {@link WorkerOptions.tracing}. */
export type WorkerTracingHooks = {
  /**
   * Tracer instance used to start spans. When omitted, all worker
   * tracing helpers no-op.
   */
  readonly tracer?: Tracer | undefined;
  /**
   * Attributes added to every span produced by the worker (e.g.
   * `worker.id`, `service.name`).
   */
  readonly attributes?: SpanAttributes | undefined;
};

const STATUS_OK = 1;
const STATUS_ERROR = 2;

/**
 * Wraps `fn` in a span when `hooks.tracer` is configured; otherwise
 * runs `fn` directly. Adds default + caller-supplied attributes,
 * records thrown exceptions, and closes the span.
 */
export const withSpan = <T>(
  hooks: WorkerTracingHooks | undefined,
  name: string,
  attributes: SpanAttributes,
  fn: (span: Span | undefined) => Promise<T> | T
): Promise<T> => {
  if (!hooks?.tracer) {
    return Promise.resolve(fn(undefined));
  }
  const merged: SpanAttributes = { ...hooks.attributes, ...attributes };
  return hooks.tracer.startActiveSpan(
    name,
    { attributes: merged },
    async (span: Span) => {
      try {
        const result = await fn(span);
        span.setStatus?.({ code: STATUS_OK });
        return result;
      } catch (error) {
        // Normalize the exception before recording — raw SDK errors can
        // carry `body` / `cause` fields containing secrets or payloads.
        // The span only needs the class name and a short message.
        const safe = {
          name:
            (error as { constructor?: { name?: string | undefined } } | null)
              ?.constructor?.name ?? "Error",
          message: error instanceof Error ? error.message : String(error),
        };
        span.recordException?.(safe);
        span.setStatus?.({
          code: STATUS_ERROR,
          message: safe.message,
        });
        throw error;
      } finally {
        span.end();
      }
    }
  );
};
