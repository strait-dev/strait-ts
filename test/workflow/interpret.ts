import { Data, Effect, Option } from "effect";
import { Digest } from "effect/crypto";
import { z } from "zod";
import type {
  Step as EffectStep,
  UndeclaredError,
} from "../../src/effect/index";
import { defineWorkflow as defineEffectWorkflow } from "../../src/effect/index";
import { defineJob } from "../../src/job/define";
import type { SelectWait, Step } from "../../src/workflow/index";
import { defineWorkflow, WorkflowError } from "../../src/workflow/index";
import { stepKey } from "../../src/workflow/protocol/key";

/** An error of a flow in the Effect API: its message is the message of the step error, as a thrown `Error` gives. */
class FlowFailed extends Data.TaggedError("FlowFailed")<{
  readonly message: string;
}> {}

/** One instruction of the code of a flow, as the README of the vectors describes it. */
export interface Op {
  readonly branches?: readonly (readonly Op[])[];
  readonly else?: readonly Op[];
  readonly error?: {
    readonly type?: string;
    readonly message?: string;
    readonly retry?: boolean;
  };
  readonly event?: string;
  readonly fail_fast?: boolean;
  readonly fail_tries?: number;
  readonly fails?: boolean;
  readonly id?: string;
  readonly input?: unknown;
  readonly kind?: string;
  readonly labels?: readonly string[];
  readonly ms?: number;
  readonly name?: string;
  readonly op: string;
  readonly result?: unknown;
  readonly result_bytes?: number;
  readonly sleep_ms?: number;
  readonly slug?: string;
  readonly then?: readonly Op[];
  readonly timeout_ms?: number;
  readonly until?: string;
  readonly value?: unknown;
  readonly waits?: Readonly<
    Record<
      string,
      {
        readonly ms?: number;
        readonly event?: string;
        readonly timeout_ms?: number;
      }
    >
  >;
}

/** The step functions that ran, a cleanup as `cleanup:<name>`. */
export type Ran = string[];

const pause = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    });
  });

const nameOf = (op: Op): string => op.name ?? "";

/** The value a branch of an all without fail fast ends with: `{ok}` or `{error}`, as flows.json has it. */
const settled = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    (value) => ({ ok: value ?? null }),
    (error: unknown) => ({
      error:
        error instanceof WorkflowError && error.type !== undefined
          ? error.type
          : String(error),
    })
  );

/** The child of an invoke: a workflow or a job with that slug. */
const targetOf = (op: Op) =>
  op.kind === "workflow"
    ? defineWorkflow({ slug: op.slug ?? "" }, () => null)
    : defineJob({ slug: op.slug ?? "", input: z.unknown() }, () => null);

const waitsOf = (op: Op): Record<string, SelectWait> => {
  const waits: Record<string, SelectWait> = {};
  for (const [label, spec] of Object.entries(op.waits ?? {})) {
    waits[label] =
      spec.ms === undefined
        ? {
            event: spec.event ?? "",
            ...(spec.timeout_ms === undefined || spec.timeout_ms === 0
              ? {}
              : { timeout: spec.timeout_ms }),
          }
        : { sleep: spec.ms };
  }
  return waits;
};

const runOp = (step: Step, op: Op, ran: Ran): Promise<unknown> =>
  step.run(nameOf(op), async (info) => {
    ran.push(nameOf(op));
    if (op.sleep_ms !== undefined && op.sleep_ms > 0) {
      await pause(op.sleep_ms, info.signal);
    }
    const failTries = op.fail_tries ?? 0;
    if (
      op.error !== undefined &&
      (failTries === 0 || info.attempt <= failTries)
    ) {
      throw new WorkflowError(op.error.message ?? "", {
        type: op.error.type,
        retry: op.error.retry,
      });
    }
    if (op.result_bytes !== undefined && op.result_bytes > 0) {
      return "x".repeat(op.result_bytes);
    }
    return op.result;
  });

/** Runs one instruction and returns its value. */
const one = async (step: Step, op: Op, ran: Ran): Promise<unknown> => {
  switch (op.op) {
    case "run":
      return runOp(step, op, ran);
    case "sleep":
      await step.sleep(nameOf(op), op.ms ?? 0);
      return null;
    case "sleep_until":
      await step.sleepUntil(nameOf(op), op.until ?? "");
      return null;
    case "event":
      return step.waitForEvent(nameOf(op), {
        event: op.event ?? "",
        ...(op.timeout_ms === undefined || op.timeout_ms === 0
          ? {}
          : { timeout: op.timeout_ms }),
      });
    case "invoke":
      return step.invoke(nameOf(op), targetOf(op), op.input as never);
    case "all": {
      const failFast = op.fail_fast === true;
      const branches = (op.branches ?? []).map(
        (code) => (branch: Step) =>
          failFast
            ? interpret(branch, code, ran)
            : settled(interpret(branch, code, ran))
      );
      const values = await step.all(nameOf(op), branches, { failFast });
      return values;
    }
    case "race": {
      const labels = op.labels ?? [];
      const branches = Object.fromEntries(
        (op.branches ?? []).map((code, index) => [
          labels[index] ?? String(index),
          (branch: Step) => interpret(branch, code, ran),
        ])
      );
      return step.race(nameOf(op), branches);
    }
    case "select":
      return step.select(nameOf(op), waitsOf(op));
    case "patched": {
      const patched = await step.patched(op.id ?? "");
      return interpret(step, (patched ? op.then : op.else) ?? [], ran);
    }
    case "defer":
      await step.defer(nameOf(op), () => {
        ran.push(`cleanup:${nameOf(op)}`);
        if (op.fails === true) {
          throw new Error("the cleanup failed");
        }
      });
      return null;
    case "return":
      return op.value;
    default:
      throw new Error(`unknown op ${op.op}`);
  }
};

/** Runs the code of a flow and returns the value of its last instruction. */
export const interpret = async (
  step: Step,
  code: readonly Op[],
  ran: Ran
): Promise<unknown> => {
  let last: unknown = null;
  for (const op of code) {
    // biome-ignore lint/performance/noAwaitInLoops: the instructions of a branch run one after the other
    last = await one(step, op, ran);
  }
  return last;
};

/** The workflow `flow` whose function runs the code of a case. */
export const flowOf = (code: readonly Op[], ran: Ran) =>
  defineWorkflow({ slug: "flow" }, (_input: unknown, step) =>
    interpret(step, code, ran)
  );

/** The API flavor a flow is written in. */
export type Flavor = "promise" | "effect";

/** The error a step of a flow throws, as flows.json describes it. */
const stepError = (op: Op): WorkflowError =>
  new WorkflowError(op.error?.message ?? "", {
    type: op.error?.type,
    retry: op.error?.retry,
  });

/** The value of a failed branch of an all without fail fast, as flows.json has it. */
const errorLabel = (error: unknown): string =>
  error instanceof WorkflowError && error.type !== undefined
    ? error.type
    : String(error);

const effectTargetOf = (op: Op) =>
  op.kind === "workflow"
    ? defineEffectWorkflow({ slug: op.slug ?? "" }, () => Effect.succeed(null))
    : defineJob({ slug: op.slug ?? "", input: z.unknown() }, () => null);

type Value = Effect.Effect<unknown, WorkflowError | Error>;

const runOpEffect = (step: EffectStep, op: Op, ran: Ran): Value =>
  step.run(nameOf(op), (info) =>
    Effect.gen(function* () {
      ran.push(nameOf(op));
      if (op.sleep_ms !== undefined && op.sleep_ms > 0) {
        yield* Effect.sleep(op.sleep_ms);
      }
      const failTries = op.fail_tries ?? 0;
      if (
        op.error !== undefined &&
        (failTries === 0 || info.attempt <= failTries)
      ) {
        return yield* Effect.fail(stepError(op));
      }
      if (op.result_bytes !== undefined && op.result_bytes > 0) {
        return "x".repeat(op.result_bytes);
      }
      return op.result;
    })
  );

/** Runs one instruction with the Effect API and gives its value. */
const oneEffect = (step: EffectStep, op: Op, ran: Ran): Value => {
  switch (op.op) {
    case "run":
      return runOpEffect(step, op, ran);
    case "sleep":
      return step.sleep(nameOf(op), op.ms ?? 0).pipe(Effect.as(null));
    case "sleep_until":
      return step.sleepUntil(nameOf(op), op.until ?? "").pipe(Effect.as(null));
    case "event":
      return step
        .waitForEvent(nameOf(op), {
          event: op.event ?? "",
          ...(op.timeout_ms === undefined || op.timeout_ms === 0
            ? {}
            : { timeout: op.timeout_ms }),
        })
        .pipe(Effect.map(Option.getOrNull));
    case "invoke":
      return step.invoke(nameOf(op), effectTargetOf(op), op.input as never);
    case "all": {
      const failFast = op.fail_fast === true;
      const branches = (op.branches ?? []).map(
        (code) => (branch: EffectStep) =>
          failFast
            ? interpretEffect(branch, code, ran)
            : interpretEffect(branch, code, ran).pipe(
                Effect.match({
                  onSuccess: (value) => ({ ok: value ?? null }),
                  onFailure: (error) => ({ error: errorLabel(error) }),
                })
              )
      );
      return step.all(nameOf(op), branches, { failFast });
    }
    case "race": {
      const labels = op.labels ?? [];
      const branches = Object.fromEntries(
        (op.branches ?? []).map((code, index) => [
          labels[index] ?? String(index),
          (branch: EffectStep) => interpretEffect(branch, code, ran),
        ])
      );
      return step.race(nameOf(op), branches);
    }
    case "select":
      return step.select(nameOf(op), waitsOf(op));
    case "patched":
      return step
        .patched(op.id ?? "")
        .pipe(
          Effect.flatMap((patched) =>
            interpretEffect(step, (patched ? op.then : op.else) ?? [], ran)
          )
        );
    case "defer":
      return step
        .defer(
          nameOf(op),
          Effect.suspend(() => {
            ran.push(`cleanup:${nameOf(op)}`);
            return op.fails === true
              ? Effect.fail(new FlowFailed({ message: "the cleanup failed" }))
              : Effect.void;
          })
        )
        .pipe(Effect.as(null));
    case "return":
      return Effect.succeed(op.value);
    default:
      return Effect.fail(new FlowFailed({ message: `unknown op ${op.op}` }));
  }
};

/** Runs the code of a flow with the Effect API and gives the value of its last instruction. */
export const interpretEffect = (
  step: EffectStep,
  code: readonly Op[],
  ran: Ran
): Value =>
  Effect.gen(function* () {
    let last: unknown = null;
    for (const op of code) {
      last = yield* oneEffect(step, op, ran);
    }
    return last;
  });

/** The workflow `flow` of a case, written in the flavor. */
export const flowIn = (flavor: Flavor, code: readonly Op[], ran: Ran) =>
  flavor === "promise"
    ? flowOf(code, ran)
    : defineEffectWorkflow(
        { slug: "flow" },
        (_input: unknown, step) =>
          // The cases of flows.json fail with errors no workflow declares, which the types refuse.
          // @effect-diagnostics-next-line unsafeEffectTypeAssertion:off
          interpretEffect(step, code, ran) as Effect.Effect<
            unknown,
            UndeclaredError
          >
      );

/** The step key of a reference of flows.json. */
export const keyOfRef = (ref: {
  readonly branch?: string;
  readonly name: string;
  readonly counter?: number;
}): Promise<string> =>
  Effect.runPromise(
    stepKey({
      branch: ref.branch ?? "",
      name: ref.name,
      counter: ref.counter ?? 0,
    }).pipe(Effect.provide(Digest.layerWebCrypto))
  );
