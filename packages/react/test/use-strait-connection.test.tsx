import { describe, expect, test } from "bun:test";
import { renderHook, waitFor } from "@testing-library/react";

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
      expect((result.current.error as Error | undefined)?.message).toBe(
        "offline"
      )
    );
    expect(result.current.isConnected).toBe(false);
  });
});
