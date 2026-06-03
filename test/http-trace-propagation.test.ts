import { afterEach, describe, expect, test } from "bun:test";
import { context, propagation } from "@opentelemetry/api";
import { createClient } from "../src/index";
import { streamSse } from "../src/internal/http/stream-fetch";
import type { FetchLike } from "../src/runtime";
import { traceInterceptor } from "../src/worker/transport/connect";

/** Captures the headers of the first outbound request. */
const captureFetch = () => {
  let captured: Record<string, string> | undefined;
  const fetchImpl: FetchLike = (_url, init) => {
    captured = init?.headers as Record<string, string>;
    return Promise.resolve(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    );
  };
  return { fetchImpl, get: () => captured };
};

// A minimal propagator that unconditionally writes a fixed traceparent, so the
// test asserts the SDK calls propagation.inject with the request headers as
// the carrier (independent of an SDK-side tracer setup).
const installProbePropagator = (value = "00-probe-trace-span-01"): void => {
  propagation.setGlobalPropagator({
    inject: (_ctx, carrier, setter) => {
      setter.set(carrier, "traceparent", value);
    },
    extract: (ctx) => ctx,
    fields: () => ["traceparent"],
  });
};

afterEach(() => {
  propagation.disable();
});

describe("outbound trace propagation", () => {
  test("injects traceparent on outbound requests by default", async () => {
    installProbePropagator();
    const cap = captureFetch();
    const client = createClient(
      {
        baseUrl: "https://api.test.io",
        auth: { type: "bearer", token: "t" },
        validateSchemas: false,
      },
      { fetch: cap.fetchImpl }
    );

    await client.health.list({});

    expect(cap.get()?.traceparent).toBe("00-probe-trace-span-01");
  });

  test("does not inject when tracePropagation is false", async () => {
    installProbePropagator();
    const cap = captureFetch();
    const client = createClient(
      {
        baseUrl: "https://api.test.io",
        auth: { type: "bearer", token: "t" },
        validateSchemas: false,
        tracePropagation: false,
      },
      { fetch: cap.fetchImpl }
    );

    await client.health.list({});

    expect(cap.get()?.traceparent).toBeUndefined();
  });

  test("no propagator / no active span → no traceparent header", async () => {
    // No propagator installed: the default global propagator injects nothing.
    const cap = captureFetch();
    const client = createClient(
      {
        baseUrl: "https://api.test.io",
        auth: { type: "bearer", token: "t" },
        validateSchemas: false,
      },
      { fetch: cap.fetchImpl }
    );

    await client.health.list({});

    expect(cap.get()?.traceparent).toBeUndefined();
  });
});

describe("outbound trace propagation — SSE", () => {
  const emptyStreamFetch = () => {
    let captured: Record<string, string> | undefined;
    const fetchImpl: FetchLike = (_url, init) => {
      captured = init?.headers as Record<string, string>;
      return Promise.resolve(
        new Response(new ReadableStream({ start: (c) => c.close() }), {
          status: 200,
        })
      );
    };
    return { fetchImpl, get: () => captured };
  };

  test("streamSse injects traceparent by default", async () => {
    installProbePropagator();
    const cap = emptyStreamFetch();
    for await (const _m of streamSse({
      url: "http://localhost/stream",
      headers: { Authorization: "Bearer t" },
      fetchImpl: cap.fetchImpl,
    })) {
      // drain
    }
    expect(cap.get()?.traceparent).toBe("00-probe-trace-span-01");
    expect(cap.get()?.Accept).toBe("text/event-stream");
  });

  test("streamSse skips injection when tracePropagation is false", async () => {
    installProbePropagator();
    const cap = emptyStreamFetch();
    for await (const _m of streamSse({
      url: "http://localhost/stream",
      headers: {},
      fetchImpl: cap.fetchImpl,
      tracePropagation: false,
    })) {
      // drain
    }
    expect(cap.get()?.traceparent).toBeUndefined();
  });
});

describe("outbound trace propagation — gRPC worker interceptor", () => {
  test("traceInterceptor injects trace context into request headers", async () => {
    installProbePropagator();
    const req = { header: new Headers() };
    let nextCalled = false;
    const next = (r: { header: Headers }) => {
      nextCalled = true;
      return Promise.resolve({ header: r.header });
    };

    await (traceInterceptor(next as never) as (r: unknown) => Promise<unknown>)(
      req
    );

    expect(nextCalled).toBe(true);
    expect(req.header.get("traceparent")).toBe("00-probe-trace-span-01");
  });

  test("no active propagator → no trace header (no-op)", async () => {
    // No propagator installed; default global propagator injects nothing.
    const req = { header: new Headers() };
    const next = (r: { header: Headers }) =>
      Promise.resolve({ header: r.header });
    await (traceInterceptor(next as never) as (r: unknown) => Promise<unknown>)(
      req
    );
    expect(req.header.get("traceparent")).toBeNull();
    // sanity: context API is importable in this env
    expect(context.active()).toBeDefined();
  });
});
