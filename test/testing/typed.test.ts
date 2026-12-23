/**
 * What the test engine knows of the definitions it runs: the declared errors of a job and of a workflow, the output and
 * the errors of a child, and the payload of an event. The types are checked in `type-tests`; these tests give the same
 * mistakes without types.
 */
import { describe, expect, test } from "bun:test";
import { Schema } from "effect";
import { z } from "zod";
import { defineEvent } from "../../src/definition/event";
import { defineJob } from "../../src/job/define";
import { testJob, testWorkflow } from "../../src/testing/index";
import { defineError, defineWorkflow } from "../../src/workflow/index";
import { rejection } from "../client/flavors";

const AT = "2026-01-02T03:04:05.000Z";
const Late = defineError("late", {
  data: Schema.Struct({ since: Schema.DateFromString }),
  retry: false,
});
const Gone = defineError("gone");
const Unlisted = defineError("unlisted", { data: z.object({ n: z.number() }) });

const child = defineJob(
  {
    slug: "child",
    input: z.object({}),
    output: z.object({ id: z.string() }),
    errors: [Late, Gone],
  },
  async () => ({ id: "1" })
);
const paid = defineEvent(
  "order.{orderId}.paid",
  z.object({ amount: z.number() })
);

const parent = defineWorkflow(
  { slug: "parent", errors: [Late] },
  async (_: null, step) => {
    const seen = await step.invoke("child", child, {});
    const payment = await step.waitForEvent("paid", paid({ orderId: "1" }));
    return { id: seen.id, amount: payment?.amount ?? 0 };
  }
);

const start = async () => {
  const run = testWorkflow(parent, { input: null });
  await run.drive();
  return run;
};

/** The code and the message of what a call without types rejects with. */
const refusal = async (call: Promise<unknown>) => {
  const error = (await rejection(call)) as unknown as {
    readonly code: string;
    readonly message: string;
  };
  return { code: error.code, message: error.message };
};

describe("the error of a run", () => {
  test("a declared error of a workflow has the data its schema gives", async () => {
    const flow = defineWorkflow(
      { slug: "flow", errors: [Late] },
      async (_: null, step) => {
        await step.run("check", () => {
          throw new Late({ since: new Date(AT) }, "too late");
        });
      }
    );
    const { error, status } = await testWorkflow(flow, { input: null }).drive();
    expect(status).toBe("failed");
    expect(error).toEqual({
      type: "late",
      message: "too late",
      retry: false,
      step: "check",
      data: { since: new Date(AT) },
    });
  });

  test("the data of an error nobody declared is undeclaredData, in a workflow and in a job", async () => {
    const thrown = () => {
      throw new Unlisted({ n: 1 });
    };
    const flow = defineWorkflow({ slug: "flow" }, async (_: null, step) =>
      step.run("check", thrown)
    );
    const outcome = await testWorkflow(flow, {
      input: null,
      retry: { maxAttempts: 1 },
    }).drive();
    expect(outcome.error).toEqual({
      type: "unlisted",
      message: "unlisted",
      step: "check",
      undeclaredData: { n: 1 },
    });

    const job = defineJob({ slug: "job", input: z.object({}) }, async () =>
      thrown()
    );
    expect(await testJob(job, {})).toMatchObject({
      status: "failed",
      error: { type: "unlisted", undeclaredData: { n: 1 }, retryable: true },
    });
  });

  test("a declared error of a job goes through JSON and its schema, as a reader gets it", async () => {
    const job = defineJob(
      { slug: "job", input: z.object({}), errors: [Late, Gone] },
      (): Promise<null> => Promise.reject(new Late({ since: new Date(AT) }))
    );
    const result = await testJob(job, {});
    expect(result).toMatchObject({
      status: "failed",
      error: { type: "late", retry: false, retryable: false },
    });
    expect(result.status === "failed" && result.error.data).toEqual({
      since: new Date(AT),
    });

    const wrong = defineJob(
      { slug: "job", input: z.object({}), errors: [Late] },
      (): Promise<null> =>
        Promise.reject(new Late({ since: "yesterday" as never }))
    );
    expect(await testJob(wrong, {})).toMatchObject({
      status: "failed",
      error: { type: "late", undeclaredData: { since: "yesterday" } },
    });
  });

  test("new code brings its own errors", async () => {
    const flow = (errors: readonly (typeof Late)[]) =>
      defineWorkflow({ slug: "flow", errors }, async (_: null, step) => {
        await step.sleep("nap", "1h");
        throw new Late({ since: new Date(AT) });
      });
    const run = testWorkflow(flow([]), { input: null });
    await run.drive();
    run.replaceCode(flow([Late]));
    expect((await run.advance("1h")).error?.data).toEqual({
      since: new Date(AT),
    });
  });
});

describe("resolveInvoke", () => {
  test("a declared error arrives as its class, from an instance and from the error of a run of the child", async () => {
    const catching = defineWorkflow(
      { slug: "parent" },
      async (_: null, step) => {
        try {
          await step.invoke("child", child, {});
        } catch (error) {
          if (error instanceof Late) {
            return error.data.since.getTime();
          }
          return error instanceof Gone ? error.message : "other";
        }
      }
    );
    const ends = [
      new Late({ since: new Date(AT) }),
      { type: "late", message: "m", data: { since: new Date(AT) } } as const,
    ];
    const outputs = await Promise.all(
      ends.map(async (error) => {
        const run = testWorkflow(catching, { input: null });
        await run.drive();
        return (await run.resolveInvoke("child", child, { error })).output;
      })
    );
    expect(outputs).toEqual([Date.parse(AT), Date.parse(AT)]);

    const gone = testWorkflow(catching, { input: null });
    await gone.drive();
    const outcome = await gone.resolveInvoke("child", child, {
      error: new Gone("it left"),
    });
    expect(outcome.output).toBe("it left");
  });

  test("an error of Strait keeps its type, and one with only a message is child_failed", async () => {
    const failed = await (await start()).resolveInvoke("child", child, {
      error: { message: "no" },
    });
    expect(failed.error?.type).toBe("strait.child_failed");
    const missing = await (await start()).resolveInvoke("child", child, {
      error: { message: "no", type: "strait.target_not_found", retry: false },
    });
    expect(missing.error).toMatchObject({
      type: "strait.target_not_found",
      retry: false,
    });
  });

  test("a mistake is refused, and the wait stays open", async () => {
    const run = await start();
    const resolve = run.resolveInvoke as (
      ...args: readonly unknown[]
    ) => Promise<unknown>;
    const other = defineJob(
      { slug: "other", input: z.object({}) },
      async () => null
    );
    const cases = [
      [["child", { output: { id: "1" } }], "strait.test_invalid_option"],
      [["child", child], "strait.test_invalid_option"],
      [["child", other, { output: null }], "strait.test_no_wait"],
      [["child", child, { output: { id: 1 } }], "strait.test_invalid_output"],
      [
        ["child", child, { error: new Unlisted({ n: 1 }) }],
        "strait.test_invalid_error",
      ],
      [
        [
          "child",
          child,
          { error: { type: "late", message: "m", data: { since: 1 } } },
        ],
        "strait.test_invalid_error",
      ],
      [["child", other, { error: { message: "m" } }], "strait.test_no_wait"],
    ] as const;
    for (const [args, code] of cases) {
      // biome-ignore lint/performance/noAwaitInLoops: one refusal after the other
      expect((await refusal(resolve(...args))).code).toBe(code);
    }
    expect(
      (
        await refusal(
          resolve("child", child, { error: new Unlisted({ n: 1 }) })
        )
      ).message
    ).toContain("it declares late, gone");
    expect(
      (await refusal(resolve("child", other, { output: null }))).message
    ).toContain('invokes the job "child", not the job "other"');
    const done = await run.resolveInvoke("child", child, {
      output: { id: "1" },
    });
    expect(done.waits).toMatchObject([{ kind: "event" }]);
  });

  test("data of an error that JSON cannot carry is refused", async () => {
    const Big = defineError("big", { data: z.object({ n: z.bigint() }) });
    const job = defineJob(
      { slug: "big", input: z.object({}), errors: [Big] },
      async () => null
    );
    const flow = defineWorkflow({ slug: "flow" }, async (_: null, step) =>
      step.invoke("big", job, {})
    );
    const run = testWorkflow(flow, { input: null });
    await run.drive();
    expect(
      (
        await refusal(
          run.resolveInvoke("big", job, { error: new Big({ n: 1n }) })
        )
      ).code
    ).toBe("strait.test_not_json");
  });
});

describe("sendEvent", () => {
  const waiting = async () => {
    const run = await start();
    await run.resolveInvoke("child", child, { output: { id: "1" } });
    return run;
  };

  test("takes an event of defineEvent, and a key with the schema of the wait", async () => {
    const event = paid({ orderId: "1" });
    expect(
      (await (await waiting()).sendEvent(event, { amount: 5 })).output
    ).toEqual({ id: "1", amount: 5 });
    const plain = {
      event: "order.1.paid",
      schema: z.object({ amount: z.number() }),
    };
    expect(
      (await (await waiting()).sendEvent(plain, { amount: 5 })).status
    ).toBe("completed");
  });

  test("refuses a payload the schema refuses, and what is no event, and the wait stays open", async () => {
    const run = await waiting();
    const send = run.sendEvent as (
      ...args: readonly unknown[]
    ) => Promise<unknown>;
    const wrong = await refusal(send(paid({ orderId: "1" }), { amount: "5" }));
    expect(wrong.code).toBe("strait.test_invalid_payload");
    expect(wrong.message).toContain("amount");
    for (const event of [
      "order.1.paid",
      paid,
      undefined,
      { event: "order.1.paid", schema: "none" },
    ]) {
      // biome-ignore lint/performance/noAwaitInLoops: one refusal after the other
      expect((await refusal(send(event, { amount: 5 }))).code).toBe(
        "strait.test_invalid_option"
      );
    }
    expect(run.outcome().status).toBe("waiting");
  });
});
