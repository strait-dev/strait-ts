import type { Schema } from "effect";

/** HTTP methods supported by the Strait API. */
export type HttpMethod = "DELETE" | "GET" | "PATCH" | "POST" | "PUT";

/** Primitive types accepted as query parameter values. */
export type QueryPrimitive = boolean | number | string;

/**
 * Options bag for a single HTTP request through the SDK transport layer.
 *
 * Generic parameters allow callers to supply typed request and response
 * schemas for runtime validation.
 */
export type HttpRequestOptions<ReqBody = unknown, RespBody = unknown> = {
  readonly method: HttpMethod;
  readonly path: string;
  readonly query?: Readonly<Record<string, QueryPrimitive | null | undefined>>;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: ReqBody;
  readonly successStatus?: readonly number[];
  readonly requestSchema?: Schema.Schema<ReqBody>;
  readonly responseSchema?: Schema.Schema<RespBody>;
  /** Optional AbortSignal to cancel the request. Combined with timeout signal. */
  readonly signal?: AbortSignal;
};
