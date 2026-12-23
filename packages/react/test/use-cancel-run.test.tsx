import { describe, expect, test } from "bun:test";
import { StraitError } from "@strait/ts";
import { QueryClient } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";

import { useCancelRun } from "../src/data/use-cancel-run";
import { makeMockClient, makeWrapper } from "./helpers";

describe("useCancelRun", () => {
  test("calls POST /v2/runs/{run_id}/cancel and invalidates the run and the runs", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const invalidated: unknown[] = [];
    const original = queryClient.invalidateQueries.bind(queryClient);
    queryClient.invalidateQueries = ((filters?: unknown) => {
      invalidated.push(filters);
      return original(filters as never);
    }) as typeof queryClient.invalidateQueries;
    const client = makeMockClient({
      "runs.cancel": () => Promise.resolve({ status: "canceled" }),
    });
    const { result } = renderHook(() => useCancelRun(), {
      wrapper: makeWrapper({ client, queryClient }),
    });

    act(() => {
      result.current.mutate("run_1");
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(client.calls).toEqual([
      { method: "runs.cancel", input: { path: { run_id: "run_1" } } },
    ]);
    expect(invalidated).toContainEqual({
      queryKey: ["strait", "run", "run_1"],
    });
    expect(invalidated).toContainEqual({ queryKey: ["strait", "runs"] });
  });

  test("surfaces the error of a refused cancel", async () => {
    const client = makeMockClient({
      "runs.cancel": () =>
        Promise.reject(
          new StraitError({ code: "run_ended", message: "refused" })
        ),
    });
    const { result } = renderHook(() => useCancelRun(), {
      wrapper: makeWrapper({ client }),
    });

    act(() => {
      result.current.mutate("run_1");
    });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error?.code).toBe("run_ended");
  });
});
