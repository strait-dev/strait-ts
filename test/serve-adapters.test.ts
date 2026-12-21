import { describe, expect, test } from "bun:test";

import { computeWebhookSignatureWithTimestamp } from "../src/node/webhooks";
import { toCloudflareHandler } from "../src/serve/cloudflare";
import type { ExpressRequest, ExpressResponse } from "../src/serve/express";
import { toExpressHandler } from "../src/serve/express";
import type { LambdaEvent } from "../src/serve/lambda";
import { toLambdaHandler } from "../src/serve/lambda";
import { toNetlifyHandler } from "../src/serve/netlify";
import { toVercelHandler } from "../src/serve/vercel";

const SECRET = "adapter-secret";
const echoJob = {
  slug: "echo",
  run: (payload: unknown) => ({ echoed: payload }),
};

const buildSignedFetchRequest = (
  payload: unknown
): { request: Request; raw: string; timestamp: string } => {
  const raw = JSON.stringify(payload);
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const sig = computeWebhookSignatureWithTimestamp(timestamp, raw, SECRET);
  return {
    raw,
    timestamp,
    request: new Request("https://example.com/api/strait", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-run-id": "r1",
        "x-job-slug": "echo",
        "x-strait-signature": sig,
        "x-strait-timestamp": timestamp,
      },
      body: raw,
    }),
  };
};

describe("serve adapters (signed happy-path)", () => {
  test("toVercelHandler", async () => {
    const handler = toVercelHandler({ jobs: [echoJob], signingSecret: SECRET });
    const { request } = buildSignedFetchRequest({ hello: "vercel" });
    const res = await handler(request);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      output: { echoed: { hello: "vercel" } },
    });
  });

  test("toCloudflareHandler", async () => {
    const handler = toCloudflareHandler({
      jobs: [echoJob],
      signingSecret: SECRET,
    });
    const { request } = buildSignedFetchRequest({ hello: "cf" });
    const res = await handler(request);
    expect(res.status).toBe(200);
  });

  test("toNetlifyHandler", async () => {
    const handler = toNetlifyHandler({
      jobs: [echoJob],
      signingSecret: SECRET,
    });
    const { request } = buildSignedFetchRequest({ hello: "netlify" });
    const res = await handler(request);
    expect(res.status).toBe(200);
  });

  test("toLambdaHandler", async () => {
    const handler = toLambdaHandler({
      jobs: [echoJob],
      signingSecret: SECRET,
    });

    const raw = JSON.stringify({ hello: "lambda" });
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const sig = computeWebhookSignatureWithTimestamp(timestamp, raw, SECRET);

    const event: LambdaEvent = {
      requestContext: { http: { method: "POST", path: "/api/strait" } },
      headers: {
        "content-type": "application/json",
        "x-run-id": "r1",
        "x-job-slug": "echo",
        "x-strait-signature": sig,
        "x-strait-timestamp": timestamp,
      },
      body: raw,
    };

    const result = await handler(event);
    expect(result.statusCode).toBe(200);
    expect(JSON.parse(result.body)).toMatchObject({
      output: { echoed: { hello: "lambda" } },
    });
  });

  test("toExpressHandler", async () => {
    const handler = toExpressHandler({
      jobs: [echoJob],
      signingSecret: SECRET,
    });

    const raw = JSON.stringify({ hello: "express" });
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const sig = computeWebhookSignatureWithTimestamp(timestamp, raw, SECRET);

    const req: ExpressRequest = {
      method: "POST",
      originalUrl: "/api/strait",
      headers: {
        "content-type": "application/json",
        "x-run-id": "r1",
        "x-job-slug": "echo",
        "x-strait-signature": sig,
        "x-strait-timestamp": timestamp,
      },
      rawBody: raw,
    };

    let status = 0;
    let sent = "";
    const headers: Record<string, string> = {};
    const res: ExpressResponse = {
      status: (code: number) => {
        status = code;
        return res;
      },
      setHeader: (name: string, value: string) => {
        headers[name] = value;
      },
      send: (body: string) => {
        sent = body;
      },
    };

    await handler(req, res, () => undefined);
    expect(status).toBe(200);
    expect(JSON.parse(sent)).toMatchObject({
      output: { echoed: { hello: "express" } },
    });
  });
});
