import { describe, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";

import { streamUrl, useStraitClient, useStraitStreams } from "../src/context";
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
    const streams = { baseUrl: "https://api.test/", headers: { a: "b" } };
    const { result } = renderHook(() => useStraitStreams(), {
      wrapper: makeWrapper({ streams }),
    });
    expect(result.current).toBe(streams);
    expect(streamUrl(streams, "/v2/runs/run_1/log-stream")).toBe(
      "https://api.test/v2/runs/run_1/log-stream"
    );
    expect(streamUrl(undefined, "/v2/runs/run_1/log-stream")).toBeNull();
  });
});
