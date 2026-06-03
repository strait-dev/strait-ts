/**
 * Shared optional-OpenTelemetry loader.
 *
 * `@opentelemetry/api` is an optional peer dependency. This module lazily
 * imports it once and caches the result (`null` when absent), so the serve
 * handler (inbound context extraction) and the HTTP client (outbound context
 * injection) can both use OTel when installed and degrade to no-ops when not.
 *
 * @module
 */
type OtelApi = typeof import("@opentelemetry/api");

// `undefined` = not yet attempted, `null` = absent.
let cached: OtelApi | null | undefined;

/** Loads `@opentelemetry/api` once; resolves to `null` when not installed. */
export const loadOtel = async (): Promise<OtelApi | null> => {
  if (cached !== undefined) {
    return cached;
  }
  try {
    cached = await import("@opentelemetry/api");
  } catch {
    cached = null;
  }
  return cached;
};

/** Test-only hook to reset the cached module handle. */
export const _resetOtelCache = (): void => {
  cached = undefined;
};
