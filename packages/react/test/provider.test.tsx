import { describe, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";

import { useStraitClient } from "../src/context";
import { makeMockClient, makeWrapper } from "./helpers";

describe("StraitProvider / useStraitClient", () => {
  test("throws when called outside a provider", () => {
    expect(() =>
      renderHook(() => useStraitClient())
    ).toThrow(/useStraitClient must be used within a <StraitProvider>/);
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
});
