/**
 * An error the SDK makes for a step starts its stack at the line of the user that called the step, in both flavors, and
 * the log has the same stack.
 */
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import type {
  Step as EffectStep,
  UndeclaredError,
} from "../../src/effect/index";
import { defineWorkflow as defineEffectWorkflow } from "../../src/effect/index";
import type { LogEntry } from "../../src/serve";
import { serve } from "../../src/serve";
import type { Step } from "../../src/workflow/index";
import { defineWorkflow } from "../../src/workflow/index";
import { signV1 } from "../serve/harness";
import type { AnyWorkflow } from "./drive";
import { baseCall, WORKFLOW_SECRET } from "./drive";

const INSIDE = /node_modules|\/src\/(?:workflow|client|job)\//u;

const linesOf = (stack: string | undefined): readonly string[] =>
  (stack ?? "").split("\n").filter((line) => line.trim().startsWith("at "));

/** A misuse of each step, in a function whose name must be the first line of the stack. */
const CALLS: Readonly<Record<string, (step: Step) => Promise<unknown>>> = {
  run: async function userCode(step) {
    await step.run("", () => 1);
  },
  sleep: async function userCode(step) {
    await step.sleep("nap", "1 year" as never);
  },
  sleepUntil: async function userCode(step) {
    await step.sleepUntil("until", "never");
  },
  waitForEvent: async function userCode(step) {
    await step.waitForEvent("wait", { event: "" });
  },
  invoke: async function userCode(step) {
    await step.invoke("child", "send-email" as never, {} as never);
  },
  all: async function userCode(step) {
    await step.all("all", { a: 1 } as never);
  },
  race: async function userCode(step) {
    await step.race("race", {});
  },
  select: async function userCode(step) {
    await step.select("pick", {});
  },
  defer: async function userCode(step) {
    await step.defer("undo", "later" as never);
  },
  patched: async function userCode(step) {
    await step.patched("");
  },
};

// Each keeps its effect first: Bun takes a function that returns a call off the stack.
const EFFECTS: Readonly<
  Record<string, (step: EffectStep) => Effect.Effect<unknown, UndeclaredError>>
> = {
  run: function userCode(step) {
    const effect = step.run("", Effect.succeed(1));
    return effect;
  },
  sleep: function userCode(step) {
    const effect = step.sleep("nap", "1 year" as never);
    return effect;
  },
  waitForEvent: function userCode(step) {
    const effect = step.waitForEvent("wait", { event: "" });
    return effect;
  },
  invoke: function userCode(step) {
    const effect = step.invoke("child", "send-email" as never, {} as never);
    return effect;
  },
  select: function userCode(step) {
    const effect = step.select("pick", {});
    return effect;
  },
};

/** One call of the workflow over `serve()`: what the log says of it. */
const logOf = async (flow: AnyWorkflow): Promise<LogEntry | undefined> => {
  const entries: LogEntry[] = [];
  const handler = serve({
    workflows: [flow],
    signingSecret: WORKFLOW_SECRET,
    codeVersion: baseCall.code_version,
    apiUrl: "http://127.0.0.1:1",
    logger: (entry) => entries.push(entry),
  });
  const body = JSON.stringify(baseCall);
  const timestamp = String(Math.floor(Date.now() / 1000));
  await handler(
    new Request("https://app.example.com/api/strait", {
      method: "POST",
      headers: {
        "content-type": "application/vnd.strait.workflow-call+json",
        "x-run-id": baseCall.run_id,
        "x-run-token": "run-token",
        "x-strait-timestamp": timestamp,
        "x-strait-signature": await signV1(
          WORKFLOW_SECRET,
          timestamp,
          baseCall.run_id,
          body
        ),
      },
      body,
    })
  );
  return entries.find(({ event }) => event === "attempt_failed");
};

const expectUserFirst = (stack: string | undefined) => {
  const [first = ""] = linesOf(stack);
  expect(first).toContain("userCode");
  expect(first).toContain("step-stack.test.ts");
};

describe("the stack of an error about a step", () => {
  for (const [name, call] of Object.entries(CALLS)) {
    test(`step.${name}: starts at the line of the user, in the code and in the log`, async () => {
      let caught: unknown;
      const entry = await logOf(
        defineWorkflow({ slug: "flow" }, async (_: unknown, step) => {
          try {
            await call(step);
          } catch (error) {
            caught = error;
            throw error;
          }
        })
      );
      expect(caught).toBeInstanceOf(Error);
      expectUserFirst((caught as Error).stack);
      // Code of the Effect API runs inside Effect, so only a Promise has nothing of the SDK in its stack.
      const { stack } = caught as Error;
      expect(linesOf(stack).filter((line) => INSIDE.test(line))).toEqual([]);
      expectUserFirst(entry?.stack);
    });
  }

  for (const [name, call] of Object.entries(EFFECTS)) {
    test(`step.${name} of the Effect API`, async () => {
      const entry = await logOf(
        defineEffectWorkflow({ slug: "flow" }, (_: unknown, step) =>
          Effect.orDie(call(step))
        )
      );
      expectUserFirst(entry?.stack);
    });
  }

  test("an error the code of a step threw keeps its own stack", async () => {
    const mine = new TypeError("mine");
    const { stack } = mine;
    await logOf(
      defineWorkflow({ slug: "flow" }, (_: unknown, step) =>
        step.all("group", {
          a: () => {
            throw mine;
          },
        })
      )
    );
    expect(mine.stack).toBe(stack as string);
  });
});
