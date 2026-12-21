import { describe, expect, test } from "bun:test";

import { createClient } from "../src/client";
import type { FetchLike } from "../src/runtime";

const TRANSPORT_ERROR_RE = /transport/iu;

const networkError = (): never => {
  throw new TypeError("fetch failed");
};

describe("HTTP transport-error retry", () => {
  test("retries GET on transport error and succeeds", async () => {
    let callCount = 0;
    const fetchImpl: FetchLike = () => {
      callCount += 1;
      if (callCount < 3) {
        return Promise.reject(new TypeError("fetch failed"));
      }
      return Promise.resolve(
        new Response(JSON.stringify({ status: "ok" }), { status: 200 })
      );
    };

    const client = createClient(
      {
        baseUrl: "https://test.dev",
        auth: { type: "bearer", token: "tok" },
        autoRetry: {
          transport: { maxAttempts: 4, initialDelayMs: 1, maxDelayMs: 4 },
        },
      },
      { fetch: fetchImpl }
    );

    const result = await client.operationsPromise.getHealth({});
    expect(result).toMatchObject({ status: "ok" });
    expect(callCount).toBe(3);
  });

  test("opt-out via transport.enabled=false", async () => {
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
      },
      { fetch: fetchImpl }
    );

    await expect(client.operationsPromise.getHealth({})).rejects.toMatchObject({
      _tag: "TransportError",
    });
    expect(callCount).toBe(1);
  });

  test("does not retry mutating requests without Idempotency-Key", async () => {
    // Plain POST: stops after first failure (at-most-once).
    let callCount = 0;
    const fetchImpl: FetchLike = (_input, init) => {
      callCount += 1;
      // sanity: this is a POST
      expect(init?.method).toBe("POST");
      return Promise.reject(networkError());
    };

    const client = createClient(
      {
        baseUrl: "https://test.dev",
        auth: { type: "bearer", token: "tok" },
        autoRetry: {
          transport: { maxAttempts: 4, initialDelayMs: 1, maxDelayMs: 4 },
        },
      },
      { fetch: fetchImpl }
    );

    await expect(
      client.operationsPromise.postSdkV1RunsByRunIDLog({
        pathParams: { runID: "run-1" },
        body: { message: "hi" },
      })
    ).rejects.toMatchObject({ _tag: "TransportError" });
    expect(callCount).toBe(1);
  });

  test("transport error surfaces with its tag after attempts exhausted", async () => {
    let callCount = 0;
    const fetchImpl: FetchLike = () => {
      callCount += 1;
      return Promise.reject(new TypeError("fetch failed"));
    };

    const client = createClient(
      {
        baseUrl: "https://test.dev",
        auth: { type: "bearer", token: "tok" },
        autoRetry: {
          transport: { maxAttempts: 2, initialDelayMs: 1, maxDelayMs: 2 },
        },
      },
      { fetch: fetchImpl }
    );

    await expect(client.operationsPromise.getHealth({})).rejects.toMatchObject({
      _tag: "TransportError",
    });
    expect(callCount).toBe(2);
  });

  test("non-transport errors are not retried", async () => {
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
        autoRetry: {
          transport: { maxAttempts: 5, initialDelayMs: 1, maxDelayMs: 2 },
        },
      },
      { fetch: fetchImpl }
    );

    await expect(client.operationsPromise.getHealth({})).rejects.toMatchObject(
      {}
    );
    expect(callCount).toBe(1);
    expect(TRANSPORT_ERROR_RE).toBeInstanceOf(RegExp);
  });
});
