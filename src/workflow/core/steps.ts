/**
 * The step types of the protocol that wait, mark or register, as effects of the core. Both API flavors call them:
 * each check that does not need the journal runs first and gives an error before the step takes its counter.
 *
 * @module
 */
import { Effect, Result } from "effect";
import type { WorkflowFailure } from "../errors";
import { invalidStep } from "../errors";
import type { Json } from "../protocol/json";
import type { StepId } from "../protocol/key";
import { validName, validText } from "../protocol/key";
import { Limits } from "../protocol/limits";
import type { Row, StepWrite, WaitBody } from "../protocol/wire";
import type { Branch, CoreServices, StepCode } from "./branch";
import { jsonOf, newWork, resultOf } from "./branch";
import type { Control } from "./control";

/** What a wait for an event gives when its time ran out. A payload that is `null` is `null`. @internal */
export const TimedOut: unique symbol = Symbol("strait/TimedOut");

/** The wait types of the protocol. @internal */
export type WaitType = "sleep" | "sleep_until" | "wait_for_event" | "invoke";

/**
 * A wait before it opens: its type and its body. The body is made only when the wait opens, so the input of an invoke
 * is uploaded only then.
 *
 * @internal
 */
export interface WaitSpec {
  readonly body: Effect.Effect<WaitBody, WorkflowFailure, CoreServices>;
  readonly type: WaitType;
}

const isFinal = (row: Row): boolean =>
  row.state === "completed" || row.state === "failed";

/** The fields that name a step in a write. @internal */
export const idFields = (
  id: StepId
): Pick<StepWrite, "branch" | "name" | "counter"> => ({
  ...(id.branch === "" ? {} : { branch: id.branch }),
  name: id.name,
  ...(id.counter === 0 ? {} : { counter: id.counter }),
});

/** A sleep of `ms` milliseconds, 0 to 30 days. @internal */
export const sleepWait = (ms: number): WaitSpec => ({
  type: "sleep",
  body: Effect.succeed({ ms }),
});

/** A sleep until a time of the protocol, which may have passed. @internal */
export const untilWait = (until: string): WaitSpec => ({
  type: "sleep_until",
  body: Effect.succeed({ until }),
});

/** The timeout of a wait: 1 ms to 30 days, or none. @internal */
export const checkTimeout = (
  timeoutMs: number | undefined,
  what: string
): WorkflowFailure | undefined => {
  if (
    timeoutMs !== undefined &&
    !(
      Number.isSafeInteger(timeoutMs) &&
      timeoutMs >= 1 &&
      timeoutMs <= Limits.waitMs
    )
  ) {
    return invalidStep(
      `The timeout of ${what} is ${timeoutMs} ms: a timeout is 1 ms to 30 days. Leave it out to wait with no timeout of its own.`
    );
  }
};

/** A wait for an event with a key, that fits the filter, for at most the timeout. @internal */
export const eventWait = (
  event: string,
  filter: Readonly<Record<string, Json>> | undefined,
  timeoutMs: number | undefined
): Result.Result<WaitSpec, WorkflowFailure> => {
  if (
    typeof event !== "string" ||
    !validText(event, Limits.eventKeyCharacters)
  ) {
    return Result.fail(
      invalidStep(
        `The event key "${String(event)}" is not valid: a key has 1 to ${Limits.eventKeyCharacters} characters and no control characters.`
      )
    );
  }
  const timeout = checkTimeout(timeoutMs, `the wait for "${event}"`);
  if (timeout !== undefined) {
    return Result.fail(timeout);
  }
  return Result.succeed({
    type: "wait_for_event",
    body: Effect.succeed({
      event,
      ...(filter === undefined ? {} : { filter }),
      ...(timeoutMs === undefined ? {} : { timeout_ms: timeoutMs }),
    }),
  });
};

/** What an invoke starts: a job or a workflow, by slug, and a code version if it is pinned. @internal */
export interface InvokeTargetRef {
  readonly kind: "job" | "workflow";
  readonly slug: string;
  readonly version?: string | undefined;
}

/** A wait for a child run that starts with the input. A large input is uploaded when the wait opens. @internal */
export const invokeWait = (
  branch: Branch,
  target: InvokeTargetRef,
  input: unknown,
  timeoutMs: number | undefined
): Result.Result<WaitSpec, WorkflowFailure> => {
  if (!validName(target.slug)) {
    return Result.fail(
      invalidStep(
        `The slug "${String(target.slug)}" of the invoked ${target.kind} is not valid: a slug has 1 to 255 characters and no control characters.`
      )
    );
  }
  if (
    target.version !== undefined &&
    !validText(target.version, Limits.codeVersionCharacters)
  ) {
    return Result.fail(
      invalidStep(
        `The version "${target.version}" of the invoked ${target.kind} is not valid: a version has 1 to ${Limits.codeVersionCharacters} characters.`
      )
    );
  }
  const timeout = checkTimeout(timeoutMs, `the invoke of "${target.slug}"`);
  if (timeout !== undefined) {
    return Result.fail(timeout);
  }
  return Result.succeed({
    type: "invoke",
    body: Effect.gen(function* () {
      const json = yield* jsonOf("The input of the invoke", input);
      const stored = yield* branch.state.storeValue(json);
      return {
        invoke: {
          kind: target.kind,
          slug: target.slug,
          ...(target.version === undefined ? {} : { version: target.version }),
        },
        ...(stored._tag === "Inline" ? { input: stored.value } : {}),
        ...(stored._tag === "Ref" ? { input_ref: stored.ref } : {}),
        ...(timeoutMs === undefined ? {} : { timeout_ms: timeoutMs }),
      } satisfies WaitBody;
    }),
  });
};

/**
 * A step that opens with a save in state `waiting`, or that the journal has: the branch blocks until it resolves,
 * and the final row is returned. `fields` gives the `wait` or the `branches` of the write.
 *
 * @internal
 */
export const openStep = (
  branch: Branch,
  id: StepId,
  type: string,
  fields: Effect.Effect<
    Pick<StepWrite, "wait" | "branches">,
    WorkflowFailure,
    CoreServices
  >
): Effect.Effect<Row, Control | WorkflowFailure, CoreServices> =>
  Effect.gen(function* () {
    const { state } = branch;
    let row = yield* state.lookup(id, type);
    if (row === undefined) {
      yield* newWork(branch, { id, type });
      const opened = yield* fields;
      row = yield* branch.saver.save({
        ...idFields(id),
        type,
        state: "waiting",
        ...opened,
      });
    }
    if (!isFinal(row)) {
      row = yield* state.waitRow(branch, id);
    }
    return row;
  });

/**
 * One wait: it opens or the journal has it, and its result is returned. A failed wait is the error of the step, with
 * the run of the child for an invoke. A wait for an event that timed out gives {@link TimedOut}.
 *
 * @internal
 */
export const waitStep = (
  branch: Branch,
  id: StepId,
  wait: WaitSpec
): Effect.Effect<unknown, Control | WorkflowFailure, CoreServices> =>
  openStep(
    branch,
    id,
    wait.type,
    wait.body.pipe(Effect.map((body) => ({ wait: body })))
  ).pipe(
    Effect.flatMap((row) =>
      row.timed_out === true && row.state === "completed"
        ? Effect.succeed(TimedOut)
        : resultOf(branch, id, row)
    )
  );

/** The check of a select before it opens: its name, the number of its waits and their labels. @internal */
export const checkSelect = (
  branch: Branch,
  name: string,
  labels: readonly string[]
): WorkflowFailure | undefined => {
  const most = Math.min(branch.state.call.limits.branches, Limits.branchesMax);
  if (labels.length === 0 || labels.length > most) {
    return invalidStep(
      `The select "${name}" has ${labels.length} waits: a select has 1 to ${most}.`
    );
  }
  for (const label of labels) {
    if (!validName(label)) {
      return invalidStep(
        `The label "${label}" of the select "${name}" is not valid: a label has 1 to 255 characters and no control characters.`
      );
    }
  }
};

/**
 * A select: one row with a wait for each label, which Strait decides. The label of the wait that resolved first and
 * its result are returned; a wait for an event that timed out gives {@link TimedOut}.
 *
 * @internal
 */
export const selectStep = (
  branch: Branch,
  id: StepId,
  waits: ReadonlyArray<readonly [string, WaitSpec]>
): Effect.Effect<
  { readonly label: string; readonly value: unknown },
  Control | WorkflowFailure,
  CoreServices
> =>
  Effect.gen(function* () {
    const fields = Effect.gen(function* () {
      const branches: Record<string, WaitBody> = {};
      for (const [label, wait] of waits) {
        branches[label] = yield* wait.body;
      }
      return { branches };
    });
    const row = yield* openStep(branch, id, "select", fields);
    const label = row.decided_by ?? "";
    if (row.state === "completed" && row.timed_out === true) {
      return { label, value: TimedOut };
    }
    const value = yield* resultOf(branch, id, row);
    return { label, value };
  });

/**
 * Whether this run takes the new way of the change `patchId`. A run that has rows the code has not met under this
 * branch began before the change: it keeps the old way and saves nothing. A new run saves the marker and takes the
 * new way. The answer never changes for a branch of a run.
 *
 * @internal
 */
export const patchedStep = (
  branch: Branch,
  patchId: string
): Effect.Effect<boolean, Control, CoreServices> =>
  Effect.gen(function* () {
    const known = branch.patched.get(patchId);
    if (known !== undefined) {
      return known;
    }
    const { state } = branch;
    const id: StepId = { branch: branch.path, name: patchId, counter: 0 };
    let answer = true;
    const row = yield* state.lookup(id, "patched");
    if (row === undefined) {
      if (state.unmetUnder(branch.path)) {
        answer = false;
      } else {
        yield* newWork(branch, { id, type: "patched" });
        yield* branch.saver.save({
          ...idFields(id),
          type: "patched",
          state: "completed",
        });
      }
    }
    branch.patched.set(patchId, answer);
    return answer;
  });

/**
 * Registers a cleanup of the run: saves a `defer` marker, or finds it in the journal. A cleanup call runs the
 * cleanups when the run has ended, the last registered first.
 *
 * @internal
 */
export const deferStep = (
  branch: Branch,
  id: StepId,
  code: StepCode
): Effect.Effect<void, Control | WorkflowFailure, CoreServices> =>
  Effect.gen(function* () {
    const { state } = branch;
    let row = yield* state.lookup(id, "defer");
    if (row === undefined) {
      yield* newWork(branch, { id, type: "defer" });
      row = yield* branch.saver.save({
        ...idFields(id),
        type: "defer",
        state: "completed",
      });
    }
    state.defers.push({ id, order: row.order ?? 0, code });
  });
