import { afterEach, describe, expect, test } from "bun:test";
import { renderHook, waitFor } from "@testing-library/react";

import { useStraitConnection } from "../src/utils/use-strait-connection";
import { makeMockClient, makeSseStream, makeWrapper } from "./helpers";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("useStraitConnection", () => {
  test("opens an SSE connection to /health and reports isConnected", async () => {
    let lastUrl: string | undefined;
    let lastHeaders: HeadersInit | undefined;
    globalThis.fetch = ((url: string, init?: RequestInit) => {
      lastUrl = url;
      lastHeaders = init?.headers;
      return Promise.resolve(
        new Response(makeSseStream([{ ok: true }]), { status: 200 })
      );
    }) as typeof fetch;

    const client = makeMockClient(
      {},
      { baseUrl: "https://api.test", authToken: "tok_abc" }
    );

    const { result } = renderHook(() => useStraitConnection(), {
      wrapper: makeWrapper({ client }),
    });

    await waitFor(() => expect(result.current.isConnected).toBe(true));
    expect(lastUrl).toBe("https://api.test/health");
    expect(lastHeaders).toMatchObject({ Authorization: "Bearer tok_abc" });
  });
});
