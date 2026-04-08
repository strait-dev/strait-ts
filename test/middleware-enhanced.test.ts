import { describe, expect, test } from "bun:test";

import { createClient, type Middleware } from "../src/client";
import type { FetchLike } from "../src/runtime";

const makeOkResponse = () =>
  new Response(JSON.stringify({ status: "ok" }), {
    status: 200,
    headers: { "x-request-id": "req_123" },
  });

const baseConfig = {
  baseUrl: "https://test.dev",
  auth: { type: "bearer" as const, token: "tok" },
  validateSchemas: false,
};

describe("enhanced middleware", () => {
  test("onResponse receives response headers", async () => {
    let capturedHeaders: Record<string, string> = {};

    const mw: Middleware = {
      onResponse: (ctx) => {
        capturedHeaders = { ...ctx.headers };
      },
    };

    const client = createClient(baseConfig, {
      fetch: () => Promise.resolve(makeOkResponse()),
      middleware: [mw],
    });

    await client.operationsPromise.getHealth({});
    expect(capturedHeaders["x-request-id"]).toBe("req_123");
  });

  test("transformRequest can modify headers", async () => {
    let capturedAuth = "";

    const fetchImpl: FetchLike = (_url, init) => {
      capturedAuth =
        (init?.headers as Record<string, string>)?.["x-custom"] ?? "";
      return Promise.resolve(makeOkResponse());
    };

    const mw: Middleware = {
      transformRequest: () => ({
        headers: { "x-custom": "injected" },
      }),
    };

    const client = createClient(baseConfig, {
      fetch: fetchImpl,
      middleware: [mw],
    });

    await client.operationsPromise.getHealth({});
    expect(capturedAuth).toBe("injected");
  });

  test("transformResponse can replace the response", async () => {
    const mw: Middleware = {
      transformResponse: () =>
        new Response(JSON.stringify({ replaced: true }), { status: 200 }),
    };

    const client = createClient(baseConfig, {
      fetch: () =>
        Promise.resolve(
          new Response(JSON.stringify({ original: true }), { status: 200 })
        ),
      middleware: [mw],
    });

    const result = await client.operationsPromise.getHealth({});
    expect(result).toMatchObject({ replaced: true });
  });

  test("hooks execute in correct order", async () => {
    const order: string[] = [];

    const mw: Middleware = {
      transformRequest: () => {
        order.push("transformRequest");
        return undefined;
      },
      onRequest: () => {
        order.push("onRequest");
      },
      transformResponse: () => {
        order.push("transformResponse");
        return undefined;
      },
      onResponse: () => {
        order.push("onResponse");
      },
    };

    const client = createClient(baseConfig, {
      fetch: () => Promise.resolve(makeOkResponse()),
      middleware: [mw],
    });

    await client.operationsPromise.getHealth({});
    expect(order).toEqual([
      "transformRequest",
      "onRequest",
      "transformResponse",
      "onResponse",
    ]);
  });

  test("existing middleware without new hooks still works", async () => {
    let called = false;

    const mw: Middleware = {
      onRequest: () => {
        called = true;
      },
    };

    const client = createClient(baseConfig, {
      fetch: () => Promise.resolve(makeOkResponse()),
      middleware: [mw],
    });

    await client.operationsPromise.getHealth({});
    expect(called).toBe(true);
  });
});
