import { describe, expect, test } from "bun:test";

import { createClient } from "../src/client";
import type { FetchLike } from "../src/runtime";

describe("HTTP circuit breaker", () => {
  test("opens after consecutive 5xx and rejects subsequent calls without hitting fetch", async () => {
    let callCount = 0;
    const fetchImpl: FetchLike = () => {
      callCount += 1;
      return Promise.resolve(
        new Response(JSON.stringify({ error: "boom" }), { status: 500 })
      );
    };

    const client = createClient(
      {
        baseUrl: "https://test.dev",
        auth: { type: "bearer", token: "tok" },
        autoRetry: { transport: { enabled: false } },
        circuitBreaker: { failureThreshold: 3, resetTimeoutMs: 60_000 },
      },
      { fetch: fetchImpl }
    );

    // Trip the breaker: 3 consecutive 5xx responses.
    for (let i = 0; i < 3; i += 1) {
      // biome-ignore lint/performance/noAwaitInLoops: sequential by design
      await expect(
        client.operationsPromise.getHealth({})
      ).rejects.toBeDefined();
    }
    expect(callCount).toBe(3);

    // Next call short-circuits with CircuitBreakerOpenError; fetch is NOT invoked.
    await expect(client.operationsPromise.getHealth({})).rejects.toMatchObject({
      _tag: "CircuitBreakerOpenError",
    });
    expect(callCount).toBe(3);
  });

  test("does not open on 4xx responses", async () => {
    let callCount = 0;
    const fetchImpl: FetchLike = () => {
      callCount += 1;
      return Promise.resolve(
        new Response(JSON.stringify({ error: "nope" }), { status: 404 })
      );
    };

    const client = createClient(
      {
        baseUrl: "https://test.dev",
        auth: { type: "bearer", token: "tok" },
        autoRetry: { transport: { enabled: false } },
        circuitBreaker: { failureThreshold: 2, resetTimeoutMs: 60_000 },
      },
      { fetch: fetchImpl }
    );

    for (let i = 0; i < 4; i += 1) {
      // biome-ignore lint/performance/noAwaitInLoops: sequential by design
      await expect(
        client.operationsPromise.getHealth({})
      ).rejects.toBeDefined();
    }
    expect(callCount).toBe(4);
  });

  test("transport errors count as breaker failures", async () => {
    let callCount = 0;
    const fetchImpl: FetchLike = () => {
      callCount += 1;
      return Promise.reject(new TypeError("fetch failed"));
    };

    const client = createClient(
      {
        baseUrl: "https://test.dev",
        auth: { type: "bearer", token: "tok" },
        autoRetry: { transport: { enabled: false } },
        circuitBreaker: { failureThreshold: 2, resetTimeoutMs: 60_000 },
      },
      { fetch: fetchImpl }
    );

    await expect(client.operationsPromise.getHealth({})).rejects.toMatchObject({
      _tag: "TransportError",
    });
    await expect(client.operationsPromise.getHealth({})).rejects.toMatchObject({
      _tag: "TransportError",
    });
    expect(callCount).toBe(2);

    // Breaker is now open: third call rejects without fetch.
    await expect(client.operationsPromise.getHealth({})).rejects.toMatchObject({
      _tag: "CircuitBreakerOpenError",
    });
    expect(callCount).toBe(2);
  });
});
