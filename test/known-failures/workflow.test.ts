/**
 * Bugs of workflows and of the test engine that are not fixed yet. See `test/support/known-failure.ts`.
 */
import { describe, expect } from "bun:test";
import { Schema } from "effect";
import { testWorkflow } from "../../src/testing";
import { defineWorkflow } from "../../src/workflow";
import { knownFailure } from "../support/known-failure";

const NOW = "2026-01-01T00:00:00.000Z";

/** Drives a workflow that starts a step and does not wait for it. */
const withLostStep = async (code: () => unknown) => {
  const flow = defineWorkflow({ name: "lost" }, (_: number, step) => {
    // The mistake: no await.
    void step.run("charge", code);
    return Promise.resolve("done");
  });
  const run = testWorkflow(flow, { input: 1, now: NOW });
  const { status, error } = await run.drive();
  return { status, message: error?.message, journal: run.journal() };
};

describe("a run that ends with a step nobody awaited", () => {
  knownFailure(
    "workflow-lost-step",
    "fails and names the step when the step failed",
    {
      observe: () =>
        withLostStep(() => {
          throw new Error("card refused");
        }),
      today: (seen) => {
        expect(seen.status).toBe("completed");
        expect(seen.journal).toMatchObject([
          {
            name: "charge",
            state: "running",
            error: { message: "card refused" },
          },
        ]);
      },
      wanted: (seen) => {
        expect(seen.status).toBe("failed");
        expect(seen.message).toContain("charge");
      },
    }
  );

  knownFailure(
    "workflow-lost-step-ok",
    "fails and names the step also when the step worked",
    {
      observe: () => withLostStep(() => "paid"),
      today: (seen) => {
        expect(seen.status).toBe("completed");
        expect(seen.journal).toMatchObject([
          { name: "charge", state: "completed" },
        ]);
      },
      wanted: (seen) => {
        expect(seen.status).toBe("failed");
        expect(seen.message).toContain("charge");
      },
    }
  );
});

knownFailure(
  "workflow-code-changed-names",
  "code_changed names the step of the journal the code did not meet",
  {
    observe: async () => {
      let name = "charge-card";
      const flow = defineWorkflow(
        { name: "renamed" },
        async (_: number, step) => {
          await step.run(name, () => 1);
          await step.sleep("nap", "1h");
          return "done";
        }
      );
      const run = testWorkflow(flow, { input: 1, now: NOW });
      await run.drive();
      name = "take-payment";
      await run.advance("2h");
      return run.drive();
    },
    today: (seen) => {
      expect(seen.reason).toBe("code_changed");
      expect(seen.error?.message).not.toContain("charge-card");
    },
    wanted: (seen) => {
      expect(seen.reason).toBe("code_changed");
      expect(seen.error?.message).toContain("charge-card");
    },
  }
);

knownFailure(
  "testing-invoke-output",
  "resolveInvoke refuses an output the schema of the child refuses",
  {
    observe: async () => {
      const child = defineWorkflow(
        {
          name: "receipt",
          input: Schema.String,
          output: Schema.Struct({ sent: Schema.Boolean }),
        },
        () => Promise.resolve({ sent: true })
      );
      const parent = defineWorkflow({ name: "order" }, (_: number, step) =>
        step.invoke("send", child, "ada")
      );
      const run = testWorkflow(parent, { input: 1, now: NOW });
      await run.drive();
      const resolved = await run
        .resolveInvoke("send", { output: { sent: "not a boolean" } })
        .then(
          () => "taken",
          () => "refused"
        );
      return { resolved, end: await run.drive().catch(() => undefined) };
    },
    today: (seen) => {
      expect(seen.resolved).toBe("taken");
      expect(seen.end).toMatchObject({
        status: "completed",
        output: { sent: "not a boolean" },
      });
    },
    wanted: (seen) => expect(seen.resolved).toBe("refused"),
  }
);
