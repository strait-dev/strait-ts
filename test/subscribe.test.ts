import { describe, expect, test } from "bun:test";
import type { RunStreamEvent } from "../src/composition/subscribe";
import { subscribeToRun } from "../src/composition/subscribe";

type MockEvent = RunStreamEvent;

const makeEvent = (id: string, type = "log"): MockEvent => ({
  id,
  type,
  created_at: new Date().toISOString(),
  run_id: "run_1",
  message: `Event ${id}`,
});

describe("subscribeToRun", () => {
  test("yields events from listEvents response", async () => {
    const events = [makeEvent("e1"), makeEvent("e2")];
    let callCount = 0;

    const listEvents = () => {
      callCount += 1;
      if (callCount === 1) {
        return Promise.resolve({ data: events });
      }
      return Promise.resolve({ data: [] });
    };

    const getRun = () => Promise.resolve({ status: "completed" });

    const received: RunStreamEvent[] = [];
    for await (const event of subscribeToRun(listEvents, getRun, "run_1")) {
      received.push(event);
    }

    expect(received.length).toBeGreaterThanOrEqual(2);
    expect(received[0]?.id).toBe("e1");
    expect(received[1]?.id).toBe("e2");
  });

  test("stops when run reaches terminal status", async () => {
    let pollCount = 0;

    const listEvents = () => {
      pollCount += 1;
      return Promise.resolve({ data: [makeEvent(`e${pollCount}`)] });
    };

    let statusCallCount = 0;
    const getRun = () => {
      statusCallCount += 1;
      return Promise.resolve({
        status: statusCallCount >= 2 ? "completed" : "executing",
      });
    };

    const received: RunStreamEvent[] = [];
    for await (const event of subscribeToRun(listEvents, getRun, "run_1", {
      initialDelayMs: 1,
      maxDelayMs: 5,
    })) {
      received.push(event);
    }

    expect(received.length).toBeGreaterThan(0);
    // Should have stopped after detecting "completed"
    expect(statusCallCount).toBeGreaterThanOrEqual(2);
  });

  test("respects AbortSignal cancellation", async () => {
    const controller = new AbortController();
    let pollCount = 0;

    const listEvents = () => {
      pollCount += 1;
      if (pollCount >= 2) {
        controller.abort();
      }
      return Promise.resolve({ data: [makeEvent(`e${pollCount}`)] });
    };

    const getRun = () => Promise.resolve({ status: "executing" });

    const received: RunStreamEvent[] = [];
    for await (const event of subscribeToRun(listEvents, getRun, "run_1", {
      signal: controller.signal,
      initialDelayMs: 1,
    })) {
      received.push(event);
    }

    expect(received.length).toBeGreaterThan(0);
    expect(pollCount).toBeLessThanOrEqual(3);
  });

  test("yields events filtered by eventTypes", async () => {
    let capturedQuery: Record<string, string | undefined> | undefined;

    const listEvents = (input: {
      pathParams: { runID: string };
      query?: Record<string, string | undefined>;
    }) => {
      capturedQuery = input.query;
      return Promise.resolve({ data: [] });
    };

    const getRun = () => Promise.resolve({ status: "completed" });

    const gen = subscribeToRun(listEvents, getRun, "run_1", {
      eventTypes: ["log", "progress"],
    });

    // Consume the generator
    for await (const _ of gen) {
      // noop
    }

    expect(capturedQuery?.type).toBe("log,progress");
  });
});
