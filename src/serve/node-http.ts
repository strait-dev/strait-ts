/**
 * Shared by the host adapters on Node's HTTP server (Express, Next.js Pages): build a Web `Request` from
 * an incoming message with its exact body bytes, and write a Web `Response` back. A body that a JSON
 * parser already consumed is never serialized again: the signature covers the bytes Strait sent, and
 * serializing a parsed body would only pass when the key order happens to match.
 *
 * @module
 */
import type { LoggerOption } from "../log/logger";
import { makeLog } from "../log/logger";
import { concat } from "./body";
import { Limit } from "./protocol";

/** The part of Node's `IncomingMessage` the adapters read, with what body parsers leave on it. */
export type NodeRequest = AsyncIterable<Uint8Array | string> & {
  readonly method?: string | undefined;
  readonly url?: string | undefined;
  readonly originalUrl?: string | undefined;
  readonly headers: Readonly<
    Record<string, string | readonly string[] | undefined>
  >;
  /** What a body parser left: a `Buffer` from a raw parser, a string from a text parser, an object from a JSON parser. */
  readonly body?: unknown;
  /** The raw body some setups keep next to a parsed one (`verify` of body-parser). */
  readonly rawBody?: Uint8Array | string | undefined;
  readonly readableEnded?: boolean | undefined;
};

/** The part of Node's `ServerResponse` the adapters write. */
export type NodeResponse = {
  statusCode: number;
  setHeader: (name: string, value: string) => unknown;
  end: (body?: Uint8Array) => unknown;
};

const encoder = new TextEncoder();

/** The body bytes of `req`, or `undefined` when a parser consumed them and kept no raw copy. */
const rawBody = async (req: NodeRequest): Promise<Uint8Array | undefined> => {
  if (req.rawBody !== undefined) {
    return typeof req.rawBody === "string"
      ? encoder.encode(req.rawBody)
      : req.rawBody;
  }
  if (req.body instanceof Uint8Array) {
    return req.body;
  }
  if (typeof req.body === "string") {
    return encoder.encode(req.body);
  }
  const parsed = req.body !== undefined && req.body !== null;
  if (
    parsed &&
    (req.readableEnded === true || Object.keys(req.body as object).length > 0)
  ) {
    return;
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of req) {
    // Past the limit nothing is kept, and serve() refuses the call by its size. Leaving the loop would close the
    // connection before the answer.
    if (size <= Limit.callBytes) {
      const bytes = typeof chunk === "string" ? encoder.encode(chunk) : chunk;
      size += bytes.length;
      chunks.push(bytes);
    }
  }
  return concat(chunks);
};

const headersOf = (req: NodeRequest) => {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (typeof value === "string") {
      headers.set(name, value);
    } else if (value !== undefined) {
      for (const each of value) {
        headers.append(name, each);
      }
    }
  }
  return headers;
};

/** The Web `Request` of a Node request, or `undefined` when its raw body is gone. */
export const nodeRequest = async (
  req: NodeRequest
): Promise<Request | undefined> => {
  const method = req.method ?? "POST";
  const body =
    method === "GET" || method === "HEAD"
      ? new Uint8Array()
      : await rawBody(req);
  if (body === undefined) {
    return;
  }
  const headers = headersOf(req);
  const host = headers.get("host") ?? "localhost";
  const url = new URL(req.originalUrl ?? req.url ?? "/", `http://${host}`);
  return new Request(url, {
    method,
    headers,
    ...(method === "GET" || method === "HEAD"
      ? {}
      : { body: body as BodyInit }),
  });
};

/** Writes a Web `Response` to a Node response. */
export const writeNodeResponse = async (
  response: Response,
  res: NodeResponse
) => {
  res.statusCode = response.status;
  response.headers.forEach((value, name) => {
    res.setHeader(name, value);
  });
  res.end(new Uint8Array(await response.arrayBuffer()));
};

/**
 * The answer when a body parser consumed the raw body: 500, so Strait retries after the fix, with the fix
 * in the body and in the host's log.
 */
export const rawBodyGone = (
  host: string,
  fix: string,
  logger: LoggerOption | undefined
) => {
  const message = `serve() on ${host} got a body that a JSON parser already parsed, so the signature cannot be checked on the bytes Strait sent. ${fix}`;
  makeLog(logger, () => [])({
    level: "error",
    event: "notice",
    code: "strait.raw_body_missing",
    message,
  });
  return Response.json(
    { error: { code: "strait.raw_body_missing", message } },
    { status: 500 }
  );
};
