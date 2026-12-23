import { defineError, defineEvent, defineJob, defineWorkflow } from "@strait/ts/effect";
import { Effect, Option, Schema } from "effect";

/** The mailbox is full. */
export const MailboxFull = defineError("mailbox_full", { data: Schema.Struct({ quotaMb: Schema.Finite }) });

/** A reader opened the link of an email. */
export const clicked = defineEvent("newsletter.{messageId}.clicked", Schema.Struct({ link: Schema.String }));

/** Sends an email, written with Effect. */
export const sendMail = defineJob(
  {
    slug: "send-mail",
    input: Schema.Struct({ to: Schema.String }),
    output: Schema.Struct({ messageId: Schema.String }),
    errors: [MailboxFull],
  },
  (input, ctx) =>
    Effect.gen(function* () {
      //=> [effect.job.input] input: { readonly to: string }
      yield* ctx.progress(50, "sending");
      if (input.to.startsWith("full")) {
        return yield* Effect.fail(new MailboxFull({ quotaMb: 100 }));
      }
      return { messageId: `msg_${input.to}` };
    })
);

/** Counts the opened emails, with all those of a minute in one run. */
export const countOpened = defineJob(
  {
    slug: "count-opened",
    input: Schema.Struct({ messageId: Schema.String }),
    batch: { window: "1m" },
  },
  (inputs) => {
    //=> [effect.job.batch.input] inputs: readonly { readonly messageId: string }[]
    const opened = inputs.length;
    return Effect.succeed({ opened });
  }
);

/** Picks the text of a newsletter for one reader. */
export const pickText = defineWorkflow(
  {
    slug: "pick-text",
    input: Schema.Struct({ reader: Schema.String }),
    output: Schema.Struct({ text: Schema.String }),
    errors: [MailboxFull],
  },
  (input, step) => step.run("pick", Effect.succeed({ text: `hello ${input.reader}` }))
);

/** Sends a newsletter to one reader and waits for the click. */
export const newsletter = defineWorkflow(
  { slug: "newsletter", input: Schema.Struct({ reader: Schema.String }), errors: [MailboxFull] },
  (input, step) =>
    Effect.gen(function* () {
      const picking = step.invoke("pick", pickText, { reader: input.reader });
      //=> [effect.invoke.workflow.errors] type Extract<Effect.Error<typeof picking>, { readonly _tag: "mailbox_full" }>["data"] is { readonly quotaMb: number }
      const text = yield* picking.pipe(
        Effect.catchTag("mailbox_full", (error) => Effect.succeed({ text: `${error.data.quotaMb}` }))
      );
      //=> [effect.step.invoke.workflow] type Effect.Success<typeof picking> is { readonly text: string }
      const sending = step.invoke("send", sendMail, { to: input.reader });
      //=> [effect.invoke.job.errors] type Extract<Effect.Error<typeof sending>, { readonly _tag: "mailbox_full" }>["data"] is { readonly quotaMb: number }
      const sent = yield* sending;
      //=> [effect.step.invoke.job] sent: { readonly messageId: string }
      const saved = yield* step.run("save", Effect.succeed({ at: new Date(), id: sent.messageId }));
      //=> [effect.step.run] saved: { at: string; id: string }
      const click = yield* step.waitForEvent("click", clicked({ messageId: sent.messageId }), { timeout: "7d" });
      //=> [effect.step.wait-for-event] click: Option.Option<{ readonly link: string }>
      const both = yield* step.all("both", {
        count: (branch) => branch.run("count", Effect.succeed(1)),
        name: (branch) => branch.run("name", Effect.succeed("n")),
      });
      //=> [effect.step.all] both: { count: number; name: string }
      const first = yield* step.race("first", {
        fast: (branch) => branch.run("ask", Effect.succeed(1)),
        slow: (branch) => branch.run("ask", Effect.succeed("late")),
      });
      //=> [effect.step.race] first: { readonly label: "fast"; readonly value: number } | { readonly label: "slow"; readonly value: string }
      const next = yield* step.select("next", {
        again: clicked({ messageId: "again" }),
        resend: { invoke: sendMail, input: { to: input.reader } },
      });
      if (next.label === "resend") {
        const resent = next.value;
        //=> [effect.step.select.invoke] resent: { readonly messageId: string }
        return { id: resent.messageId, count: both.count };
      }
      const again = next.value;
      //=> [effect.step.select.event] again: { readonly link: string } | null
      return {
        id: `${saved.id} ${text.text} ${first.label} ${again?.link ?? ""}`,
        count: Option.isSome(click) ? 1 : 0,
      };
    })
);
