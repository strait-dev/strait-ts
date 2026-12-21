/**
 * The workflows of the conformance app in the Effect API: `conformance-flow-effect` and its child
 * `conformance-child-effect`. The same steps as `workflows.ts`, so both flavors leave the same journal.
 */
import type { EffectStep } from "@strait/ts/effect";
import { defineWorkflow } from "@strait/ts/effect";
import { Effect, Option } from "effect";
import type { CodeVersion } from "./config";
import { ConformanceDeclined, echoJob } from "./jobs";
import type { Checks, FlowInput, OnSaved } from "./workflows";
import {
  DEFAULT_EVENT_TIMEOUT,
  DEFAULT_SLEEP,
  shippedEvent,
} from "./workflows";

/** A run step that tells `onSaved` once its value is saved, when this process ran it (not on a replay). */
const saved = <A>(
  step: EffectStep,
  onSaved: OnSaved,
  name: string,
  value: () => A
) =>
  Effect.suspend(() => {
    let ran = false;
    return step
      .run(
        name,
        Effect.sync(() => {
          ran = true;
          return value();
        })
      )
      .pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            if (ran) {
              onSaved(name);
            }
          })
        )
      );
  });

const noneCaught: Checks = { caught: null, data: null };

const caughtOf = (error: {
  readonly type: string;
  readonly data: unknown;
}): Checks => ({
  caught: error.type,
  data: error.data,
});

/** The child workflow, `conformance-child-effect`. */
export const childFlowEffect = defineWorkflow(
  { name: "conformance-child-effect" },
  (input: { readonly orderId: string }, step) =>
    step.run(
      "greet",
      Effect.sync(() => ({ child: input.orderId }))
    )
);

/** Builds `conformance-flow-effect` for a code version, with the change of `makeFlow` behind `ship-v2`. */
export const makeFlowEffect = (codeVersion: CodeVersion, onSaved: OnSaved) =>
  defineWorkflow(
    { name: "conformance-flow-effect", errors: [ConformanceDeclined] },
    (input: FlowInput, step) =>
      Effect.gen(function* () {
        yield* step.defer(
          "release",
          Effect.sync(() => ({ released: input.orderId }))
        );
        const charge = yield* saved(step, onSaved, "charge", () => ({
          charged: input.orderId,
        }));
        yield* step.sleep("cool-off", input.sleep ?? DEFAULT_SLEEP);
        const shipped = yield* step.waitForEvent("shipped", {
          event: shippedEvent(input.orderId),
          timeout: input.eventTimeout ?? DEFAULT_EVENT_TIMEOUT,
        });
        const child = yield* step.invoke("child", childFlowEffect, {
          orderId: input.orderId,
        });
        const job = yield* step.invoke("job", echoJob, {
          message: input.orderId,
        });
        const all = step.all("checks", {
          ok: (branch) =>
            branch.run(
              "ok",
              Effect.sync(() => ({ ok: true }))
            ),
          declined: (branch) =>
            branch.run(
              "decline",
              Effect.fail(new ConformanceDeclined({ reason: "conformance" }))
            ),
        });
        // With two branches the error type of `all` reduces to WorkflowError, whose `_tag` is no literal, so
        // `Effect.catchTag("conformance_declined", ...)` cannot narrow it: the class narrows instead.
        const checks = yield* all.pipe(
          Effect.as(noneCaught),
          Effect.catch((error) =>
            error instanceof ConformanceDeclined
              ? Effect.succeed(caughtOf(error))
              : Effect.fail(error)
          )
        );
        const patched =
          codeVersion === "v2" ? yield* step.patched("v2-shipping") : false;
        const ship = patched
          ? yield* saved(step, onSaved, "ship-v2", () => ({ path: "v2" }))
          : yield* saved(step, onSaved, "ship", () => ({ path: "v1" }));
        return {
          flavor: "effect",
          orderId: input.orderId,
          charge,
          shipped: Option.getOrNull(shipped),
          child,
          job,
          checks,
          ship: ship.path,
          codeVersion,
        };
      })
  );
