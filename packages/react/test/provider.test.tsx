import { describe, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";

import type { StraitStreams } from "../src/context";
import { useRunStream, useStraitClient } from "../src/context";
import { makeMockClient, makeWrapper } from "./helpers";

const OUTSIDE_PROVIDER =
  /useStraitClient must be used within a <StraitProvider>/u;

describe("StraitProvider / useStraitClient", () => {
  test("throws when called outside a provider", () => {
    expect(() => renderHook(() => useStraitClient())).toThrow(OUTSIDE_PROVIDER);
  });

  test("returns the supplied client when wrapped", () => {
    const client = makeMockClient();
    const { result } = renderHook(() => useStraitClient(), {
      wrapper: makeWrapper({ client }),
    });
    expect(result.current).toBe(client);
  });

  test("accepts an external QueryClient", () => {
    const queryClient = new QueryClient();
    const client = makeMockClient();
    const { result } = renderHook(() => useStraitClient(), {
      wrapper: makeWrapper({ client, queryClient }),
    });
    expect(result.current).toBe(client);
  });

  test("default-creates an internal QueryClient stable across re-renders", () => {
    const client = makeMockClient();
    const wrapper = makeWrapper({ client });
    const { result, rerender } = renderHook(() => useStraitClient(), {
      wrapper,
    });
    const first = result.current;
    rerender();
    expect(result.current).toBe(first);
  });

  test("gives the stream settings, and the v2 stream URL under their base URL", () => {
    const streams = { url: "https://api.test/", headers: { a: "b" } };
    const { result } = renderHook(() => useRunStream("run/1", "log-stream"), {
      wrapper: makeWrapper({ streams }),
    });
    expect(result.current).toEqual({
      url: "https://api.test/v2/runs/run%2F1/log-stream",
      headers: { a: "b" },
      error: null,
    });
  });

  test("refuses the old name of the stream settings, which would leave the hooks idle", () => {
    const streams = { baseUrl: "https://api.test" } as unknown as StraitStreams;
    expect(() =>
      renderHook(() => useStraitClient(), { wrapper: makeWrapper({ streams }) })
    ).toThrow(
      expect.objectContaining({
        code: "strait.invalid_config",
        field: "streams.baseUrl",
        message: expect.stringContaining("it is url now"),
      })
    );
  });

  test("without stream settings a run has no stream URL, and no error", () => {
    const { result } = renderHook(() => useRunStream("..", "log-stream"), {
      wrapper: makeWrapper(),
    });
    expect(result.current.url).toBeNull();
    expect(result.current.error).toBeNull();
  });
});
