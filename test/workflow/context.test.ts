/**
 * The third argument of a workflow, `ctx`: the id and the idempotency key of the run, equal in every call of it, its
 * cleanup call included, in both flavors and by each way a call reaches the code.
 */
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { defineWorkflow as defineEffectWorkflow } from "../../src/effect/index";
import { testWorkflow } from "../../src/testing/index";
import type { WorkflowContext } from "../../src/workflow/index";
import { defineWorkflow } from "../../src/workflow/index";
import type { Intake } from "./drive";
import { baseCall, Drive } from "./drive";

const promiseFlow = (seen: WorkflowContext[]) =>
  defineWorkflow({ slug: "flow" }, async (_: unknown, step, ctx) => {
    seen.push(ctx);
    await step.defer("undo", () => undefined);
    await step.run("a", () => 1);
    await step.sleep("nap", "1h");
    return await step.run("b", () => ctx.runId);
  });
const effectFlow = (seen: WorkflowContext[]) =>
  defineEffectWorkflow({ slug: "flow" }, (_: unknown, step, ctx) =>
    Effect.gen(function* () {
      seen.push(ctx);
      yield* step.defer("undo", () => Effect.void);
      yield* step.run("a", () => Effect.succeed(1));
      yield* step.sleep("nap", "1h");
      return yield* step.run("b", () => Effect.succeed(ctx.runId));
    })
  );

const wanted = {
  idempotencyKey: baseCall.idempotency_key,
  runId: baseCall.run_id,
};

for (const [flavor, flowOf] of [
  ["Promise", promiseFlow],
  ["Effect", effectFlow],
] as const) {
  describe(`the ctx of a workflow (${flavor})`, () => {
    test.each(["direct", "http", "stream"] satisfies Intake[])(
      "is the same in every call of a run, over %s",
      async (intake) => {
        const seen: WorkflowContext[] = [];
        const drive = new Drive({ intake });
        const flow = flowOf(seen);
        for (const _ of [1, 2, 3]) {
          // biome-ignore lint/performance/noAwaitInLoops: one call after the other
          expect((await drive.call(flow)).outcome).toBe("waiting");
        }
        expect(seen).toEqual([wanted, wanted, wanted] as never);
      }
    );

    test("is that of the run that ended in its cleanup call, which has a run of its own", async () => {
      const seen: WorkflowContext[] = [];
      const flow = flowOf(seen);
      const drive = new Drive();
      await drive.call(flow);
      const parent = drive.strait.journal();
      const cleanup = new Drive();
      const outcome = await cleanup.call(flow, {
        run_id: "run_01h455vb4pex5vsknk084sn03c",
        cleanup: {
          run_id: baseCall.run_id,
          journal: parent,
          steps: parent.length,
        },
      });
      expect(outcome.outcome).toBe("completed");
      expect(seen).toEqual([wanted, wanted] as never);
    });

    test("testWorkflow gives it, the same after a crash and in the cleanup", async () => {
      const seen: WorkflowContext[] = [];
      const run = testWorkflow(flowOf(seen));
      run.crash({ step: "a" });
      await run.drive();
      const { cleanup, output, status } = await run.advance("1h");
      expect(status).toBe("completed");
      expect(String(output)).toBe("run_test");
      expect(cleanup?.status).toBe("completed");
      expect(seen.length).toBeGreaterThan(3);
      for (const ctx of seen) {
        expect(ctx).toEqual({
          idempotencyKey: "ik_test",
          runId: "run_test",
        } as never);
      }
    });
  });
}
