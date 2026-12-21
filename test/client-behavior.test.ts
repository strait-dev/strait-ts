import { describe, expect, test } from "bun:test";
import { Logger, Schema } from "effect";

import { createClient } from "../src/client";
import type { FetchLike } from "../src/runtime";

const makeJsonResponse = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
    },
  });

describe("createClient", () => {
  test("injects auth header and resolves path params", async () => {
    let capturedRequest: RequestInit | undefined;
    let capturedUrl = "";

    const mockRunEvent = {
      id: "evt_1",
      created_at: "2026-01-01T00:00:00Z",
      message: "hello",
      run_id: "run-123",
      type: "log",
    };

    const fetchImpl: FetchLike = (input, init) => {
      capturedUrl = String(input);
      capturedRequest = init;
      return Promise.resolve(makeJsonResponse(201, mockRunEvent));
    };

    const client = createClient(
      {
        baseUrl: "https://strait.dev/",
        auth: { type: "runToken", token: "rt_123" },
      },
      { fetch: fetchImpl }
    );

    const result = await client.operationsPromise.postSdkV1RunsByRunIDLog({
      pathParams: { runID: "run-123" },
      body: { message: "hello" },
      successStatus: [201],
    });

    expect(result).toEqual(mockRunEvent);
    expect(capturedUrl).toBe("https://strait.dev/sdk/v1/runs/run-123/log");
    expect(
      (capturedRequest?.headers as Record<string, string> | undefined)
        ?.Authorization
    ).toBe("Bearer rt_123");
  });

  test("exposes top-level high-level functions", async () => {
    let capturedUrl = "";
    const mockRunEvent = {
      id: "evt_1",
      created_at: "2026-01-01T00:00:00Z",
      message: "hello",
      run_id: "run-123",
      type: "log",
    };

    const fetchImpl: FetchLike = (input) => {
      capturedUrl = String(input);
      return Promise.resolve(makeJsonResponse(201, mockRunEvent));
    };

    const client = createClient(
      {
        baseUrl: "https://strait.dev",
        auth: { type: "runToken", token: "rt_123" },
      },
      { fetch: fetchImpl }
    );

    const result = await client.logRun({
      pathParams: { runID: "run-123" },
      body: { message: "hello" } as never,
      successStatus: [201],
    });

    expect(result).toEqual(mockRunEvent);
    expect(capturedUrl).toBe("https://strait.dev/sdk/v1/runs/run-123/log");
  });

  test("exposes namespaced domain methods", async () => {
    let capturedUrl = "";
    const mockPaginatedResponse = {
      data: [],
      has_more: false,
    };

    const fetchImpl: FetchLike = (input) => {
      capturedUrl = String(input);
      return Promise.resolve(makeJsonResponse(200, mockPaginatedResponse));
    };

    const client = createClient(
      {
        baseUrl: "https://strait.dev",
        auth: { type: "bearer", token: "abc" },
      },
      { fetch: fetchImpl }
    );

    const result = await client.jobs.list({ query: { limit: "10" } });

    expect(result).toEqual(mockPaginatedResponse);
    expect(capturedUrl).toBe("https://strait.dev/v1/jobs?limit=10");
  });

  test("exposes Result variants for mutating methods", async () => {
    const fetchImpl: FetchLike = () =>
      Promise.resolve(makeJsonResponse(429, { error: "budget exceeded" }));

    const client = createClient(
      {
        baseUrl: "https://strait.dev",
        auth: { type: "runToken", token: "rt_123" },
      },
      { fetch: fetchImpl }
    );

    const result = await client.logRunResult({
      pathParams: { runID: "run-123" },
      body: { message: "hello" } as never,
    } as never);

    expect(result.ok).toBe(false);
    expect(() => result.unwrap()).toThrow();
  });

  test("fails when required path params are missing", async () => {
    const client = createClient({
      baseUrl: "https://strait.dev",
      auth: { type: "bearer", token: "abc" },
    });

    await expect(
      client.operationsPromise.getV1RunsByRunID()
    ).rejects.toMatchObject({
      _tag: "ValidationError",
      message: "missing path parameter: runID",
    });
  });

  test("maps 429 to RateLimitedError", async () => {
    const fetchImpl: FetchLike = () =>
      Promise.resolve(
        makeJsonResponse(429, { error: "per-run cost budget exceeded" })
      );

    const client = createClient(
      {
        baseUrl: "https://strait.dev",
        auth: { type: "bearer", token: "abc" },
      },
      { fetch: fetchImpl }
    );

    await expect(
      client.operationsPromise.postSdkV1RunsByRunIDUsage({
        pathParams: { runID: "run-1" },
        body: {
          provider: "openai",
          model: "gpt",
          prompt_tokens: 1,
          completion_tokens: 1,
        },
      })
    ).rejects.toMatchObject({ _tag: "RateLimitedError", status: 429 });
  });

  test("fails with DecodeError when response schema does not match", async () => {
    const fetchImpl: FetchLike = () =>
      Promise.resolve(makeJsonResponse(200, { status: 42 }));

    const client = createClient(
      {
        baseUrl: "https://strait.dev",
        auth: { type: "bearer", token: "abc" },
      },
      { fetch: fetchImpl }
    );

    await expect(
      client.operationsPromise.getHealth({
        responseSchema: Schema.Struct({ status: Schema.String }),
      })
    ).rejects.toMatchObject({ _tag: "DecodeError" });
  });

  test("uses generated request schema before transport", async () => {
    let fetchCalls = 0;

    const fetchImpl: FetchLike = () => {
      fetchCalls += 1;
      return Promise.resolve(makeJsonResponse(201, { ok: true }));
    };

    const client = createClient(
      {
        baseUrl: "https://strait.dev",
        auth: { type: "runToken", token: "rt_abc" },
      },
      { fetch: fetchImpl }
    );

    const rejection = client.operationsPromise.postSdkV1RunsByRunIDUsage({
      pathParams: { runID: "run-1" },
      body: { model: "gpt-4o" },
    });
    await expect(rejection).rejects.toMatchObject({ _tag: "DecodeError" });
    await rejection.catch((e) => {
      expect(typeof e.message).toBe("string");
      expect(e.message.length).toBeGreaterThan(0);
    });

    expect(fetchCalls).toBe(0);
  });

  test("uses generated response schema by default", async () => {
    const fetchImpl: FetchLike = () =>
      Promise.resolve(makeJsonResponse(200, { status: 42 }));

    const client = createClient(
      {
        baseUrl: "https://strait.dev",
        auth: { type: "bearer", token: "abc" },
      },
      { fetch: fetchImpl }
    );

    const rejection = client.operationsPromise.getHealth();
    await expect(rejection).rejects.toMatchObject({ _tag: "DecodeError" });
    await rejection.catch((e) => {
      expect(typeof e.message).toBe("string");
      expect(e.message.length).toBeGreaterThan(0);
    });
  });

  test("allows per-operation timeout overrides longer than client default", async () => {
    const fetchImpl: FetchLike = (_, init) =>
      new Promise<Response>((resolve, reject) => {
        const signal = init?.signal;

        signal?.addEventListener("abort", () => {
          reject(signal.reason);
        });

        setTimeout(() => {
          resolve(makeJsonResponse(200, { status: "ok" }));
        }, 20);
      });

    const client = createClient(
      {
        baseUrl: "https://strait.dev",
        auth: { type: "bearer", token: "abc" },
        timeoutMs: 5,
      },
      { fetch: fetchImpl }
    );

    await expect(
      client.health.list({
        timeoutMs: 50,
        responseSchema: Schema.Struct({ status: Schema.String }),
      })
    ).resolves.toEqual({ status: "ok" });
  });

  test("allows per-operation timeout overrides shorter than client default", async () => {
    const fetchImpl: FetchLike = (_, init) =>
      new Promise<Response>((resolve, reject) => {
        const signal = init?.signal;

        signal?.addEventListener("abort", () => {
          reject(signal.reason);
        });

        setTimeout(() => {
          resolve(makeJsonResponse(200, { status: "ok" }));
        }, 20);
      });

    const client = createClient(
      {
        baseUrl: "https://strait.dev",
        auth: { type: "bearer", token: "abc" },
        timeoutMs: 100,
      },
      { fetch: fetchImpl }
    );

    await expect(
      client.operationsPromise.getHealth({
        timeoutMs: 5,
        responseSchema: Schema.Struct({ status: Schema.String }),
      })
    ).rejects.toBeInstanceOf(Error);
  });

  test("debug mode logs request and response with redacted authorization header", async () => {
    const fetchImpl: FetchLike = () =>
      Promise.resolve(
        makeJsonResponse(200, { status: "ok", nested: { value: 1 } })
      );

    const client = createClient(
      {
        baseUrl: "https://strait.dev",
        auth: { type: "bearer", token: "super-secret" },
        debug: true,
      },
      {
        fetch: fetchImpl,
        logger: Logger.make(({ message }) => {
          calls.push((message as readonly Record<string, unknown>[])[0] ?? {});
        }),
      }
    );

    const calls: Record<string, unknown>[] = [];

    await client.operationsPromise.getHealth({
      responseSchema: Schema.Struct({
        status: Schema.String,
        nested: Schema.Struct({ value: Schema.Number }),
      }),
    });

    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({
      event: "request",
      method: "GET",
      url: "https://strait.dev/health",
      headers: {
        Authorization: "<redacted>",
        "Content-Type": "application/json",
      },
      body: undefined,
    });
    expect(calls[1]).toMatchObject({
      event: "response",
      status: 200,
      body: { status: "ok", nested: { value: 1 } },
    });
  });
});
