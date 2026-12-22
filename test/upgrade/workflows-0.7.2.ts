/**
 * The workflows of the upgrade fixtures, as a customer of 0.7.2 wrote them. The recorder runs these on the published
 * `@strait/ts@0.7.2`. Do not change a workflow here without recording the fixtures again, and never move this file to
 * a newer API: `workflows.ts` is the same code after the customer upgraded.
 */
import { Schema } from "effect";
import type { StepInfo } from "strait-ts-0.7.2";
import { defineError, defineJob, defineWorkflow } from "strait-ts-0.7.2";
import { z } from "zod";

/** Told of each try of a step function that runs, so a test sees which steps ran again. */
export type OnRan = (name: string, info: StepInfo) => void;

/** The workflows, by the name a scenario gives them. */
export const makeWorkflows = (ran: OnRan) => {
  /** A step function that says it ran and gives this value. */
  const gives =
    <T>(name: string, value: T) =>
    (info: StepInfo): T => {
      ran(name, info);
      return value;
    };
  /** A step function that says it ran and fails. */
  const fails =
    (name: string, error: () => Error) =>
    (info: StepInfo): never => {
      ran(name, info);
      throw error();
    };
  /** What the code of a customer can read of an error it caught, but for the texts the SDK writes itself. */
  const seen = (error: unknown) => {
    const { name, message, type, data, retry, step, childRunId } =
      error as Record<string, unknown>;
    return {
      name,
      message: type === "strait.invalid_result" ? "" : message,
      type,
      data,
      retry,
      step,
      childRunId,
    };
  };

  const Declined = defineError("card_declined", {
    data: Schema.Struct({ code: Schema.String }),
    retry: false,
  });
  const Busy = defineError("bank_busy");

  const sendEmail = defineJob(
    {
      slug: "send-email",
      input: Schema.Struct({ to: Schema.String }),
      output: Schema.Struct({ id: Schema.String }),
    },
    async () => ({ id: "unused" })
  );
  const charge = defineWorkflow(
    {
      name: "charge",
      input: Schema.Struct({ cents: Schema.NumberFromString }),
      output: Schema.Struct({ paid: Schema.NumberFromString }),
      errors: [Declined],
    },
    async (input) => ({ paid: input.cents })
  );
  const audit = defineWorkflow(
    { name: "audit" },
    async (input: { readonly at: Date; readonly note?: string }) => input
  );

  return {
    sleep: defineWorkflow({ name: "flow" }, async (_input, step) => {
      const first = await step.run("first", gives("first", { n: 1 }));
      await step.sleep("short", 1500);
      await step.sleep("long", "2d");
      const last = await step.run("last", gives("last", first.n + 1));
      return { last };
    }),

    "sleep-until": defineWorkflow({ name: "flow" }, async (_input, step) => {
      await step.sleepUntil("date", new Date("2030-01-02T03:04:05.678Z"));
      await step.sleepUntil("text", "2030-02-03T04:05:06+02:00");
      return step.run("after", gives("after", "done"));
    }),

    event: defineWorkflow(
      { name: "flow" },
      async (input: { readonly order: string }, step) => {
        const paid = await step.waitForEvent("paid", {
          event: `order.paid:${input.order}`,
          filter: { eq: [["currency", "EUR"]], has: ["amount"] },
          schema: Schema.Struct({ amount: Schema.NumberFromString }),
          timeout: "3d",
        });
        const raw = await step.waitForEvent("raw", { event: "raw" });
        const never = await step.waitForEvent("never", {
          event: "never",
          timeout: "5m",
        });
        const refused = await step
          .waitForEvent("refused", {
            event: "refused",
            schema: z.object({ amount: z.number() }),
          })
          .catch(seen);
        return { double: (paid?.amount ?? 0) * 2, raw, never, refused };
      }
    ),

    invoke: defineWorkflow({ name: "flow" }, async (_input, step) => {
      const email = await step.invoke("email", sendEmail, { to: "a@b.co" });
      const paid = await step.invoke(
        "charge",
        charge,
        { cents: "1250" },
        { timeout: "1h", version: "v7" }
      );
      const declined = await step
        .invoke("declined", charge, { cents: "9" })
        .catch((error: unknown) => ({
          typed: error instanceof Declined,
          ...seen(error),
        }));
      const broken = await step
        .invoke("broken", sendEmail, { to: "c@d.co" })
        .catch(seen);
      const echo = await step.invoke("echo", audit, {
        at: new Date("2026-12-22T00:00:00.000Z"),
      });
      return { email, paid, declined, broken, echo };
    }),

    select: defineWorkflow({ name: "flow" }, async (_input, step) => {
      const first = await step.select("first", {
        reply: { event: "reply", timeout: "1h" },
        nap: { sleep: "2h" },
        day: { until: "2030-01-01T00:00:00.000Z" },
        child: { invoke: sendEmail, input: { to: "a@b.co" }, timeout: "3h" },
      });
      const second = await step.select("second", {
        reply: { event: "reply" },
        nap: { sleep: 1000 },
      });
      const third = await step.select("third", {
        reply: { event: "reply", timeout: 5000 },
        nap: { sleep: "1d" },
      });
      const fourth = await step.select("fourth", {
        child: { invoke: sendEmail, input: { to: "a@b.co" } },
        nap: { sleep: "1d" },
      });
      return { first, second, third, fourth };
    }),

    race: defineWorkflow({ name: "flow" }, async (_input, step) => {
      const waits = await step.race("waits", {
        event: async (branch) => {
          const got = await branch.waitForEvent("reply", { event: "reply" });
          return branch.run("read", gives("read", { got }));
        },
        nap: async (branch) => {
          await branch.sleep("nap", "1h");
          return branch.run("late", gives("late", "late"));
        },
      });
      const quick = await step.race("quick", [
        (branch) => branch.run("work", gives("work", 7)),
        (branch) => branch.sleep("slow", "1d"),
      ]);
      const lost = await step
        .race("lost", {
          fails: async (branch) => {
            await branch.sleep("before", 10);
            throw new Declined({ code: "blocked" });
          },
          nap: (branch) => branch.sleep("nap", "1d"),
        })
        .catch(seen);
      await step.sleep("end", 1000);
      return { waits, quick, lost };
    }),

    all: defineWorkflow({ name: "flow" }, async (_input, step) => {
      const list = await step.all("list", [
        async (branch) => {
          await branch.sleep("nap", "1h");
          return branch.run("after", gives("after", 1));
        },
        (branch) => branch.waitForEvent("reply", { event: "reply" }),
        () => undefined,
      ]);
      const named = await step.all(
        "named",
        {
          a: (branch) => branch.sleep("nap", 10),
          b: (branch) => branch.sleep("nap", 20),
          c: (branch) => branch.run("work", gives("work", "c")),
        },
        { concurrency: 2 }
      );
      const failFast = await step
        .all(
          "fast",
          {
            bad: async (branch) => {
              await branch.sleep("nap", 10);
              throw new Declined({ code: "fast" });
            },
            slow: (branch) => branch.sleep("nap", "1d"),
          },
          { failFast: true }
        )
        .catch(seen);
      await step.sleep("end", 1000);
      return { list, named, failFast };
    }),

    defer: defineWorkflow({ name: "flow" }, async (_input, step) => {
      const seat = await step.run("reserve", gives("reserve", "4A"));
      await step.defer("release", gives("release", { seat }));
      await step.sleep("nap", "1h");
      await step.defer("notify", (info) => {
        ran("notify", info);
        if (info.attempt === 1) {
          throw new Error("mail is down");
        }
      });
      await step.defer(
        "never-works",
        fails("never-works", () => new Busy())
      );
      await step.sleep("nap", "1h");
      throw new Declined({ code: seat });
    }),

    retry: defineWorkflow({ name: "flow" }, async (_input, step) => {
      const value = await step.run(
        "flaky",
        (info) => {
          ran("flaky", info);
          if (info.attempt < 3) {
            throw new Error(`try ${info.attempt}`);
          }
          return { attempt: info.attempt, key: info.idempotencyKey };
        },
        { retry: { max_attempts: 5, initial_delay_secs: 60 } }
      );
      const both = await step.all("both", {
        flaky: (branch) =>
          branch.run("flaky", (info) => {
            ran("flaky", info);
            if (info.attempt === 1) {
              throw new Busy();
            }
            return info.attempt;
          }),
        nap: async (branch) => {
          await branch.sleep("nap", 1000);
          return branch.run("beside", gives("beside", "ran"));
        },
      });
      return { value, both };
    }),

    caught: defineWorkflow({ name: "flow" }, async (_input, step) => {
      const plain = await step
        .run(
          "plain",
          fails("plain", () => new TypeError("no card"))
        )
        .catch(seen);
      await step.sleep("nap", "1h");
      const typed = await step
        .run(
          "typed",
          fails("typed", () => new Declined({ code: "stolen" }))
        )
        .catch((error: unknown) => ({
          typed: error instanceof Declined,
          ...seen(error),
        }));
      await step.sleep("nap", "1h");
      return { plain, typed };
    }),

    fails: defineWorkflow({ name: "flow" }, async (_input, step) => {
      await step.sleep("nap", "1h");
      await step.run(
        "charge",
        fails("charge", () => new Busy())
      );
    }),

    nested: defineWorkflow({ name: "flow" }, async (_input, step) => {
      const tree = await step.all("a/b:c%", {
        "left/1": (left) =>
          left.race("inner", {
            deep: (deep) =>
              deep.all("inner", [
                async (leaf) => {
                  await leaf.sleep("nap", 10);
                  return leaf.run("work", gives("work", "deep 0"));
                },
                async (leaf) => {
                  await leaf.waitForEvent("reply", { event: "deep" });
                  return leaf.run("work", gives("work", "deep 1"));
                },
              ]),
            nap: (nap) => nap.sleep("nap", "1d"),
          }),
        righté: async (right) => {
          const first = await right.run("work", gives("work", "right 0"));
          await right.sleep("nap", "1h");
          const second = await right.run("work", gives("work", "right 1"));
          return [first, second];
        },
      });
      return { tree };
    }),

    repeated: defineWorkflow({ name: "flow" }, async (_input, step) => {
      const pages: number[] = [];
      for (const page of [1, 2, 3]) {
        // biome-ignore lint/performance/noAwaitInLoops: a workflow that reads pages one after another
        pages.push(await step.run("page", gives("page", page * 10)));
        await step.sleep("pause", "10m");
      }
      for (const branch of [1, 2]) {
        // biome-ignore lint/performance/noAwaitInLoops: the same group twice, one after another
        await step.all("group", [
          (each) => each.run("page", gives("page", branch)),
          (each) => each.sleep("pause", 10),
        ]);
      }
      return { pages };
    }),

    large: defineWorkflow(
      { name: "flow" },
      async (input: { readonly text: string }, step) => {
        const made = await step.run(
          "made",
          gives("made", { text: `made ${input.text}`, at: null })
        );
        await step.sleep("nap", "1h");
        const event = await step.waitForEvent("event", { event: "large" });
        const child = await step.invoke("child", audit, {
          at: new Date("2026-12-22T00:00:00.000Z"),
          note: made.text,
        });
        const chosen = await step.select("chosen", {
          child: { invoke: audit, input: { note: made.text } },
        });
        return { made, event, child, chosen };
      }
    ),

    values: defineWorkflow({ name: "flow" }, async (_input, step) => {
      const at = new Date("2026-12-22T10:20:30.456Z");
      const nothing = await step.run(
        "undefined",
        gives("undefined", undefined)
      );
      const empty = await step.run("null", gives("null", null));
      const date = await step.run("date", gives("date", at));
      const mixed = await step.run(
        "mixed",
        gives("mixed", {
          at,
          gone: undefined,
          kept: null,
          list: [undefined, null, at],
          zero: -0,
          url: new URL("https://example.com/a?b=c"),
          deep: { at, gone: undefined },
          text: "é \u2028 \ud83d\ude80",
        })
      );
      const decoded = await step.run(
        "decoded",
        gives("decoded", { cents: 12, at }),
        {
          schema: Schema.Struct({
            cents: Schema.NumberFromString,
            at: Schema.DateFromString,
          }),
        }
      );
      const stripped = await step.run(
        "stripped",
        gives("stripped", { kept: 1, extra: 2 }),
        { schema: z.object({ kept: z.number() }) }
      );
      const branches = await step.all("branches", [
        () => undefined,
        () => null,
        () => at,
      ]);
      await step.sleep("nap", "1h");
      return {
        types: [nothing, empty, date, mixed.at, decoded.cents, decoded.at].map(
          (value) => (value instanceof Date ? "Date" : typeof value)
        ),
        nothing,
        empty,
        date,
        mixed,
        decoded,
        stripped,
        branches,
        at,
      };
    }),

    "no-output": defineWorkflow({ name: "flow" }, async (_input, step) => {
      await step.sleep("nap", "1h");
    }),

    "date-output": defineWorkflow({ name: "flow" }, async (_input, step) => {
      await step.sleep("nap", "1h");
      return new Date("2026-12-22T10:20:30.456Z");
    }),

    schemas: defineWorkflow(
      {
        name: "flow",
        input: Schema.Struct({
          cents: Schema.NumberFromString,
          due: Schema.DateFromString,
        }),
        output: Schema.Struct({
          cents: Schema.NumberFromString,
          due: Schema.DateFromString,
        }),
      },
      async (input, step) => {
        const added = await step.run("add", gives("add", input.cents + 1));
        await step.sleep("nap", "1h");
        return { cents: added, due: input.due };
      }
    ),

    "bad-output": defineWorkflow(
      { name: "flow", output: z.object({ cents: z.number() }) },
      async (_input, step) => {
        await step.sleep("nap", "1h");
        return { cents: "12" } as unknown as { cents: number };
      }
    ),

    patched: defineWorkflow({ name: "flow" }, async (_input, step) => {
      const fresh = await step.patched("new-way");
      const first = await step.run("first", gives("first", 1));
      await step.sleep("nap", "1h");
      const again = await step.patched("new-way");
      const later = await step.patched("later");
      return { fresh, again, later, first };
    }),

    "before-patch": defineWorkflow({ name: "flow" }, async (_input, step) => {
      const first = await step.run("first", gives("first", 1));
      await step.sleep("nap", "1h");
      return { first };
    }),

    "late-await": defineWorkflow({ name: "flow" }, async (_input, step) => {
      const started = step.run("started", gives("started", 1));
      const other = await Promise.resolve(2);
      const first = await started;
      const nap = step.sleep("nap", "1h");
      await Promise.resolve();
      await nap;
      const last = step.run("last", gives("last", first + other));
      return last;
    }),

    "not-awaited": defineWorkflow({ name: "flow" }, async (_input, step) => {
      await step.sleep("nap", "1h");
      step.run("audit", gives("audit", "written"));
      return { ok: true };
    }),

    steps: defineWorkflow({ name: "flow" }, async (_input, step) => {
      const a = await step.run("a", gives("a", 1));
      const b = await step.run("b", gives("b", a + 1));
      const c = await step.run("c", gives("c", b + 1));
      return { c };
    }),
  };
};
