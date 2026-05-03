import { describe, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";

import { useCancelRun } from "../src/data/use-cancel-run";
import { makeMockClient, makeWrapper } from "./helpers";

describe("useCancelRun", () => {
  test("calls postV1RunsByRunIDCancel with runID", async () => {
    let received: unknown;
    const client = makeMockClient({
      postV1RunsByRunIDCancel: (input: unknown) => {
        received = input;
        return Promise.resolve({ ok: true });
      },
    });

    const { result } = renderHook(() => useCancelRun(), {
      wrapper: makeWrapper({ client }),
    });

    await act(async () => {
      result.current.mutate("run_42");
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(received).toEqual({ pathParams: { runID: "run_42" } });
  });

  test("invalidates run + runs query keys on success", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    const invalidations: unknown[] = [];
    const original = queryClient.invalidateQueries.bind(queryClient);
    queryClient.invalidateQueries = (filter?: unknown) => {
      invalidations.push(filter);
      return original(filter as never);
    };

    const client = makeMockClient({
      postV1RunsByRunIDCancel: () => Promise.resolve({}),
    });

    const { result } = renderHook(() => useCancelRun(), {
      wrapper: makeWrapper({ client, queryClient }),
    });

    await act(async () => {
      result.current.mutate("run_42");
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(invalidations).toContainEqual({
      queryKey: ["strait", "run", "run_42"],
    });
    expect(invalidations).toContainEqual({ queryKey: ["strait", "runs"] });
  });
});
