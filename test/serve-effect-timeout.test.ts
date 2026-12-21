import { describe, expect, test } from "bun:test";

import type { ErrorContext } from "../src/errors";
import { computeWebhookSignatureWithTimestamp } from "../src/node/webhooks";
import type { ServeRequest } from "../src/serve";
import { createServeHandler } from "../src/serve";

const SECRET = "serve-timeout-secret";

const signed = (body: string, runId: string): ServeRequest => {
  const ts = Math.floor(Date.now() / 1000).toString();
  const sig = computeWebhookSignatureWithTimestamp(ts, body, SECRET);
  return {
    method: "POST",
    url: "/webhooks/strait",
    headers: {
      "content-type": "application/json",
      "x-strait-signature": sig,
      "x-strait-timestamp": ts,
      "x-run-id": runId,
      "x-job-slug": "slow",
      "x-attempt": "1",
    },
    body,
  };
};

describe("createServeHandler — executionTimeoutMs (Effect.timeoutFail)", () => {
  test("slow job past executionTimeoutMs returns 504 and fires onError", async () => {
    const captured: Array<{ error: unknown; ctx?: ErrorContext | undefined }> =
      [];

    const handler = createServeHandler({
      jobs: [
        {
          slug: "slow",
          run: () =>
            new Promise<string>((resolve) =>
              setTimeout(() => resolve("never"), 5000)
            ),
        },
      ],
      signingSecret: SECRET,
      executionTimeoutMs: 100,
      onError: (error, ctx) => captured.push({ error, ctx }),
    });

    const reply = await handler(signed(JSON.stringify({ a: 1 }), "run_t1"));
    expect(reply.status).toBe(504);
    const body = JSON.parse(reply.body) as { error: string };
    expect(body.error).toBe("Job execution timed out");

    expect(captured.length).toBe(1);
    expect(captured[0]?.error).toBeInstanceOf(Error);
    expect((captured[0]?.error as Error | undefined)?.message).toContain(
      "100ms"
    );
    expect(captured[0]?.ctx?.phase).toBe("execution");
    expect(captured[0]?.ctx?.runId).toBe("run_t1");
    expect(captured[0]?.ctx?.jobSlug).toBe("slow");
  });

  test("job completing within the budget still succeeds", async () => {
    const handler = createServeHandler({
      jobs: [
        {
          slug: "slow",
          run: async (p) => {
            await new Promise((r) => setTimeout(r, 10));
            return { echoed: p };
          },
        },
      ],
      signingSecret: SECRET,
      executionTimeoutMs: 500,
    });

    const reply = await handler(signed(JSON.stringify({ a: 1 }), "run_t2"));
    expect(reply.status).toBe(200);
    expect(JSON.parse(reply.body)).toMatchObject({
      success: true,
      output: { echoed: { a: 1 } },
    });
  });

  test("unset executionTimeoutMs keeps the prior unbounded behavior", async () => {
    const handler = createServeHandler({
      jobs: [
        {
          slug: "slow",
          run: async () => {
            await new Promise((r) => setTimeout(r, 60));
            return "ok";
          },
        },
      ],
      signingSecret: SECRET,
    });

    const reply = await handler(signed(JSON.stringify({}), "run_t3"));
    expect(reply.status).toBe(200);
    expect(JSON.parse(reply.body)).toMatchObject({
      success: true,
      output: "ok",
    });
  });
});
