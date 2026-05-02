import { afterEach, describe, expect, test } from "bun:test";
import { act, renderHook, waitFor } from "@testing-library/react";

import { useRealtimeTrigger } from "../src/triggers/use-realtime-trigger";
import { makeMockClient, makeSseStream, makeWrapper } from "./helpers";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("useRealtimeTrigger", () => {
  test("trigger fires the mutation, captures runId, then opens SSE", async () => {
    const fetchUrls: string[] = [];
    globalThis.fetch = ((url: string) => {
      fetchUrls.push(url);
      return Promise.resolve(
        new Response(makeSseStream([{ status: "running" }]), {
          status: 200,
        })
      );
    }) as typeof fetch;

    let triggerInput: unknown;
    const client = makeMockClient(
      {
        postV1JobsByJobIDTrigger: (input: unknown) => {
          triggerInput = input;
          return Promise.resolve({ id: "run_42" });
        },
      },
      { baseUrl: "https://api.test" }
    );

    const { result } = renderHook(() => useRealtimeTrigger("process-data"), {
      wrapper: makeWrapper({ client }),
    });

    expect(result.current.isLoading).toBe(false);
    expect(result.current.run).toBeNull();

    act(() => {
      result.current.trigger({ sku: "ABC" });
    });

    await waitFor(() => expect(result.current.isStreaming).toBe(true), {
      timeout: 2000,
    });

    expect(triggerInput).toEqual({
      pathParams: { jobID: "process-data" },
      body: { payload: { sku: "ABC" } },
    });
    expect(fetchUrls).toContain(
      "https://api.test/v1/runs/run_42/stream"
    );
    await waitFor(() =>
      expect(result.current.run).toEqual({ status: "running" })
    );
  });

  test("does not open SSE before trigger fires", () => {
    let fetched = 0;
    globalThis.fetch = ((..._args: unknown[]) => {
      fetched++;
      return Promise.resolve(new Response("", { status: 200 }));
    }) as typeof fetch;

    const client = makeMockClient({}, { baseUrl: "https://api.test" });

    renderHook(() => useRealtimeTrigger("j"), {
      wrapper: makeWrapper({ client }),
    });

    expect(fetched).toBe(0);
  });

  test("surfaces mutation errors via the error field", async () => {
    globalThis.fetch = (() =>
      Promise.resolve(new Response("", { status: 200 }))) as typeof fetch;

    const client = makeMockClient(
      {
        postV1JobsByJobIDTrigger: () =>
          Promise.reject(new Error("trigger boom")),
      },
      { baseUrl: "https://api.test" }
    );

    const { result } = renderHook(() => useRealtimeTrigger("j"), {
      wrapper: makeWrapper({ client }),
    });

    act(() => {
      result.current.trigger({ x: 1 });
    });

    await waitFor(() => expect(result.current.error).toBeDefined());
    expect((result.current.error as Error).message).toBe("trigger boom");
  });
});
