import { describe, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";

import { useTriggerJob } from "../src/data/use-trigger-job";
import { makeMockClient, makeWrapper } from "./helpers";

describe("useTriggerJob", () => {
  test("calls postV1JobsByJobIDTrigger with payload + idempotency key", async () => {
    let received: unknown;
    const client = makeMockClient({
      postV1JobsByJobIDTrigger: (input: unknown) => {
        received = input;
        return Promise.resolve({ id: "run_1" });
      },
    });

    const { result } = renderHook(() => useTriggerJob(), {
      wrapper: makeWrapper({ client }),
    });

    await act(async () => {
      result.current.mutate({
        jobId: "process-data",
        payload: { sku: "ABC" },
        idempotencyKey: "idem_1",
      });
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(received).toEqual({
      pathParams: { jobID: "process-data" },
      body: { payload: { sku: "ABC" }, idempotency_key: "idem_1" },
    });
    expect(result.current.data).toEqual({ id: "run_1" });
  });

  test("invalidates the runs query cache on success", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    queryClient.setQueryData(["strait", "runs"], [{ id: "old" }]);

    const invalidations: unknown[] = [];
    const original = queryClient.invalidateQueries.bind(queryClient);
    queryClient.invalidateQueries = (filter?: unknown) => {
      invalidations.push(filter);
      return original(filter as never);
    };

    const client = makeMockClient({
      postV1JobsByJobIDTrigger: () => Promise.resolve({ id: "run_1" }),
    });

    const { result } = renderHook(() => useTriggerJob(), {
      wrapper: makeWrapper({ client, queryClient }),
    });

    await act(async () => {
      result.current.mutate({ jobId: "j" });
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(invalidations).toContainEqual({ queryKey: ["strait", "runs"] });
  });

  test("error state on operation rejection", async () => {
    const client = makeMockClient({
      postV1JobsByJobIDTrigger: () => Promise.reject(new Error("nope")),
    });

    const { result } = renderHook(() => useTriggerJob(), {
      wrapper: makeWrapper({ client }),
    });

    await act(async () => {
      result.current.mutate({ jobId: "j" });
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect((result.current.error as Error).message).toBe("nope");
  });

  test("omits idempotency_key when not provided", async () => {
    let received: { body?: Record<string, unknown> } | undefined;
    const client = makeMockClient({
      postV1JobsByJobIDTrigger: (input: { body?: Record<string, unknown> }) => {
        received = input;
        return Promise.resolve({ id: "run_2" });
      },
    });

    const { result } = renderHook(() => useTriggerJob(), {
      wrapper: makeWrapper({ client }),
    });

    await act(async () => {
      result.current.mutate({ jobId: "j", payload: { foo: "bar" } });
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(received?.body).toEqual({ payload: { foo: "bar" } });
    expect(received?.body).not.toHaveProperty("idempotency_key");
  });
});
