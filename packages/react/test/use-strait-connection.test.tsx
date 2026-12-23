import { describe, expect, test } from "bun:test";
import { renderHook, waitFor } from "@testing-library/react";

import type { UseStraitConnectionOptions } from "../src/utils/use-strait-connection";
import { useStraitConnection } from "../src/utils/use-strait-connection";
import { makeMockClient, makeWrapper } from "./helpers";

describe("useStraitConnection", () => {
  test("is connected when GET /health answers", async () => {
    const client = makeMockClient({
      "health.check": () => Promise.resolve({ status: "ok" }),
    });
    const { result } = renderHook(() => useStraitConnection(), {
      wrapper: makeWrapper({ client }),
    });

    await waitFor(() => expect(result.current.isConnected).toBe(true));
    expect(client.calls[0]?.method).toBe("health.check");
  });

  test("is not connected, with the error, when the check fails", async () => {
    const client = makeMockClient({
      "health.check": () => Promise.reject(new Error("offline")),
    });
    const { result } = renderHook(() => useStraitConnection(), {
      wrapper: makeWrapper({ client }),
    });

    await waitFor(() =>
      expect(result.current.error?.message).toContain("offline")
    );
    expect(result.current.isConnected).toBe(false);
  });

  test("checks again every pollInterval", async () => {
    const client = makeMockClient({
      "health.check": () => Promise.resolve({ status: "ok" }),
    });
    renderHook(() => useStraitConnection({ pollInterval: "10ms" }), {
      wrapper: makeWrapper({ client }),
    });

    await waitFor(() => expect(client.calls.length).toBeGreaterThan(2));
  });

  test.each([
    [{ intervalMs: 5000 }, "it is pollInterval now"],
    [{ pollInterval: "soon" }, "pollInterval is not a duration"],
    [{ pollInterval: 0 }, "pollInterval is 0 ms"],
  ])("refuses %j and does not check", (options, text) => {
    const client = makeMockClient();
    const { result } = renderHook(
      () => useStraitConnection(options as UseStraitConnectionOptions),
      { wrapper: makeWrapper({ client }) }
    );

    expect(result.current.isConnected).toBe(false);
    expect(result.current.error?.code).toBe("strait.invalid_config");
    expect(result.current.error?.message).toContain(text);
    expect(client.calls).toEqual([]);
  });
});
