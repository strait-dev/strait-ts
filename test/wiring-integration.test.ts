import { describe, expect, test } from "bun:test";
import { createClient } from "../src/client";
import type { FetchLike } from "../src/runtime";

describe("middleware wiring — hooks fire on actual HTTP requests", () => {
  test("onRequest fires with method and url", async () => {
    const calls: { method: string; url: string }[] = [];

    const fetchImpl: FetchLike = () =>
      Promise.resolve(
        new Response(JSON.stringify({ status: "ok" }), { status: 200 })
      );

    const client = createClient(
      {
        baseUrl: "https://api.test.io",
        auth: { type: "bearer", token: "tok_123" },
      },
      {
        fetch: fetchImpl,
        middleware: [
          {
            onRequest: (ctx) => {
              calls.push({ method: ctx.method, url: ctx.url });
            },
          },
        ],
      }
    );

    await client.operationsPromise.getHealth();

    expect(calls.length).toBe(1);
    expect(calls[0]?.method).toBe("GET");
    expect(calls[0]?.url).toContain("/health");
  });

  test("onResponse fires with status and durationMs", async () => {
    const responses: { status: number; durationMs: number }[] = [];

    const fetchImpl: FetchLike = () =>
      Promise.resolve(
        new Response(JSON.stringify({ status: "ok" }), { status: 200 })
      );

    const client = createClient(
      {
        baseUrl: "https://api.test.io",
        auth: { type: "bearer", token: "tok_123" },
      },
      {
        fetch: fetchImpl,
        middleware: [
          {
            onResponse: (ctx) => {
              responses.push({
                status: ctx.status,
                durationMs: ctx.durationMs,
              });
            },
          },
        ],
      }
    );

    await client.operationsPromise.getHealth();

    expect(responses.length).toBe(1);
    expect(responses[0]?.status).toBe(200);
    expect(typeof responses[0]?.durationMs).toBe("number");
  });

  test("onError fires when fetch throws", async () => {
    const errors: { method: string; error: unknown }[] = [];

    const fetchImpl: FetchLike = () =>
      Promise.reject(new Error("network down"));

    const client = createClient(
      {
        baseUrl: "https://api.test.io",
        auth: { type: "bearer", token: "tok_123" },
        autoRetry: { transport: { enabled: false } },
      },
      {
        fetch: fetchImpl,
        middleware: [
          {
            onError: (ctx) => {
              errors.push({ method: ctx.method, error: ctx.error });
            },
          },
        ],
      }
    );

    try {
      await client.operationsPromise.getHealth();
    } catch {
      // Expected to throw TransportError
    }

    expect(errors.length).toBe(1);
    expect(errors[0]?.method).toBe("GET");
    expect(errors[0]?.error).toBeInstanceOf(Error);
  });

  test("multiple middleware execute in order", async () => {
    const order: string[] = [];

    const fetchImpl: FetchLike = () =>
      Promise.resolve(
        new Response(JSON.stringify({ status: "ok" }), { status: 200 })
      );

    const client = createClient(
      {
        baseUrl: "https://api.test.io",
        auth: { type: "bearer", token: "tok_123" },
      },
      {
        fetch: fetchImpl,
        middleware: [
          {
            onRequest: () => {
              order.push("first");
            },
          },
          {
            onRequest: () => {
              order.push("second");
            },
          },
        ],
      }
    );

    await client.operationsPromise.getHealth();

    expect(order).toEqual(["first", "second"]);
  });
});
