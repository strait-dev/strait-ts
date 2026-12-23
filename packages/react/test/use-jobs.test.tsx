import { describe, expect, test } from "bun:test";
import { renderHook, waitFor } from "@testing-library/react";

import { useJobs } from "../src/data/use-jobs";
import { useRun } from "../src/data/use-run";
import { useRuns } from "../src/data/use-runs";
import { makeMockClient, makeWrapper, page } from "./helpers";

describe("useJobs", () => {
  test("gives the v2 page envelope of GET /v2/jobs", async () => {
    const client = makeMockClient({
      "jobs.list": () =>
        Promise.resolve(page([{ id: "job_1" }, { id: "job_2" }], "c_2")),
    });
    const { result } = renderHook(() => useJobs(), {
      wrapper: makeWrapper({ client }),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual({
      data: [{ id: "job_1" }, { id: "job_2" }],
      has_more: true,
      next_cursor: "c_2",
    } as never);
  });

  test("forwards the query, with the cursor of the next page", async () => {
    const client = makeMockClient({
      "jobs.list": () => Promise.resolve(page([])),
    });
    const { result } = renderHook(
      () => useJobs({ query: { slug: "send-email", cursor: "c_2" } }),
      { wrapper: makeWrapper({ client }) }
    );

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(client.calls).toEqual([
      {
        method: "jobs.list",
        input: { query: { slug: "send-email", cursor: "c_2" } },
      },
    ]);
  });

  test("surfaces errors when the call rejects", async () => {
    const client = makeMockClient({
      "jobs.list": () => Promise.reject(new Error("boom")),
    });
    const { result } = renderHook(() => useJobs(), {
      wrapper: makeWrapper({ client }),
    });

    await waitFor(() => expect(result.current.isError).toBe(true));
    // A client of the app's own may throw anything: the hook still gives an error of the SDK.
    expect(result.current.error).toMatchObject({
      _tag: "StraitError",
      code: "strait.transport",
      cause: new Error("boom"),
    });
    expect(result.current.error?.message).toContain("boom");
  });

  test("does not run when enabled is false", () => {
    const client = makeMockClient({
      "jobs.list": () => Promise.resolve(page([])),
    });
    const { result } = renderHook(() => useJobs({ enabled: false }), {
      wrapper: makeWrapper({ client }),
    });

    expect(result.current.fetchStatus).toBe("idle");
    expect(client.calls).toEqual([]);
  });
});

describe("useRuns", () => {
  test("gives the page of GET /v2/runs for the query", async () => {
    const client = makeMockClient({
      "runs.list": () => Promise.resolve(page([{ id: "run_1" }])),
    });
    const { result } = renderHook(
      () => useRuns({ query: { status: "failed", kind: "job" } }),
      { wrapper: makeWrapper({ client }) }
    );

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.data).toEqual([{ id: "run_1" }] as never);
    expect(result.current.data?.has_more).toBe(false);
    expect(client.calls[0]).toEqual({
      method: "runs.list",
      input: { query: { status: "failed", kind: "job" } },
    });
  });
});

describe("useRun", () => {
  test("reads GET /v2/runs/{run_id}", async () => {
    const client = makeMockClient({
      "runs.get": () => Promise.resolve({ id: "run_1", status: "running" }),
    });
    const { result } = renderHook(() => useRun("run_1"), {
      wrapper: makeWrapper({ client }),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.status).toBe("running");
    expect(client.calls[0]).toEqual({
      method: "runs.get",
      input: { path: { run_id: "run_1" } },
    });
  });

  test("does not run when enabled is false", () => {
    const client = makeMockClient();
    const { result } = renderHook(() => useRun("run_1", { enabled: false }), {
      wrapper: makeWrapper({ client }),
    });
    expect(result.current.fetchStatus).toBe("idle");
    expect(client.calls).toEqual([]);
  });
});
