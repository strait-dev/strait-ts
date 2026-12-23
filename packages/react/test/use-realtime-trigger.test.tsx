import { describe, expect, test } from "bun:test";
import { StraitError } from "@strait/ts";
import { act, renderHook, waitFor } from "@testing-library/react";

import { useRealtimeTrigger } from "../src/triggers/use-realtime-trigger";
import { makeMockClient, makeWrapper } from "./helpers";

describe("useRealtimeTrigger", () => {
  test("triggers the job and follows the run it started until it ended", async () => {
    const client = makeMockClient(
      {
        "jobs.trigger": () =>
          Promise.resolve({ id: "run_9", idempotency_hit: false }),
      },
      {
        messages: {
          run_9: [
            { type: "status_change", status: "running" },
            { type: "status_change", status: "completed", result: 42 },
          ],
        },
      }
    );
    const { result } = renderHook(() => useRealtimeTrigger("job_1"), {
      wrapper: makeWrapper({ client }),
    });

    expect(result.current.run).toBeNull();
    act(() => {
      result.current.trigger({ sku: "ABC" });
    });

    await waitFor(() => expect(result.current.run?.status).toBe("completed"));
    expect(result.current.run?.result).toBe(42);
    expect(result.current.runId).toBe("run_9");
    expect(client.calls[0]).toEqual({
      method: "jobs.trigger",
      input: { path: { job_id: "job_1" }, body: { payload: { sku: "ABC" } } },
    });
    expect(client.subscribed).toEqual(["run_9"]);
  });

  test("a trigger that started no run yet follows nothing", async () => {
    const client = makeMockClient({
      "jobs.trigger": () =>
        Promise.resolve({ idempotency_hit: false, debounced: true }),
    });
    const { result } = renderHook(() => useRealtimeTrigger("job_1"), {
      wrapper: makeWrapper({ client }),
    });

    act(() => {
      result.current.trigger();
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.runId).toBeNull();
    expect(client.subscribed).toEqual([]);
    expect(client.calls[0]?.input).toEqual({
      path: { job_id: "job_1" },
      body: {},
    });
  });

  test("surfaces the error of a refused trigger", async () => {
    const client = makeMockClient({
      "jobs.trigger": () =>
        Promise.reject(
          new StraitError({ code: "not_found", message: "refused" })
        ),
    });
    const { result } = renderHook(() => useRealtimeTrigger("job_1"), {
      wrapper: makeWrapper({ client }),
    });

    act(() => {
      result.current.trigger();
    });

    await waitFor(() => expect(result.current.error?.code).toBe("not_found"));
  });
});
