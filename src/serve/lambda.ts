import type { ServeHandlerOptions, ServeRequest } from "./index";
import { createServeHandler } from "./index";
import {
  BodyTooLargeError,
  bodyTooLargeResponse,
  DEFAULT_MAX_BODY_BYTES,
  enforceBufferedBodyLimit,
} from "./internal/read-body";

/**
 * Minimal subset of `APIGatewayProxyEventV2` consumed by the Lambda
 * adapter. Avoids a hard dep on `@types/aws-lambda`.
 */
export type LambdaEvent = {
  readonly requestContext: {
    readonly http: {
      readonly method: string;
      readonly path: string;
    };
  };
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly body?: string | undefined;
  readonly isBase64Encoded?: boolean | undefined;
};

/**
 * Minimal subset of `APIGatewayProxyResultV2` returned by the adapter.
 */
export type LambdaResult = {
  readonly statusCode: number;
  readonly headers: Record<string, string>;
  readonly body: string;
};

/**
 * AWS Lambda (HTTP API / API Gateway v2) adapter for
 * {@link createServeHandler}.
 *
 * @example
 * ```ts
 * import { toLambdaHandler } from "@strait/ts/serve/lambda";
 *
 * export const handler = toLambdaHandler({
 *   jobs: [syncJob],
 *   signingSecret: process.env.STRAIT_SIGNING_SECRET,
 * });
 * ```
 */
export const toLambdaHandler = (
  options: ServeHandlerOptions
): ((event: LambdaEvent) => Promise<LambdaResult>) => {
  const handler = createServeHandler(options);
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;

  return async (event: LambdaEvent): Promise<LambdaResult> => {
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(event.headers)) {
      if (value !== undefined) {
        headers[key.toLowerCase()] = value;
      }
    }

    const rawBody = event.body ?? "";
    const body = event.isBase64Encoded
      ? Buffer.from(rawBody, "base64").toString("utf-8")
      : rawBody;

    try {
      enforceBufferedBodyLimit(body, maxBodyBytes);
    } catch (err) {
      if (err instanceof BodyTooLargeError) {
        const out = bodyTooLargeResponse(err);
        return {
          statusCode: out.status,
          headers: out.headers,
          body: out.body,
        };
      }
      throw err;
    }

    const serveRequest: ServeRequest = {
      method: event.requestContext.http.method,
      url: event.requestContext.http.path,
      headers,
      body,
    };

    const response = await handler(serveRequest);
    return {
      statusCode: response.status,
      headers: response.headers,
      body: response.body,
    };
  };
};
