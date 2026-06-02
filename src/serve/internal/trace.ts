/**
 * Optional OpenTelemetry context propagation for the serve handler.
 *
 * The Strait server stamps each push delivery with W3C trace headers
 * (`traceparent`/`tracestate`/`baggage`). When `@opentelemetry/api` is
 * installed, {@link runWithExtractedContext} extracts that context and runs
 * the job handler inside it, so spans the handler creates link back to the
 * server trace. When the package is absent, it degrades to calling the
 * handler directly — `@opentelemetry/api` is an optional peer dependency,
 * so the core serve path must never hard-require it.
 */
import type { TraceContext } from "../../authoring/job";

type OtelApi = typeof import("@opentelemetry/api");

// Cached module handle: `undefined` = not yet attempted, `null` = absent.
let otelApi: OtelApi | null | undefined;

const loadOtel = async (): Promise<OtelApi | null> => {
  if (otelApi !== undefined) {
    return otelApi;
  }
  try {
    otelApi = await import("@opentelemetry/api");
  } catch {
    otelApi = null;
  }
  return otelApi;
};

/** Test-only hook to reset the cached module handle. */
export const _resetOtelCache = (): void => {
  otelApi = undefined;
};

/**
 * Runs `fn` inside the trace context extracted from `trace`. Falls back to
 * calling `fn` directly when no trace context is present or
 * `@opentelemetry/api` is not installed.
 */
export const runWithExtractedContext = async <T>(
  trace: TraceContext | undefined,
  fn: () => Promise<T>
): Promise<T> => {
  if (!trace?.traceparent) {
    return fn();
  }
  const api = await loadOtel();
  if (!api) {
    return fn();
  }
  // W3C carrier: only the standard keys the default propagator understands.
  const carrier: Record<string, string> = { traceparent: trace.traceparent };
  if (trace.tracestate) {
    carrier.tracestate = trace.tracestate;
  }
  if (trace.baggage) {
    carrier.baggage = trace.baggage;
  }
  const extracted = api.propagation.extract(api.context.active(), carrier);
  return api.context.with(extracted, fn);
};
