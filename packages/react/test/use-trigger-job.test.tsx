import { describe, expect, test } from "bun:test";
import { StraitError } from "@strait/ts";
import { QueryClient } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";

import { useTriggerJob } from "../src/data/use-trigger-job";
import { makeMockClient, makeWrapper } from "./helpers";

describe("useTriggerJob", () => {
  test("posts the payload to POST /v2/jobs/{job_id}/trigger and gives the run id", async () => {
    const client = makeMockClient({
      "jobs.trigger": () =>
        Promise.resolve({ id: "run_1", idempotency_hit: false }),
    });
    const { result } = renderHook(() => useTriggerJob(), {
      wrapper: makeWrapper({ client }),
    });

    act(() => {
      result.current.mutate({ jobId: "job_1", payload: { sku: "ABC" } });
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.id).toBe("run_1" as never);
    expect(client.calls).toEqual([
      {
        method: "jobs.trigger",
        input: { path: { job_id: "job_1" }, body: { payload: { sku: "ABC" } } },
      },
    ]);
  });

  test("sends the idempotency key as the Idempotency-Key header", async () => {
    const client = makeMockClient({
      "jobs.trigger": () =>
        Promise.resolve({ id: "run_1", idempotency_hit: true }),
    });
    const { result } = renderHook(() => useTriggerJob(), {
      wrapper: makeWrapper({ client }),
    });

    act(() => {
      result.current.mutate({ jobId: "job_1", idempotencyKey: "idem_1" });
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(client.calls[0]?.input).toEqual({
      path: { job_id: "job_1" },
      body: { payload: undefined },
      headers: { "Idempotency-Key": "idem_1" },
    });
  });

  test("invalidates the runs cache on success", async () => {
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
      "jobs.trigger": () =>
        Promise.resolve({ id: "run_1", idempotency_hit: false }),
    });
    const { result } = renderHook(() => useTriggerJob(), {
      wrapper: makeWrapper({ client, queryClient }),
    });

    act(() => {
      result.current.mutate({ jobId: "job_1" });
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(invalidated).toContainEqual({ queryKey: ["strait", "runs"] });
  });

  test("surfaces the error of a refused trigger", async () => {
    const client = makeMockClient({
      "jobs.trigger": () =>
        Promise.reject(
          new StraitError({ code: "job_paused", message: "refused" })
        ),
    });
    const { result } = renderHook(() => useTriggerJob(), {
      wrapper: makeWrapper({ client }),
    });

    act(() => {
      result.current.mutate({ jobId: "job_1" });
    });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error?.code).toBe("job_paused");
  });
});
