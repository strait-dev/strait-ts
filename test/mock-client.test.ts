import { describe, expect, test } from "bun:test";

import { createMockClient } from "../src/client";

describe("createMockClient", () => {
  test("supports operationsPromise and records calls", async () => {
    const client = createMockClient({
      handlers: {
        getHealth: () => ({ status: "ok" }),
      },
    });

    await expect(client.operationsPromise.getHealth({})).resolves.toEqual({
      status: "ok",
    });
    expect(client.mock.getCalls("getHealth")).toHaveLength(1);
  });

  test("supports high-level and namespaced methods", async () => {
    const client = createMockClient({
      handlers: {
        postSdkV1RunsByRunIDLog: (input) => ({
          id: "evt_1",
          created_at: "2026-01-01T00:00:00Z",
          message:
            (input.body as { message?: string | undefined } | undefined)
              ?.message ?? "missing",
          run_id: input.pathParams.runID,
          type: "log",
        }),
        getHealth: () => ({ status: "ok" }),
      },
    });

    await expect(
      client.logRun({
        pathParams: { runID: "run_1" },
        body: { message: "demo" } as never,
        successStatus: [201],
      })
    ).resolves.toEqual({
      id: "evt_1",
      created_at: "2026-01-01T00:00:00Z",
      message: "demo",
      run_id: "run_1",
      type: "log",
    });
    await expect(client.health.list({})).resolves.toEqual({
      status: "ok",
    });
  });

  test("supports result helpers for mutating operations", async () => {
    const client = createMockClient({
      handlers: {
        postV1Jobs: () => {
          throw new Error("boom");
        },
      },
    });

    const result = await client.createJobResult({ body: {} as never });
    expect(result.ok).toBe(false);
    expect(() => result.unwrap()).toThrow("boom");
  });

  test("supports Effect surfaces via run", async () => {
    const client = createMockClient({
      handlers: {
        getHealth: () => ({ status: "ok" }),
      },
    });

    const { getHealth } = client.operations;
    // biome-ignore lint/suspicious/noUnnecessaryConditions: noUncheckedIndexedAccess makes this lookup optional
    if (!getHealth) {
      throw new Error("getHealth is missing");
    }
    await expect(client.run(getHealth({}))).resolves.toEqual({
      status: "ok",
    });
  });

  test("throws on unhandled operations by default", async () => {
    const client = createMockClient();

    await expect(client.operationsPromise.getHealth({})).rejects.toThrow(
      "No mock handler registered for operation: getHealth"
    );
  });
});
