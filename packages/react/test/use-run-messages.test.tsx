import { describe, expect, test } from "bun:test";
import type { RunStreamMessage, StraitClient } from "@strait/ts";
import { createClient, StraitError } from "@strait/ts";
import { renderHook, waitFor } from "@testing-library/react";

import { useRunMessages } from "../src/sse/use-run-messages";
import { makeMockClient, makeWrapper } from "./helpers";

const message = (n: number) =>
  ({ type: "event", data: { n } }) as unknown as RunStreamMessage;

describe("useRunMessages", () => {
  test("gives each message to onMessage and keeps the last, then says the stream ended", async () => {
    const heard: unknown[] = [];
    const client = makeMockClient(
      {},
      { messages: { run_1: [message(1), message(2)] } }
    );
    const { result } = renderHook(
      () => useRunMessages("run_1", (each) => heard.push(each)),
      { wrapper: makeWrapper({ client }) }
    );
    expect(result.current.connection).toBe("connected");
    await waitFor(() => expect(result.current.connection).toBe("closed"));
    expect(heard).toEqual([message(1), message(2)]);
    expect(result.current).toEqual({
      latest: message(2),
      connection: "closed",
      error: null,
    });
  });

  test("a run that had ended before the hook gives its end", async () => {
    const client = createClient({
      apiKey: "sk_test",
      apiUrl: "https://app.example.com/strait",
      fetch: (input) =>
        Promise.resolve(
          String(input instanceof Request ? input.url : input).endsWith(
            "/stream"
          )
            ? Response.json(
                { error: { code: "gone", message: "the run has ended" } },
                { status: 410 }
              )
            : Response.json({
                id: "run_1",
                kind: "job",
                target: { kind: "job", id: "job_1" },
                project_id: "proj_1",
                parent_run_id: null,
                replay_of_run_id: null,
                schedule_id: null,
                triggered_by: "api",
                status: "completed",
                attempt: 1,
                created_at: "2026-01-01T00:00:00Z",
              })
        ),
    });
    const { result } = renderHook(() => useRunMessages("run_1"), {
      wrapper: makeWrapper({ client }),
    });
    await waitFor(() =>
      expect(result.current.connection).not.toBe("connected")
    );
    expect(result.current).toMatchObject({
      latest: { type: "status_change", status: "completed" },
      connection: "closed",
      error: null,
    });
  });

  test("an error of the stream is kept, and the stream is over", async () => {
    const lost = new StraitError({
      code: "strait.transport",
      message: "the stream broke",
    });
    const client = {
      subscribe: () => ({
        [Symbol.asyncIterator]: () => ({
          next: () => Promise.reject(lost),
        }),
      }),
    } as unknown as StraitClient;
    const { result } = renderHook(() => useRunMessages("run_1"), {
      wrapper: makeWrapper({ client }),
    });
    await waitFor(() => expect(result.current.error).toBe(lost));
    expect(result.current.connection).toBe("error");
  });

  test("another run lets the first stream go, and null goes back to idle", async () => {
    const client = makeMockClient({}, { messages: { run_1: [message(1)] } });
    const { result, rerender } = renderHook(
      ({ id }: { id: string | null }) => useRunMessages(id),
      {
        wrapper: makeWrapper({ client }),
        initialProps: { id: "run_1" as string | null },
      }
    );
    await waitFor(() => expect(result.current.latest).toEqual(message(1)));
    rerender({ id: "run_2" });
    // The message of the first run is never shown for the second.
    expect(result.current).toMatchObject({
      latest: null,
      connection: "connected",
    });
    expect(client.released).toContain("run_1");
    rerender({ id: null });
    expect(client.released).toContain("run_2");
    expect(result.current).toEqual({
      latest: null,
      connection: "idle",
      error: null,
    });
    expect(client.subscribed).toEqual(["run_1", "run_2"]);
  });
});
