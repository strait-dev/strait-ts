/**
 * The workflows of the conformance app in the Promise API: `conformance-flow` and its child `conformance-child`.
 * The Effect flavor of the same is in `workflows-effect.ts`.
 */
import type { Duration, Step } from "@strait/ts";
import { defineWorkflow } from "@strait/ts";
import type { CodeVersion } from "./config";
import { ConformanceDeclined, echoJob } from "./jobs";

/** The input of `conformance-flow` and `conformance-flow-effect`. */
export interface FlowInput {
  /** How long the event wait lasts at most. Default `10s`. */
  readonly eventTimeout?: Duration;
  readonly orderId: string;
  /** How long the `cool-off` sleep lasts. Default `2s`. */
  readonly sleep?: Duration;
}

/** The defaults of {@link FlowInput}. */
export const DEFAULT_SLEEP: Duration = "2s";
export const DEFAULT_EVENT_TIMEOUT: Duration = "10s";

/** The event key `conformance-flow` waits for. */
export const shippedEvent = (orderId: string) =>
  `conformance.shipped:${orderId}`;

/** Told the name of each run step whose save this process made. The crash switch listens. */
export type OnSaved = (step: string) => void;

/** What the `step.all` of the flow ends with: the declared error of its failing branch, caught. */
export interface Checks {
  readonly caught: string | null;
  readonly data: unknown;
}

/** A run step that tells `onSaved` once its value is saved, when this process ran it (not on a replay). */
const saved = async <T>(
  step: Step,
  onSaved: OnSaved,
  name: string,
  fn: () => T | PromiseLike<T>
) => {
  let ran = false;
  const value = await step.run(name, () => {
    ran = true;
    return fn();
  });
  if (ran) {
    onSaved(name);
  }
  return value;
};

/** The child workflow, `conformance-child`. */
export const childFlow = defineWorkflow(
  { name: "conformance-child" },
  async (input: { readonly orderId: string }, step) =>
    step.run("greet", () => ({ child: input.orderId }))
);

/**
 * Builds `conformance-flow` for a code version. v1 and v2 differ in one place: v2 asks `step.patched("v2-shipping")`
 * and a run that reaches it on v2 takes `ship-v2`; a run that already saved `ship` on v1 keeps `ship`.
 */
export const makeFlow = (codeVersion: CodeVersion, onSaved: OnSaved) =>
  defineWorkflow(
    { name: "conformance-flow", errors: [ConformanceDeclined] },
    async (input: FlowInput, step) => {
      await step.defer("release", () => ({ released: input.orderId }));
      const charge = await saved(step, onSaved, "charge", () => ({
        charged: input.orderId,
      }));
      await step.sleep("cool-off", input.sleep ?? DEFAULT_SLEEP);
      const shipped = await step.waitForEvent("shipped", {
        event: shippedEvent(input.orderId),
        timeout: input.eventTimeout ?? DEFAULT_EVENT_TIMEOUT,
      });
      const child = await step.invoke("child", childFlow, {
        orderId: input.orderId,
      });
      const job = await step.invoke("job", echoJob, {
        message: input.orderId,
      });
      let checks: Checks;
      try {
        await step.all("checks", {
          ok: (branch) => branch.run("ok", () => ({ ok: true })),
          declined: (branch) =>
            branch.run("decline", () => {
              throw new ConformanceDeclined({ reason: "conformance" });
            }),
        });
        checks = { caught: null, data: null };
      } catch (error) {
        if (!(error instanceof ConformanceDeclined)) {
          throw error;
        }
        checks = { caught: error.type, data: error.data };
      }
      const ship =
        codeVersion === "v2" && (await step.patched("v2-shipping"))
          ? await saved(step, onSaved, "ship-v2", () => ({ path: "v2" }))
          : await saved(step, onSaved, "ship", () => ({ path: "v1" }));
      return {
        flavor: "promise",
        orderId: input.orderId,
        charge,
        shipped,
        child,
        job,
        checks,
        ship: ship.path,
        codeVersion,
      };
    }
  );
