import { describe, expect, test } from "bun:test";
import { Schema } from "effect";
import { z } from "zod";
import { defineJob } from "../../src/job/define";
import { declaredErrorOf } from "../../src/serve/protocol";
import type { StandardSchema } from "../../src/workflow/index";
import {
  defineError,
  defineWorkflow,
  WorkflowError,
} from "../../src/workflow/index";
import { Counter } from "./counter";
import { Drive } from "./drive";
import { keyOfRef } from "./interpret";

/** The data of a declined card: a code that is a string. */
const declineData: StandardSchema<unknown, { code: string }> = {
  "~standard": {
    version: 1,
    vendor: "test",
    validate: (value) =>
      typeof value === "object" &&
      value !== null &&
      typeof (value as { code?: unknown }).code === "string"
        ? { value: value as { code: string } }
        : { issues: [{ message: "a code that is a string" }] },
  },
};

const CardDeclined = defineError("card_declined", {
  data: declineData,
  retry: false,
});
const Timeout = defineError("timeout");

const childRun = "run_01h455vb4pex5vsknk084sn05a";

describe("declared errors", () => {
  test("SDK-106: a declared error with retry false runs once, is saved with its type, data and retry, and the code catches it as its class", async () => {
    const drive = new Drive({ script: { tries: { charge: 3 } } });
    const ran = new Counter();
    let caught: unknown;
    const flow = defineWorkflow(
      { slug: "flow", errors: [CardDeclined] },
      async (_input: unknown, step) => {
        try {
          await step.run("charge", () => {
            ran.add("charge");
            throw new CardDeclined({ code: "fraud" }, "the card was declined");
          });
        } catch (error) {
          caught = error;
        }
        return "handled";
      }
    );
    const outcome = await drive.call(flow);
    expect(outcome).toMatchObject({ outcome: "completed", output: "handled" });
    expect(ran.get("charge")).toBe(1);
    expect(drive.requests()[0]?.steps[0]?.error).toEqual({
      type: "card_declined",
      message: "the card was declined",
      data: { code: "fraud" },
      retry: false,
    });
    expect(caught).toBeInstanceOf(CardDeclined);
    expect(caught).toBeInstanceOf(WorkflowError);
    const declined = caught as InstanceType<typeof CardDeclined>;
    expect(declined._tag).toBe("card_declined");
    expect(declined.data).toEqual({ code: "fraud" });
    expect(declined.step).toBe(await keyOfRef({ name: "charge" }));
  });

  test("SDK-106: a declared error that ends the run gives a failed outcome with its type, data, retry false and the key of its step", async () => {
    const drive = new Drive();
    const flow = defineWorkflow(
      { slug: "flow", errors: [CardDeclined] },
      async (_input: unknown, step) =>
        step.run("charge", () => {
          throw new CardDeclined({ code: "fraud" });
        })
    );
    const outcome = await drive.call(flow);
    expect(outcome).toMatchObject({
      outcome: "failed",
      error: {
        type: "card_declined",
        message: "card_declined",
        data: { code: "fraud" },
        retry: false,
      },
      step: await keyOfRef({ name: "charge" }),
    });
  });

  test("SDK-106: a declared error thrown by the workflow itself fails the run with its type and data", async () => {
    const drive = new Drive();
    const flow = defineWorkflow(
      { slug: "flow", errors: [Timeout] },
      (_input: unknown) => {
        throw new Timeout("too slow");
      }
    );
    const outcome = await drive.call(flow);
    expect(outcome.outcome).toBe("failed");
    expect(outcome.error).toEqual({ type: "timeout", message: "too slow" });
  });

  test("SDK-106: an undeclared error is tried again as the retry policy says, and is saved with no type and no retry", async () => {
    const drive = new Drive({ script: { tries: { charge: 2 } } });
    const ran = new Counter();
    const flow = defineWorkflow(
      { slug: "flow" },
      async (_input: unknown, step) =>
        step.run("charge", () => {
          ran.add("charge");
          throw new Error("the bank is down");
        })
    );
    const outcome = await drive.call(flow);
    expect(outcome.outcome).toBe("failed");
    expect(ran.get("charge")).toBe(2);
    const saved = drive.requests().map((request) => request.steps[0]?.error);
    for (const error of saved) {
      expect(error?.message).toBe("the bank is down");
      expect(error).not.toHaveProperty("type");
      expect(error).not.toHaveProperty("retry");
    }
  });

  test("SDK-106: serve() and the worker read a declared error through its marker", () => {
    expect(
      declaredErrorOf(new CardDeclined({ code: "fraud" }, "declined"))
    ).toEqual({
      type: "card_declined",
      message: "declined",
      retry: false,
      data: { code: "fraud" },
    });
    expect(declaredErrorOf(new Timeout())).toEqual({
      type: "timeout",
      message: "timeout",
      retry: undefined,
      data: undefined,
    });
    expect(declaredErrorOf(new WorkflowError("plain"))).toBeUndefined();
    expect(CardDeclined.type).toBe("card_declined");
    expect(CardDeclined.retry).toBe(false);
  });

  test("SDK-106: defineError refuses a type that is not valid or that belongs to Strait", () => {
    for (const type of [
      "",
      "1abc",
      "has space",
      "strait.mine",
      "a".repeat(129),
    ]) {
      expect(() => defineError(type)).toThrow("is not valid");
    }
    expect(() =>
      defineWorkflow(
        // @ts-expect-error errors are classes of defineError
        { name: "flow", errors: [Error] },
        () => 1
      )
    ).toThrow();
  });
});

describe("data that does not fit its schema", () => {
  test("WFL-167: a declared error thrown from a step with data that does not fit its schema is sent as undeclared, and is tried again", async () => {
    const drive = new Drive({ script: { tries: { charge: 2 } } });
    const ran = new Counter();
    const flow = defineWorkflow(
      { slug: "flow", errors: [CardDeclined] },
      async (_input: unknown, step) =>
        step.run("charge", () => {
          ran.add("charge");
          throw new CardDeclined({ code: 42 } as unknown as { code: string });
        })
    );
    const outcome = await drive.call(flow);
    expect(outcome.outcome).toBe("failed");
    expect(ran.get("charge")).toBe(2);
    const error = drive.requests()[0]?.steps[0]?.error;
    expect(error).not.toHaveProperty("type");
    expect(error).not.toHaveProperty("data");
    expect(error).not.toHaveProperty("retry");
    expect(error?.message).toContain("does not fit its schema");
  });

  test("WFL-167: a declared error thrown by the workflow with data that does not fit its schema fails the run as undeclared", async () => {
    const drive = new Drive();
    const flow = defineWorkflow(
      { slug: "flow", errors: [CardDeclined] },
      (_input: unknown) => {
        throw new CardDeclined({ code: 42 } as unknown as { code: string });
      }
    );
    const outcome = await drive.call(flow);
    expect(outcome.outcome).toBe("failed");
    expect(outcome.error).not.toHaveProperty("type");
    expect(outcome.error).not.toHaveProperty("data");
    expect(outcome.error?.message).toContain("does not fit its schema");
  });

  test("WFL-167: a saved error whose data does not fit the schema of its class reaches the code as a plain WorkflowError", async () => {
    const drive = new Drive();
    const charge = defineWorkflow(
      { slug: "charge", errors: [CardDeclined] },
      () => 1
    );
    let caught: unknown;
    const flow = defineWorkflow(
      { slug: "flow", errors: [CardDeclined] },
      async (_input: unknown, step) => {
        try {
          await step.invoke("charge", charge, {});
        } catch (error) {
          caught = error;
        }
        return 1;
      }
    );
    expect((await drive.call(flow)).outcome).toBe("waiting");
    drive.strait.resolveWait("charge", {
      state: "failed",
      error: { type: "card_declined", message: "declined", data: { code: 42 } },
      child: { run_id: childRun, state: "failed" },
    });
    expect((await drive.call(flow)).outcome).toBe("completed");
    expect(caught).toBeInstanceOf(WorkflowError);
    expect(caught).not.toBeInstanceOf(CardDeclined);
    expect((caught as WorkflowError).type).toBe("card_declined");
    expect((caught as WorkflowError).data).toEqual({ code: 42 });
  });
});

describe("data with an Effect Schema", () => {
  const Declined = defineError("card_declined", {
    data: Schema.Struct({ code: Schema.String, at: Schema.NumberFromString }),
    retry: false,
  });

  test("SDK-106: defineError takes an Effect Schema as it is: data that fits is sent declared, and a step gives it back decoded as the class", async () => {
    const drive = new Drive({
      journal: [
        {
          name: "charge",
          type: "run",
          state: "failed",
          error: {
            type: "card_declined",
            message: "declined",
            data: { code: "fraud", at: "12" },
            retry: false,
          },
        },
      ],
    });
    let caught: unknown;
    await drive.call(
      defineWorkflow(
        { slug: "flow", errors: [Declined] },
        async (_input: unknown, step) => {
          try {
            await step.run("charge", () => null);
          } catch (error) {
            caught = error;
          }
          return null;
        }
      )
    );
    expect(caught).toBeInstanceOf(Declined);
    expect((caught as InstanceType<typeof Declined>).data).toEqual({
      code: "fraud",
      at: 12,
    });
    const thrown = new Drive();
    const outcome = await thrown.call(
      defineWorkflow({ slug: "flow", errors: [Declined] }, () => {
        throw new Declined({ code: "fraud", at: 12 });
      })
    );
    expect(outcome.error).toMatchObject({
      type: "card_declined",
      retry: false,
    });
  });

  test("WFL-167: data that does not fit the Effect Schema of its class makes the error undeclared", async () => {
    const drive = new Drive();
    const outcome = await drive.call(
      defineWorkflow({ slug: "flow", errors: [Declined] }, () => {
        throw new Declined({ code: 42 } as unknown as {
          code: string;
          at: number;
        });
      })
    );
    expect(outcome.outcome).toBe("failed");
    expect(outcome.error).not.toHaveProperty("type");
    expect(outcome.error?.message).toContain("does not fit its schema");
  });

  test("SDK-106: defineError refuses data that is not a schema, with strait.invalid_step", () => {
    let thrown: unknown;
    try {
      defineError("card_declined", { data: { code: "string" } as never });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(WorkflowError);
    expect((thrown as WorkflowError).type).toBe("strait.invalid_step");
  });
});

describe("errors of child runs", () => {
  test("WFL-168: a parent catches the declared error of a child it invoked as its class, with its data, the key of the invoke and the child run", async () => {
    const drive = new Drive();
    const charge = defineWorkflow(
      { slug: "charge", errors: [CardDeclined] },
      (_input: { amount: number }) => {
        throw new CardDeclined({ code: "fraud" });
      }
    );
    let caught: unknown;
    const flow = defineWorkflow(
      { slug: "flow" },
      async (_input: unknown, step) => {
        try {
          await step.invoke("charge", charge, { amount: 10 });
          return "charged";
        } catch (error) {
          caught = error;
          if (error instanceof CardDeclined) {
            return error.data.code;
          }
          throw error;
        }
      }
    );
    expect((await drive.call(flow)).outcome).toBe("waiting");
    drive.strait.resolveWait("charge", {
      state: "failed",
      error: {
        type: "card_declined",
        message: "card_declined",
        data: { code: "fraud" },
        retry: false,
      },
      child: { run_id: childRun, state: "failed" },
    });
    const outcome = await drive.call(flow);
    expect(outcome).toMatchObject({ outcome: "completed", output: "fraud" });
    const declined = caught as InstanceType<typeof CardDeclined>;
    expect(declined).toBeInstanceOf(CardDeclined);
    expect(declined._tag).toBe("card_declined");
    expect(declined.childRunId).toBe(childRun);
    expect(declined.step).toBe(await keyOfRef({ name: "charge" }));
  });

  test("WFL-168: the error of a child that is not declared reaches the parent as a WorkflowError with the child run", async () => {
    const drive = new Drive();
    const job = defineJob({ slug: "send-email", input: z.unknown() }, () => 1);
    let caught: unknown;
    const flow = defineWorkflow(
      { slug: "flow" },
      async (_input: unknown, step) => {
        try {
          await step.invoke("email", job, {});
        } catch (error) {
          caught = error;
        }
        return 1;
      }
    );
    await drive.call(flow);
    drive.strait.resolveWait("email", {
      state: "failed",
      error: { message: "the mail server is down" },
      child: { run_id: childRun, state: "failed" },
    });
    expect((await drive.call(flow)).outcome).toBe("completed");
    expect(caught).toBeInstanceOf(WorkflowError);
    expect((caught as WorkflowError).message).toBe("the mail server is down");
    expect((caught as WorkflowError).childRunId).toBe(childRun);
    expect((caught as WorkflowError).type).toBeUndefined();
  });
});
