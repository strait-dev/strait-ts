/** `testWorkflow.fromRun`: one run of a client or of a file, retraced on a workflow. */
import { describe, expect, test } from "bun:test";
import { z } from "zod";
import type { AnyWorkflow } from "../../src/index";
import { defineWorkflow, RunId } from "../../src/index";
import type { JournalRow, TestEngineErrorCode } from "../../src/testing/index";
import { testWorkflow } from "../../src/testing/index";
import { rejection } from "../client/flavors";
import type { World } from "./world";
import { clientOf, project, refOf } from "./world";

const never = (): never => {
  throw new Error("a step ran");
};
const checkout = defineWorkflow(
  { slug: "checkout", input: z.object({ orderId: z.string() }) },
  async ({ orderId }, step) => {
    await step.run(`charge-${orderId}`, never);
    await step.run("ship", never);
  }
);
const charged: JournalRow = {
  name: "charge-ord_1",
  type: "run",
  state: "completed",
};
const input = { orderId: "ord_1" };

/** The code of the error `fromRun` rejects with. */
const codeOf = async (promise: Promise<unknown>) =>
  (await rejection(promise)).code as TestEngineErrorCode;

describe("a run of a client", () => {
  const world: World = {
    runs: [
      // An ended run fits or not as an open one does.
      {
        id: "run_1",
        slug: "checkout",
        status: "completed",
        input,
        journal: [charged],
      },
      { id: "run_2", slug: "other" },
    ],
  };

  test("fits, or breaks with the step", async () => {
    const { fetch, seen } = project(world);
    const client = clientOf(fetch);
    const runId = RunId("run_1");
    expect(await testWorkflow.fromRun(checkout, { client, runId })).toEqual({
      result: "ok",
      message: "The code reaches all 1 saved steps of the run.",
    });
    const renamed = defineWorkflow(
      { slug: "checkout" },
      async (_input: unknown, step) => step.run("pay", never)
    );
    expect(
      await testWorkflow.fromRun(renamed, { client, runId })
    ).toMatchObject({
      result: "breaks",
      mismatch: "step_not_met",
      step: "charge-ord_1",
      newSteps: ["pay"],
    });
    expect(seen.every(({ method }) => method === "GET")).toBe(true);
  });

  test("a run of another workflow is refused, and one that cannot be read is not checked", async () => {
    const client = clientOf(project(world).fetch);
    expect(
      await codeOf(
        testWorkflow.fromRun(checkout, { client, runId: RunId("run_2") })
      )
    ).toBe("strait.test_invalid_option");
    expect(
      await testWorkflow.fromRun(checkout, { client, runId: RunId("run_9") })
    ).toMatchObject({ result: "not_checked", reason: "unreadable" });
  });
});

describe("a run of a file", () => {
  test("fits the workflow with its input", async () => {
    expect(
      await testWorkflow.fromRun(checkout, { input, journal: [charged] })
    ).toMatchObject({ result: "ok" });
    expect(
      await testWorkflow.fromRun(checkout, {
        input: { orderId: "ord_2" },
        journal: [charged],
      })
    ).toMatchObject({ result: "breaks", newSteps: ["charge-ord_2"] });
  });

  test("the journal of a test run is one", async () => {
    const nap = defineWorkflow(
      { slug: "nap" },
      async (_input: undefined, step) => {
        await step.run("a", () => 1);
        await step.sleep("nap", "1h");
      }
    );
    const run = testWorkflow(nap);
    await run.drive();
    expect(
      await testWorkflow.fromRun(nap, { journal: run.journal() })
    ).toMatchObject({ result: "ok" });
  });

  test("a result kept by reference is not checked", async () => {
    const journal = [{ ...charged, result_ref: refOf("values/v1", "1") }];
    expect(
      await testWorkflow.fromRun(checkout, { input, journal })
    ).toMatchObject({ result: "not_checked", reason: "unreadable" });
  });

  test("code that hangs ends at the timeout", async () => {
    const hangs = defineWorkflow(
      { slug: "hangs" },
      (_input: undefined) => new Promise<null>(() => undefined)
    );
    expect(
      await testWorkflow.fromRun(hangs, { journal: [], timeout: 20 })
    ).toMatchObject({ result: "not_checked", reason: "timed_out" });
  });

  test("rows, inputs, timeouts and workflows that are none are refused", async () => {
    expect(
      await codeOf(
        testWorkflow.fromRun(checkout, {
          input,
          journal: [{ name: "a", type: "run", state: "running" }],
        })
      )
    ).toBe("strait.test_invalid_journal");
    const any = defineWorkflow(
      { slug: "any" },
      async (_input: unknown) => null
    );
    expect(
      await codeOf(testWorkflow.fromRun(any, { input: 1n, journal: [] }))
    ).toBe("strait.test_not_json");
    const fake = { slug: "fake" } as unknown as AnyWorkflow;
    expect(
      await codeOf(testWorkflow.fromRun(fake, { journal: [] } as never))
    ).toBe("strait.test_not_a_workflow");
    expect(
      (await rejection(testWorkflow.fromRun(any, { journal: [], timeout: -1 })))
        .code
    ).toBe("strait.invalid_input");
  });
});
