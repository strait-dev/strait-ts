/**
 * Shared body-reading helpers for the serve adapters. Enforces a
 * per-request byte cap so a malicious or buggy caller can't pin
 * memory by streaming a multi-gigabyte payload through the handler.
 *
 * The cap is applied two ways:
 *
 *   1. If `Content-Length` is present and exceeds `maxBytes`, reject
 *      immediately without reading the body (cheap early-out).
 *   2. Otherwise stream the body and bail as soon as the accumulated
 *      byte count exceeds `maxBytes`.
 *
 * @module
 */

/** Default maximum body size accepted by serve adapters: 1 MiB. */
export const DEFAULT_MAX_BODY_BYTES = 1_048_576;

export class BodyTooLargeError extends Error {
  readonly maxBytes: number;
  readonly received: number | "unknown";

  constructor(maxBytes: number, received: number | "unknown") {
    super(
      `request body exceeds maximum size of ${maxBytes} bytes (received ${received === "unknown" ? "more than the limit" : `${received} bytes`})`
    );
    this.name = "BodyTooLargeError";
    this.maxBytes = maxBytes;
    this.received = received;
  }
}

const getContentLength = (
  headers:
    | { get: (name: string) => string | null }
    | Readonly<Record<string, string | string[] | undefined>>
): number | undefined => {
  if (typeof (headers as { get?: unknown | undefined }).get === "function") {
    const raw = (headers as { get: (name: string) => string | null }).get(
      "content-length"
    );
    if (raw === null) {
      return;
    }
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  const record = headers as Readonly<
    Record<string, string | string[] | undefined>
  >;
  const raw = record["content-length"] ?? record["Content-Length"];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === undefined) {
    return;
  }
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : undefined;
};

/**
 * Reads a `Request`'s body as a UTF-8 string while enforcing a byte
 * cap. Throws {@link BodyTooLargeError} when the body exceeds the cap.
 *
 * Works in any Web Fetch runtime (Bun, Cloudflare Workers, Vercel,
 * Netlify, Hono, SvelteKit, …).
 */
export const readRequestBodyWithLimit = async (
  request: Request,
  maxBytes: number
): Promise<string> => {
  const declared = getContentLength(request.headers);
  if (declared !== undefined && declared > maxBytes) {
    throw new BodyTooLargeError(maxBytes, declared);
  }

  if (!request.body) {
    return await request.text();
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    // biome-ignore lint/performance/noAwaitInLoops: sequential by design
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    if (!value) {
      continue;
    }
    total += value.byteLength;
    if (total > maxBytes) {
      try {
        await reader.cancel();
      } catch {
        // ignore cancellation errors
      }
      throw new BodyTooLargeError(maxBytes, "unknown");
    }
    chunks.push(value);
  }

  return new TextDecoder("utf-8").decode(concatChunks(chunks, total));
};

const concatChunks = (
  chunks: readonly Uint8Array[],
  total: number
): Uint8Array => {
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
};

/**
 * Enforces the byte cap on a pre-buffered body (string or Buffer).
 * Used by adapters that receive the body already materialised
 * (Express + raw middleware, Fastify + raw-body, Lambda event).
 */
export const enforceBufferedBodyLimit = (
  body: string | Buffer,
  maxBytes: number
): void => {
  const size =
    typeof body === "string" ? Buffer.byteLength(body, "utf-8") : body.length;
  if (size > maxBytes) {
    throw new BodyTooLargeError(maxBytes, size);
  }
};

/** Builds the `413 Payload Too Large` JSON response. */
export const bodyTooLargeResponse = (
  err: BodyTooLargeError
): { status: number; headers: Record<string, string>; body: string } => ({
  status: 413,
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    error: "Request body too large",
    maxBytes: err.maxBytes,
  }),
});
