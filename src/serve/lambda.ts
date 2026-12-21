/**
 * AWS Lambda host adapter for {@link serve}: API Gateway REST (payload v1), HTTP API (payload v2) and
 * function URLs. It builds a Web `Request` from the event, decoding a base64 body to its exact bytes
 * before anything is verified.
 *
 * @module
 */
import type { ServeOptions } from "./index";
import { serve } from "./index";

/**
 * The part of an API Gateway REST event (payload format 1.0) the adapter reads.
 *
 * @example
 * ```ts
 * import type { LambdaEventV1 } from "@strait/ts/serve/lambda";
 *
 * const pathOf = (event: LambdaEventV1) => event.path;
 * ```
 */
export type LambdaEventV1 = {
  readonly httpMethod: string;
  readonly path: string;
  readonly headers?:
    | Readonly<Record<string, string | undefined>>
    | null
    | undefined;
  readonly multiValueHeaders?:
    | Readonly<Record<string, readonly string[] | undefined>>
    | null
    | undefined;
  readonly queryStringParameters?:
    | Readonly<Record<string, string | undefined>>
    | null
    | undefined;
  readonly multiValueQueryStringParameters?:
    | Readonly<Record<string, readonly string[] | undefined>>
    | null
    | undefined;
  readonly body?: string | null | undefined;
  readonly isBase64Encoded?: boolean | undefined;
};

/**
 * The part of an HTTP API event (payload format 2.0) or a function URL event the adapter reads.
 *
 * @example
 * ```ts
 * import type { LambdaEventV2 } from "@strait/ts/serve/lambda";
 *
 * const pathOf = (event: LambdaEventV2) => event.rawPath;
 * ```
 */
export type LambdaEventV2 = {
  readonly rawPath: string;
  readonly rawQueryString?: string | undefined;
  readonly headers?: Readonly<Record<string, string | undefined>> | undefined;
  readonly requestContext: {
    readonly http: { readonly method: string };
    readonly domainName?: string | undefined;
  };
  readonly body?: string | undefined;
  readonly isBase64Encoded?: boolean | undefined;
};

/**
 * Any event the adapter takes.
 *
 * @example
 * ```ts
 * import { toLambdaHandler, type LambdaEvent } from "@strait/ts/serve/lambda";
 *
 * const handle = toLambdaHandler({ jobs: [] });
 * export const handler = (event: LambdaEvent) => handle(event);
 * ```
 */
export type LambdaEvent = LambdaEventV1 | LambdaEventV2;

/**
 * The result the adapter returns; every Lambda HTTP integration reads it.
 *
 * @example
 * ```ts
 * import { toLambdaHandler, type LambdaResult } from "@strait/ts/serve/lambda";
 *
 * const handle = toLambdaHandler({ jobs: [] });
 * export const handler = async (event: Parameters<typeof handle>[0]): Promise<LambdaResult> => handle(event);
 * ```
 */
export type LambdaResult = {
  readonly statusCode: number;
  readonly headers: Record<string, string>;
  readonly body: string;
  readonly isBase64Encoded: boolean;
};

const isV2 = (event: LambdaEvent): event is LambdaEventV2 => "rawPath" in event;

const decodeBody = (
  body: string | null | undefined,
  base64: boolean | undefined
): Uint8Array | string | undefined => {
  if (body === undefined || body === null || body === "") {
    return;
  }
  if (!base64) {
    return body;
  }
  const binary = atob(body);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
};

const headersOf = (event: LambdaEvent): Headers => {
  const headers = new Headers();
  if (!isV2(event) && event.multiValueHeaders) {
    for (const [name, values] of Object.entries(event.multiValueHeaders)) {
      for (const value of values ?? []) {
        headers.append(name, value);
      }
    }
  }
  for (const [name, value] of Object.entries(event.headers ?? {})) {
    if (value !== undefined && !headers.has(name)) {
      headers.set(name, value);
    }
  }
  return headers;
};

const queryOf = (event: LambdaEventV1): string => {
  const query = new URLSearchParams();
  if (event.multiValueQueryStringParameters) {
    for (const [name, values] of Object.entries(
      event.multiValueQueryStringParameters
    )) {
      for (const value of values ?? []) {
        query.append(name, value);
      }
    }
  } else {
    for (const [name, value] of Object.entries(
      event.queryStringParameters ?? {}
    )) {
      if (value !== undefined) {
        query.append(name, value);
      }
    }
  }
  return query.toString();
};

/** Builds the Web `Request` of a Lambda event, with the exact body bytes. */
const lambdaRequest = (event: LambdaEvent): Request => {
  const headers = headersOf(event);
  const host =
    headers.get("host") ??
    (isV2(event) ? event.requestContext.domainName : undefined) ??
    "lambda.local";
  const method = isV2(event)
    ? event.requestContext.http.method
    : event.httpMethod;
  const path = isV2(event) ? event.rawPath : event.path;
  const query = isV2(event) ? (event.rawQueryString ?? "") : queryOf(event);
  const body =
    method === "GET" || method === "HEAD"
      ? undefined
      : decodeBody(event.body, event.isBase64Encoded);
  return new Request(
    `https://${host}${path}${query === "" ? "" : `?${query}`}`,
    {
      method,
      headers,
      ...(body === undefined ? {} : { body: body as BodyInit }),
    }
  );
};

/**
 * Wraps {@link serve} as a Lambda handler for API Gateway REST and HTTP APIs and function URLs.
 *
 * @example
 * ```ts
 * import { toLambdaHandler } from "@strait/ts/serve/lambda";
 * import { sendEmail } from "./jobs";
 *
 * export const handler = toLambdaHandler({ jobs: [sendEmail] });
 * ```
 */
export const toLambdaHandler = (
  options: ServeOptions
): ((event: LambdaEvent) => Promise<LambdaResult>) => {
  const handler = serve(options);
  return async (event) => {
    const response = await handler(lambdaRequest(event));
    const headers: Record<string, string> = {};
    response.headers.forEach((value, name) => {
      headers[name] = value;
    });
    return {
      statusCode: response.status,
      headers,
      body: await response.text(),
      isBase64Encoded: false,
    };
  };
};
