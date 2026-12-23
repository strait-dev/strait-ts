import { describe, expect, test } from "bun:test";
import { renderHook, waitFor } from "@testing-library/react";

import { useWorkflowProgress } from "../src/sse/use-workflow-progress";
import { makeMockClient, makeWrapper, page } from "./helpers";

const step = (ref: string, status: string) => ({
  id: `step_${ref}`,
  run_id: "run_1",
  step_ref: ref,
  status,
  attempt: 1,
});

describe("useWorkflowProgress", () => {
  test("reads the steps of GET /v2/runs/{run_id}/steps and reads them again on each change of the run", async () => {
    let reads = 0;
    const client = makeMockClient(
      {
        "runs.listSteps": () => {
          reads += 1;
          return Promise.resolve(
            page(
              reads === 1
                ? [step("charge", "completed"), step("ship", "running")]
                : [step("charge", "completed"), step("ship", "completed")]
            )
          );
        },
      },
      {
        messages: {
          run_1: [{ type: "status_change", status: "completed" }],
        },
      }
    );

    const { result } = renderHook(() => useWorkflowProgress("run_1"), {
      wrapper: makeWrapper({ client }),
    });

    await waitFor(() => expect(result.current.isComplete).toBe(true));
    expect(result.current.completedCount).toBe(2);
    expect(result.current.totalCount).toBe(2);
    expect(result.current.status).toBe("completed");
    expect(client.calls[0]).toEqual({
      method: "runs.listSteps",
      input: { path: { run_id: "run_1" } },
    });
  });

  test("is not complete without steps", async () => {
    const client = makeMockClient({
      "runs.listSteps": () => Promise.resolve(page([])),
    });
    const { result } = renderHook(() => useWorkflowProgress("run_1"), {
      wrapper: makeWrapper({ client }),
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.totalCount).toBe(0);
    expect(result.current.isComplete).toBe(false);
    expect(result.current.connection).toBe("connected");
  });
});
