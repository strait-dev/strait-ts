import { describe, expect, test } from "bun:test";

import { computeWebhookSignatureWithTimestamp } from "../src/node/webhooks";
import type { LambdaEvent } from "../src/serve/lambda";
import { toLambdaHandler } from "../src/serve/lambda";

const SECRET = "lambda-b64-secret";

const echoJob = {
  slug: "echo",
  run: (payload: unknown) => ({ echoed: payload }),
};

const buildEvent = (
  rawBody: string,
  isBase64: boolean,
  ts: string,
  sig: string
): LambdaEvent => ({
  requestContext: { http: { method: "POST", path: "/api/strait" } },
  headers: {
    "content-type": "application/json",
    "x-run-id": "r1",
    "x-job-slug": "echo",
    "x-strait-signature": sig,
    "x-strait-timestamp": ts,
  },
  body: rawBody,
  isBase64Encoded: isBase64,
});

describe("toLambdaHandler — isBase64Encoded body", () => {
  test("base64-encoded body is decoded before HMAC verification", async () => {
    const handler = toLambdaHandler({
      jobs: [echoJob],
      signingSecret: SECRET,
    });

    const raw = JSON.stringify({ hello: "lambda-b64" });
    const ts = Math.floor(Date.now() / 1000).toString();
    // HMAC is over the *decoded* body — same as what the handler sees.
    const sig = computeWebhookSignatureWithTimestamp(ts, raw, SECRET);
    const event = buildEvent(
      Buffer.from(raw, "utf-8").toString("base64"),
      true,
      ts,
      sig
    );

    const result = await handler(event);
    expect(result.statusCode).toBe(200);
    expect(JSON.parse(result.body)).toMatchObject({
      output: { echoed: { hello: "lambda-b64" } },
    });
  });

  test("oversized base64 body returns 413", async () => {
    const handler = toLambdaHandler({
      jobs: [echoJob],
      signingSecret: SECRET,
      maxBodyBytes: 1024,
    });

    const big = "x".repeat(2048);
    const ts = Math.floor(Date.now() / 1000).toString();
    const sig = computeWebhookSignatureWithTimestamp(ts, big, SECRET);
    const event = buildEvent(
      Buffer.from(big, "utf-8").toString("base64"),
      true,
      ts,
      sig
    );

    const result = await handler(event);
    expect(result.statusCode).toBe(413);
  });

  test("non-base64 body still works (isBase64Encoded omitted)", async () => {
    const handler = toLambdaHandler({
      jobs: [echoJob],
      signingSecret: SECRET,
    });

    const raw = JSON.stringify({ hello: "lambda-plain" });
    const ts = Math.floor(Date.now() / 1000).toString();
    const sig = computeWebhookSignatureWithTimestamp(ts, raw, SECRET);

    const result = await handler({
      requestContext: { http: { method: "POST", path: "/api/strait" } },
      headers: {
        "content-type": "application/json",
        "x-run-id": "r1",
        "x-job-slug": "echo",
        "x-strait-signature": sig,
        "x-strait-timestamp": ts,
      },
      body: raw,
    });

    expect(result.statusCode).toBe(200);
  });
});
