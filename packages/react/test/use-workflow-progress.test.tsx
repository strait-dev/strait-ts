import { afterEach, describe, expect, test } from "bun:test";
import { renderHook, waitFor } from "@testing-library/react";

import { useWorkflowProgress } from "../src/sse/use-workflow-progress";
import { makeMockClient, makeSseStream, makeWrapper } from "./helpers";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("useWorkflowProgress", () => {
  test("computes completedCount/totalCount/isComplete from streamed steps", async () => {
    globalThis.fetch = ((_url: string) =>
      Promise.resolve(
        new Response(
          makeSseStream([
            {
              steps: [
                { id: "s1", status: "completed" },
                { id: "s2", status: "completed" },
                { id: "s3", status: "completed" },
              ],
            },
          ]),
          { status: 200 }
        )
      )) as typeof fetch;

    const client = makeMockClient(
      {
        getV1WorkflowRunsByWorkflowRunID: () => Promise.resolve({ steps: [] }),
      },
      { baseUrl: "https://api.test" }
    );

    const { result } = renderHook(() => useWorkflowProgress("wfr_1"), {
      wrapper: makeWrapper({ client }),
    });

    await waitFor(() => expect(result.current.totalCount).toBe(3));
    expect(result.current.completedCount).toBe(3);
    expect(result.current.isComplete).toBe(true);
  });

  test("partial completion is not isComplete", async () => {
    globalThis.fetch = ((_url: string) =>
      Promise.resolve(
        new Response(
          makeSseStream([
            {
              steps: [
                { id: "s1", status: "completed" },
                { id: "s2", status: "running" },
              ],
            },
          ]),
          { status: 200 }
        )
      )) as typeof fetch;

    const client = makeMockClient(
      {
        getV1WorkflowRunsByWorkflowRunID: () => Promise.resolve({ steps: [] }),
      },
      { baseUrl: "https://api.test" }
    );

    const { result } = renderHook(() => useWorkflowProgress("wfr_1"), {
      wrapper: makeWrapper({ client }),
    });

    await waitFor(() => expect(result.current.totalCount).toBe(2));
    expect(result.current.completedCount).toBe(1);
    expect(result.current.isComplete).toBe(false);
  });

  test("empty steps means isComplete is false", async () => {
    let resolveStream: ((stream: ReadableStream<Uint8Array>) => void) | null =
      null;
    globalThis.fetch = ((_url: string) =>
      new Promise((resolve) => {
        resolveStream = (stream) =>
          resolve(new Response(stream, { status: 200 }));
      })) as typeof fetch;

    const client = makeMockClient(
      {
        getV1WorkflowRunsByWorkflowRunID: () => Promise.resolve({ steps: [] }),
      },
      { baseUrl: "https://api.test" }
    );

    const { result } = renderHook(() => useWorkflowProgress("wfr_1"), {
      wrapper: makeWrapper({ client }),
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.totalCount).toBe(0);
    expect(result.current.completedCount).toBe(0);
    expect(result.current.isComplete).toBe(false);

    resolveStream?.(makeSseStream([]));
  });
});
