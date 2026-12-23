/** T2 for the Effect API: wrong code that must not compile, each with a correct twin. See `type-tests/README.md`. */
import { effect as shop, orderApproved } from "@shop/jobs";
import { checkDeploy, type Client, defineApp, defineError, defineJob, defineWorkflow, makeClient, register, type RunContext, type Step } from "@strait/ts/effect";
import { Effect, Schema } from "effect";

declare const step: Step;
declare const ctx: RunContext;
declare const client: Client;

const Order = Schema.Struct({ orderId: Schema.String });
const Receipt = Schema.Struct({ receiptId: Schema.String });
const Late = defineError("late");
/** A job whose caller sends text and whose code gets a number. */
export const remind = defineJob({ slug: "remind", input: Schema.Struct({ minutes: Schema.NumberFromString }) }, (input) =>
  Effect.succeed(input.minutes)
);

export const cases = Effect.gen(function* () {
  //! [effect.job.wrong-output] TS2375
  defineJob({ slug: "a", input: Order, output: Receipt }, () => /*!*/Effect.succeed({ receiptId: 1 }));
  //= twin
  defineJob({ slug: "a", input: Order, output: Receipt }, () => Effect.succeed({ receiptId: "1" }));

  //! [effect.workflow.wrong-output] TS2375
  defineWorkflow({ slug: "a", input: Order, output: Receipt }, () => /*!*/Effect.succeed({ receiptId: 1 }));
  //= twin
  defineWorkflow({ slug: "a", input: Order, output: Receipt }, () => Effect.succeed({ receiptId: "1" }));

  //! [effect.job.missing-output-field] TS2375
  defineJob({ slug: "a", input: Order, output: Receipt }, () => /*!*/Effect.succeed({}));
  //= twin
  defineJob({ slug: "a", input: Order, output: Receipt }, () => Effect.succeed({ receiptId: "1" }));

  //! [effect.workflow.missing-output-field] TS2375
  defineWorkflow({ slug: "a", input: Order, output: Receipt }, () => /*!*/Effect.succeed({}));
  //= twin
  defineWorkflow({ slug: "a", input: Order, output: Receipt }, () => Effect.succeed({ receiptId: "1" }));

  //! [effect.workflow.undeclared-error] TS2375
  defineWorkflow({ slug: "a", input: Order, errors: [] }, () => /*!*/Effect.fail(new Late()));
  //= twin
  defineWorkflow({ slug: "a", input: Order, errors: [Late] }, () => Effect.fail(new Late()));

  //! [effect.job.undeclared-error] TS2375
  defineJob({ slug: "a", input: Order }, () => /*!*/Effect.fail(new Late()));
  //= twin
  defineJob({ slug: "a", input: Order, errors: [Late] }, () => Effect.fail(new Late()));

  //! [effect.job.text-as-error] TS2375
  defineJob({ slug: "a", input: Order }, () => /*!*/Effect.fail("late"));
  //= twin
  defineJob({ slug: "a", input: Order }, () => Effect.die("late"));

  //! [effect.step.invoke.job.wrong-input] TS2322
  yield* step.invoke("a", shop.sendMail, { /*!*/to: 1 });
  //= twin
  yield* step.invoke("a", shop.sendMail, { to: "a@example.com" });

  //! [effect.step.invoke.job.decoded-input] TS2322
  yield* step.invoke("a", remind, { /*!*/minutes: 5 });
  //= twin
  yield* step.invoke("a", remind, { minutes: "5" });

  //! [effect.step.invoke.workflow.wrong-input] TS2322
  yield* step.invoke("a", shop.pickText, { /*!*/reader: 1 });
  //= twin
  yield* step.invoke("a", shop.pickText, { reader: "ada" });

  //! [effect.step.invoke.unknown-error-tag] TS2345
  yield* step.invoke("a", shop.pickText, { reader: "ada" }).pipe(Effect.catchTag(/*!*/"mailbox_ful", () => Effect.succeed({ text: "" })));
  //= twin
  yield* step.invoke("a", shop.pickText, { reader: "ada" }).pipe(Effect.catchTag("mailbox_full", () => Effect.succeed({ text: "" })));

  //! [effect.step.select.invoke.wrong-input] TS2322
  yield* step.select("a", { sent: { invoke: shop.sendMail, input: { /*!*/to: 1 } } });
  //= twin
  yield* step.select("a", { sent: { invoke: shop.sendMail, input: { to: "a@example.com" } } });

  //! [effect.step.wait-for-event.misspelled-event] TS2561
  yield* step.waitForEvent("a", orderApproved({ /*!*/orderID: "o_1" }));
  //= twin
  yield* step.waitForEvent("a", orderApproved({ orderId: "o_1" }));

  //! [effect.ctx.spawn.unknown-slug] TS2345
  yield* ctx.spawn(/*!*/"send-mial", { to: "a@example.com" });
  //= twin
  yield* ctx.spawn(shop.sendMail, { to: "a@example.com" });

  //! [effect.ctx.spawn.wrong-input] TS2322
  yield* ctx.spawn(shop.sendMail, { /*!*/to: 1 });
  //= twin
  yield* ctx.spawn(shop.sendMail, { to: "a@example.com" });

  //! [effect.client.trigger-many.wrong-input] TS2322
  yield* client.triggerMany(shop.sendMail, [{ /*!*/to: 1 }]);
  //= twin
  yield* client.triggerMany(shop.sendMail, [{ to: "a@example.com" }]);

  //! [effect.client.trigger-many.one-key-for-all] TS2322
  yield* client.triggerMany(shop.sendMail, [{ to: "a@example.com" }], { /*!*/idempotencyKey: "1" });
  //= twin
  yield* client.triggerMany(shop.sendMail, [{ to: "a@example.com" }], { idempotencyKeys: ["1"] });

  //! [effect.client.run.replay-keeps-the-types] TS2551
  (yield* (yield* (yield* client.trigger(shop.sendMail, { to: "a@example.com" })).replay).output())./*!*/messageID;
  //= twin
  (yield* (yield* (yield* client.trigger(shop.sendMail, { to: "a@example.com" })).replay).output()).messageId;

  //! [effect.client.trigger.wrong-input] TS2322
  yield* client.trigger(shop.sendMail, { /*!*/to: 1 });
  //= twin
  yield* client.trigger(shop.sendMail, { to: "a@example.com" });

  //! [effect.client.output.misspelled-field] TS2551
  (yield* (yield* client.trigger(shop.sendMail, { to: "a@example.com" })).output())./*!*/messageID;
  //= twin
  (yield* (yield* client.trigger(shop.sendMail, { to: "a@example.com" })).output()).messageId;

  //! [effect.client.send-event.wrong-payload] TS2322
  yield* client.sendEvent(orderApproved({ orderId: "o_1" }), { /*!*/by: 1 });
  //= twin
  yield* client.sendEvent(orderApproved({ orderId: "o_1" }), { by: "ana" });

  //! [effect.client.old-timeout] TS2561
  makeClient({ /*!*/timeoutMs: 1000 });
  //= twin
  makeClient({ timeout: "1s" });

  //! [effect.check-deploy.misspelled-option] TS2561
  yield* checkDeploy(client, defineApp({}), { /*!*/ignoreWorkflow: ["billing"] });
  //= twin
  yield* checkDeploy(client, defineApp({}), { ignoreWorkflows: ["billing"] });

  //! [effect.job.wrong-duration] TS2322
  defineJob({ slug: "a", input: Order, /*!*/runTimeout: "1 day" }, () => Effect.succeed(1));
  //= twin
  defineJob({ slug: "a", input: Order, runTimeout: "1d" }, () => Effect.succeed(1));

  //! [effect.job.debounce-and-batch] TS2322
  defineJob({ slug: "a", input: Order, debounce: "10s", /*!*/batch: { window: "10s" } }, () => Effect.succeed(1));
  //= twin
  defineJob({ slug: "a", input: Order, debounce: "10s" }, () => Effect.succeed(1));

  //! [effect.job.schedule.wrong-input] TS2322
  defineJob({ slug: "a", input: Order, schedules: { nightly: { cron: "@daily", input: { /*!*/orderId: 1 } } } }, () => Effect.succeed(1));
  //= twin
  defineJob({ slug: "a", input: Order, schedules: { nightly: { cron: "@daily", input: { orderId: "1" } } } }, () => Effect.succeed(1));

  //! [effect.workflow.schedule.wrong-input] TS2322
  defineWorkflow({ slug: "a", input: Order, schedules: { nightly: { cron: "@daily", input: { /*!*/orderId: 1 } } } }, () => Effect.succeed(1));
  //= twin
  defineWorkflow({ slug: "a", input: Order, schedules: { nightly: { cron: "@daily", input: { orderId: "1" } } } }, () => Effect.succeed(1));

  //! [effect.job.batch.one-input] TS2339
  defineJob({ slug: "a", input: Order, batch: { window: "10s" } }, (inputs) => Effect.succeed(inputs./*!*/orderId));
  //= twin
  defineJob({ slug: "a", input: Order, batch: { window: "10s" } }, (inputs) => Effect.succeed(inputs.length));

  //! [effect.register.url-and-worker] TS2345
  yield* register(client, defineApp({ jobs: [remind] }), /*!*/{ url: "https://a.example.com", worker: true });
  //= twin
  yield* register(client, defineApp({ jobs: [remind] }), { worker: true });
});
