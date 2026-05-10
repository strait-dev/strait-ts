import {
  createServeHandler,
  type ServeHandlerOptions,
  type ServeRequest,
} from "./index";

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
  readonly body?: string;
  readonly isBase64Encoded?: boolean;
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
