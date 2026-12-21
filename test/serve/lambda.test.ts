import { toLambdaHandler } from "../../src/serve/lambda";
import { hostSuite } from "./harness";

// AWS Lambda behind an HTTP API (payload v2) with a base64 body, as API Gateway sends a binary body.
// test/serve/edges.test.ts covers the REST (v1) and function URL shapes (SDK-029).
hostSuite(
  "AWS Lambda",
  { call: "SDK-005", refused: "SDK-023" },
  (jobs, secret) => {
    const handler = toLambdaHandler({ jobs, secret });
    return async (request) => {
      const url = new URL(request.url);
      const headers: Record<string, string> = {};
      request.headers.forEach((value, name) => {
        headers[name] = value;
      });
      const result = await handler({
        version: "2.0",
        rawPath: url.pathname,
        rawQueryString: url.search.slice(1),
        headers,
        requestContext: {
          http: { method: request.method },
          domainName: url.host,
        },
        body: Buffer.from(await request.arrayBuffer()).toString("base64"),
        isBase64Encoded: true,
      } as Parameters<typeof handler>[0]);
      const contentType: string | undefined = result.headers["content-type"];
      return {
        status: result.statusCode,
        body: result.body,
        contentType: contentType ?? null,
      };
    };
  }
);
