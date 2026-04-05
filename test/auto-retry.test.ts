import { describe, expect, test } from "bun:test";

import { createClient } from "../src/client";
import type { FetchLike } from "../src/runtime";

describe("auto-retry for 429", () => {
  test("retries on 429 when autoRetry.enabled is true", async () => {
    let callCount = 0;
    const fetchImpl: FetchLike = () => {
      callCount++;
      if (callCount < 3) {
        return Promise.resolve(
          new Response(JSON.stringify({ error: "rate limited" }), {
            status: 429,
            headers: { "Retry-After": "0" },
          }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ status: "ok" }), { status: 200 }),
      );
    };

    const client = createClient(
      {
        baseUrl: "https://test.dev",
        auth: { type: "bearer", token: "tok" },
        autoRetry: { enabled: true, maxRetries: 3 },
      },
      { fetch: fetchImpl },
    );

    const result = await client.operationsPromise.getHealth({});
    expect(result).toMatchObject({ status: "ok" });
    expect(callCount).toBe(3);
  });

  test("stops after maxRetries attempts", async () => {
    const fetchImpl: FetchLike = () =>
      Promise.resolve(
        new Response(JSON.stringify({ error: "rate limited" }), {
          status: 429,
          headers: { "Retry-After": "0" },
        }),
      );

    const client = createClient(
      {
        baseUrl: "https://test.dev",
        auth: { type: "bearer", token: "tok" },
        autoRetry: { enabled: true, maxRetries: 2 },
      },
      { fetch: fetchImpl },
    );

    await expect(
      client.operationsPromise.getHealth({}),
    ).rejects.toMatchObject({ _tag: "RateLimitedError" });
  });

  test("does not retry when autoRetry is disabled", async () => {
    let callCount = 0;
    const fetchImpl: FetchLike = () => {
      callCount++;
      return Promise.resolve(
        new Response(JSON.stringify({ error: "rate limited" }), {
          status: 429,
        }),
      );
    };

    const client = createClient(
      {
        baseUrl: "https://test.dev",
        auth: { type: "bearer", token: "tok" },
      },
      { fetch: fetchImpl },
    );

    await expect(
      client.operationsPromise.getHealth({}),
    ).rejects.toMatchObject({ _tag: "RateLimitedError" });
    expect(callCount).toBe(1);
  });

  test("does not retry non-429 errors", async () => {
    let callCount = 0;
    const fetchImpl: FetchLike = () => {
      callCount++;
      return Promise.resolve(
        new Response(JSON.stringify({ error: "not found" }), { status: 404 }),
      );
    };

    const client = createClient(
      {
        baseUrl: "https://test.dev",
        auth: { type: "bearer", token: "tok" },
        autoRetry: { enabled: true, maxRetries: 3 },
      },
      { fetch: fetchImpl },
    );

    await expect(
      client.operationsPromise.getHealth({}),
    ).rejects.toMatchObject({ _tag: "NotFoundError" });
    expect(callCount).toBe(1);
  });
});
