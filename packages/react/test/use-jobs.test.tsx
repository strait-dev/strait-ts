import { describe, expect, test } from "bun:test";
import { renderHook, waitFor } from "@testing-library/react";

import { useJobs } from "../src/data/use-jobs";
import { useRun } from "../src/data/use-run";
import { useRuns } from "../src/data/use-runs";
import { makeMockClient, makeWrapper } from "./helpers";

describe("useJobs", () => {
  test("returns data after a successful query", async () => {
    const client = makeMockClient({
      getV1Jobs: () => Promise.resolve([{ id: "job_1" }, { id: "job_2" }]),
    });
    const { result } = renderHook(() => useJobs(), {
      wrapper: makeWrapper({ client }),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual([{ id: "job_1" }, { id: "job_2" }]);
  });

  test("surfaces errors when the operation rejects", async () => {
    const client = makeMockClient({
      getV1Jobs: () => Promise.reject(new Error("boom")),
    });
    const { result } = renderHook(() => useJobs(), {
      wrapper: makeWrapper({ client }),
    });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect((result.current.error as Error).message).toBe("boom");
  });

  test("does not run when enabled is false", async () => {
    let calls = 0;
    const client = makeMockClient({
      getV1Jobs: () => {
        calls++;
        return Promise.resolve([]);
      },
    });
    const { result } = renderHook(() => useJobs({ enabled: false }), {
      wrapper: makeWrapper({ client }),
    });

    expect(result.current.fetchStatus).toBe("idle");
    expect(calls).toBe(0);
  });

  test("forwards query params to the operation", async () => {
    let received: unknown;
    const client = makeMockClient({
      getV1Jobs: (input?: { query?: Record<string, string> }) => {
        received = input;
        return Promise.resolve([]);
      },
    });
    const { result } = renderHook(
      () => useJobs({ query: { project_id: "proj_1" } }),
      { wrapper: makeWrapper({ client }) }
    );

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(received).toEqual({ query: { project_id: "proj_1" } });
  });
});

describe("useRuns", () => {
  test("fetches runs with query params", async () => {
    let received: unknown;
    const client = makeMockClient({
      getV1Runs: (input?: { query?: Record<string, string> }) => {
        received = input;
        return Promise.resolve([{ id: "run_1" }]);
      },
    });
    const { result } = renderHook(
      () => useRuns({ query: { status: "failed" } }),
      { wrapper: makeWrapper({ client }) }
    );

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(received).toEqual({ query: { status: "failed" } });
    expect(result.current.data).toEqual([{ id: "run_1" }]);
  });
});

describe("useRun", () => {
  test("fetches a single run by id", async () => {
    let received: unknown;
    const client = makeMockClient({
      getV1RunsByRunID: (input?: { pathParams?: { runID: string } }) => {
        received = input;
        return Promise.resolve({ id: "run_42", status: "completed" });
      },
    });
    const { result } = renderHook(() => useRun("run_42"), {
      wrapper: makeWrapper({ client }),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(received).toEqual({ pathParams: { runID: "run_42" } });
    expect(result.current.data).toEqual({ id: "run_42", status: "completed" });
  });

  test("respects enabled:false", () => {
    let calls = 0;
    const client = makeMockClient({
      getV1RunsByRunID: () => {
        calls++;
        return Promise.resolve({});
      },
    });
    renderHook(() => useRun("run_1", { enabled: false }), {
      wrapper: makeWrapper({ client }),
    });
    expect(calls).toBe(0);
  });
});
