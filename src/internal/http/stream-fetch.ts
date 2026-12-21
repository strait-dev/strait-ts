/**
 * Server-Sent Events (SSE) streaming primitive.
 *
 * The buffered {@link request} pipeline reads the whole body before
 * returning, so it cannot consume a `text/event-stream`. This helper issues
 * a bare `fetch` with `Accept: text/event-stream`, reads `response.body` as a
 * stream, parses SSE frames, and yields the JSON payload of each `data:`
 * frame. `:` comment/keepalive lines and `event:`-only frames are skipped.
 *
 * @module
 */
import type { FetchLike } from "../../runtime";
import { loadOtel } from "../otel";

/** A parsed SSE `data:` payload (the server frames are JSON objects). */
export type SseMessage = Record<string, unknown>;

export type StreamSseInput = {
  /** Fully-qualified stream URL (including any query parameters). */
  readonly url: string;
  /** Auth + any extra headers to send (Accept is added automatically). */
  readonly headers: Readonly<Record<string, string>>;
  /** Injected fetch implementation (matches the SDK's {@link FetchLike}). */
  readonly fetchImpl: FetchLike;
  /** Aborts the in-flight stream when triggered. */
  readonly signal?: AbortSignal | undefined;
  /**
   * Inject W3C trace context into the stream request when `@opentelemetry/api`
   * is installed and a span is active. Defaults to on; pass `false` to skip.
   */
  readonly tracePropagation?: boolean | undefined;
};

const DATA_PREFIX = "data:";
const CRLF = /\r\n/gu;
const LEADING_SPACE = /^ /u;

/**
 * Opens an SSE stream and yields each `data:` frame's parsed JSON object.
 * Throws when the initial response is not OK. Cancels the underlying body
 * reader on return/throw so the socket is released.
 */
export async function* streamSse({
  url,
  headers,
  fetchImpl,
  signal,
  tracePropagation,
}: StreamSseInput): AsyncGenerator<SseMessage> {
  const requestHeaders: Record<string, string> = {
    ...headers,
    Accept: "text/event-stream",
  };
  // Outbound W3C trace propagation (mirrors the REST client): link the run
  // event stream to the caller's active span. No-op without OTel / a span.
  if (tracePropagation !== false) {
    const otel = await loadOtel();
    if (otel) {
      otel.propagation.inject(otel.context.active(), requestHeaders);
    }
  }
  const response = await fetchImpl(url, {
    method: "GET",
    headers: requestHeaders,
    signal: signal ?? null,
  });

  if (!response.ok) {
    throw new Error(`SSE stream failed: HTTP ${response.status}`);
  }
  const { body } = response;
  if (!body) {
    return;
  }

  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      // biome-ignore lint/performance/noAwaitInLoops: sequential by design
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      buffer += decoder.decode(value, { stream: true }).replace(CRLF, "\n");

      let separator = buffer.indexOf("\n\n");
      while (separator !== -1) {
        const frame = buffer.slice(0, separator);
        buffer = buffer.slice(separator + 2);

        const data = frame
          .split("\n")
          .filter((line) => line.startsWith(DATA_PREFIX))
          .map((line) =>
            line.slice(DATA_PREFIX.length).replace(LEADING_SPACE, "")
          )
          .join("\n");

        if (data.length > 0) {
          try {
            yield JSON.parse(data) as SseMessage;
          } catch {
            // Skip non-JSON data frames rather than tearing down the stream.
          }
        }
        separator = buffer.indexOf("\n\n");
      }
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // Best-effort release; the stream may already be closed.
    }
  }
}
