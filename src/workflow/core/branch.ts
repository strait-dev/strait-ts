import { Cause, Clock, Deferred, Effect, Exit, Result } from "effect";
import type { Digest } from "effect/crypto";
import { FailureReports } from "../../log/failures";
import type { WorkflowFailure } from "../errors";
import { cutError, invalidStep, isWorkflowFailure, notJson } from "../errors";
import type { RunLink } from "../ports/run-link";
import { Telemetry } from "../ports/telemetry";
import type { ValueStore } from "../ports/value-store";
import type { Json } from "../protocol/json";
import { jsonText, toJson } from "../protocol/json";
import type { StepId } from "../protocol/key";
import { stepKey, validName } from "../protocol/key";
import type {
  RetryPolicy,
  Row,
  StepErrorBody,
  StepWrite,
  ValueRef,
} from "../protocol/wire";
import type { Thrown } from "../thrown";
import { isThrown } from "../thrown";
import type { Control } from "./control";
import { aborted } from "./control";
import type { Saver } from "./saver";
import type { CallState, NewStep, Worker } from "./state";

/** The services of the code of a call. @internal */
export type CoreServices = RunLink | ValueStore | Digest.Digest;

/** What the code of a step learns about it. */
export interface StepInfo {
  /** The number of this try, from 1. */
  readonly attempt: number;
  /** The idempotency key of the step, for the APIs it calls: the key of the run, `_`, and the step key. */
  readonly idempotencyKey: string;
  /** The step key: 32 hex characters, the same in every try and every call. */
  readonly key: string;
}

/** What the customer code fails with: an error of the SDK, or a value it threw. @internal */
export type CodeFailure = WorkflowFailure | Thrown;

/** How the code of a branch or of a step ended. @internal */
export type Ending =
  | { readonly _tag: "Value"; readonly value: unknown }
  | { readonly _tag: "Error"; readonly error: unknown }
  | { readonly _tag: "Control"; readonly control: Control };

/** A place in a group with a limit of branches at once. @internal */
export interface BranchSlot {
  readonly take: (branch: Branch) => Effect.Effect<void, Control>;
}

/**
 * One branch of a call: the root, or a branch of a group. Its steps run one after the other; a step called while
 * another runs, or while a group of the branch is open, is a mistake of the code.
 *
 * @internal
 */
export class Branch implements Worker {
  readonly state: CallState;
  readonly saver: Saver;
  readonly path: string;
  readonly slots: readonly BranchSlot[];
  working: boolean;
  /** Told to stop, because another branch decided its group. */
  aborted: boolean;
  /** The code of the branch ended. */
  ended: boolean;
  /** The step that runs now on this branch. */
  busy: string | undefined;
  /** The group of this branch that is open now. */
  openGroup: string | undefined;
  /** Done with the reason when the branch must stop: its code is left and the branch ends with it. */
  readonly stop: Deferred.Deferred<Control> = Deferred.makeUnsafe<Control>();
  readonly patched = new Map<string, boolean>();
  private readonly counters = new Map<string, number>();
  /** The ids that `step.patched` used in this branch: each one is a step key with counter 0. */
  private readonly patchIds = new Set<string>();
  /** The branch whose group this one is in; none for the root. */
  private readonly parent: Branch | undefined;

  constructor(
    state: CallState,
    saver: Saver,
    path: string,
    slots: readonly BranchSlot[],
    parent?: Branch
  ) {
    this.working = false;
    this.aborted = false;
    this.ended = false;
    this.parent = parent;
    this.state = state;
    this.saver = saver;
    this.path = path;
    this.slots = slots;
  }

  /** The id of the next step or group with this name in the branch. */
  next(name: string): StepId {
    const counter = this.counters.get(name) ?? 0;
    this.counters.set(name, counter + 1);
    return { branch: this.path, name, counter };
  }

  /**
   * The mistake when a patch id and the name of a counted step of this branch are the same, or `undefined`. Both
   * would get the step key of the name with counter 0, and one key holds one row, so the second is refused before it
   * runs. A journal saved before cannot hold both, so the check keeps every old journal valid. A patch id that is
   * not refused is kept.
   */
  clash(kind: string, name: string, counted: boolean): string | undefined {
    const fix = `Give the patch an id that no step of the branch uses as its name, such as "${name}-patch".`;
    if (counted && this.patchIds.has(name)) {
      return `step.${kind}("${name}") has the id of the patch "${name}" of this branch, so both would get one step key. ${fix}`;
    }
    if (!counted && this.counters.has(name)) {
      return `step.patched("${name}") has the name of a step of this branch, so both would get one step key. ${fix}`;
    }
    if (!counted) {
      this.patchIds.add(name);
    }
  }

  /** Whether this branch, or one it is in, lost to another branch. */
  get canceled(): boolean {
    return this.aborted || this.parent?.canceled === true;
  }

  /** Whether the branch was told to stop. */
  get stopped(): boolean {
    return Deferred.isDoneUnsafe(this.stop);
  }

  /**
   * The check before a step of the code starts: a valid name, and no other step or group of this branch at work.
   * It returns the message of the mistake, or `undefined`.
   */
  refuse(kind: string, name: string): string | undefined {
    if (!validName(name)) {
      return `The ${kind} name "${name}" is not valid: a name has 1 to 255 characters and no control characters.`;
    }
    if (this.openGroup !== undefined) {
      return `step.${kind}("${name}") was called on the outer step while the group "${this.openGroup}" is open. Use the step that the branch function receives.`;
    }
    if (this.busy !== undefined) {
      return `step.${kind}("${name}") was called while the step "${this.busy}" of the same branch runs. Steps of one branch run one after the other: await each step, or use step.all for work at the same time.`;
    }
  }

  /** Leaves the code of the branch with the reason: the branch ends with it. */
  unwind(control: Control): Effect.Effect<never> {
    Deferred.doneUnsafe(this.stop, Effect.succeed(control));
    return Effect.never;
  }
}

/** A step of the code that is not valid, as an error the code sees. @internal */
export const refusal = (message: string): WorkflowFailure =>
  invalidStep(message);

const typePattern = /^[A-Za-z][A-Za-z0-9_.:-]*$/u;
const most = (value: number, limit: number): number =>
  Math.min(Math.max(Math.trunc(value), 0), limit);

/** The wire form of an error of the SDK, with its data as JSON when it has any. */
const failureBody = (error: WorkflowFailure): Effect.Effect<StepErrorBody> =>
  Effect.gen(function* () {
    const data =
      error.data === undefined ? Result.succeed(undefined) : toJson(error.data);
    const json = Result.isSuccess(data) ? data.success : undefined;
    const validType =
      error.type !== undefined &&
      error.type.length <= 128 &&
      typePattern.test(error.type);
    const body: StepErrorBody = {
      ...(validType ? { type: error.type } : {}),
      message: error.message,
      ...(error.retry === undefined ? {} : { retry: error.retry }),
      ...(error.retryAfterMs === undefined
        ? {}
        : { retry_after_ms: most(error.retryAfterMs, 2_592_000_000) }),
      ...(json === undefined ? {} : { data: json }),
    };
    return cutError(
      body,
      json === undefined ? undefined : yield* jsonText(json)
    );
  });

/** The wire form of an error that the code of a workflow gave: its type, message, data and retry. @internal */
export const errorBodyOf = (failure: unknown): Effect.Effect<StepErrorBody> => {
  const error = isThrown(failure) ? failure.thrown : failure;
  if (isWorkflowFailure(error)) {
    return failureBody(error);
  }
  if (error instanceof Error) {
    return Effect.succeed(
      cutError(
        { message: error.message === "" ? error.name : error.message },
        undefined
      )
    );
  }
  return Effect.map(FailureReports, (reports) =>
    cutError({ message: reports.textOf(error) }, undefined)
  );
};

/** The fields of a write that ended: completed with its value, or failed with its error. @internal */
export type EndFields =
  | {
      readonly state: "completed";
      readonly result?: Json;
      readonly result_ref?: ValueRef;
    }
  | { readonly state: "failed"; readonly error: StepErrorBody };

/** The fields of a write that failed. @internal */
export const failedFields = (failure: unknown): Effect.Effect<EndFields> =>
  errorBodyOf(failure).pipe(
    Effect.map((error) => ({ state: "failed", error }) as const)
  );

/** The fields of a write that completed with a value: inline, by reference, or failed when it is too large. @internal */
export const completedFields = (
  state: CallState,
  value: Json | undefined
): Effect.Effect<EndFields, never, ValueStore> =>
  state.storeValue(value).pipe(
    Effect.map((stored): EndFields => {
      switch (stored._tag) {
        case "Inline":
          return { state: "completed", result: stored.value };
        case "Ref":
          return { state: "completed", result_ref: stored.ref };
        default:
          return { state: "completed" };
      }
    }),
    Effect.catch(failedFields)
  );

/** The fields of a write for how the code ended, with its value as JSON. @internal */
export const valueFields = (
  state: CallState,
  what: string,
  value: unknown
): Effect.Effect<EndFields, never, ValueStore> =>
  jsonOf(what, value).pipe(
    Effect.flatMap((json) => completedFields(state, json)),
    Effect.catch(failedFields)
  );

/** The ending of an effect of customer code. A failure or a defect is an error of the code. @internal */
export const endingOf = <A, E>(exit: Exit.Exit<A, E>): Ending => {
  if (Exit.isSuccess(exit)) {
    return { _tag: "Value", value: exit.value };
  }
  if (Cause.hasInterruptsOnly(exit.cause)) {
    return { _tag: "Error", error: new Error("the code was interrupted") };
  }
  return { _tag: "Error", error: Cause.squash(exit.cause) };
};

/**
 * Runs the code of a branch until it ends or the branch is told to stop. A branch that is told to stop ends with
 * the reason, and its code is left where it is.
 *
 * @internal
 */
export const runCode = <E, R>(
  branch: Branch,
  code: Effect.Effect<unknown, E, R>
): Effect.Effect<Ending, never, R> =>
  Effect.raceFirst(
    code.pipe(Effect.exit, Effect.map(endingOf)),
    Deferred.await(branch.stop).pipe(
      Effect.map((control): Ending => ({ _tag: "Control", control }))
    )
  );

/** The value of the code as JSON, or `strait.not_json`. `undefined` is no value. @internal */
export const jsonOf = (
  what: string,
  value: unknown
): Effect.Effect<Json | undefined, WorkflowFailure> => {
  const json = toJson(value);
  return Result.isSuccess(json)
    ? Effect.succeed(json.success)
    : Effect.fail(notJson(what, json.failure));
};

/** The idempotency key and the step key of a step. @internal */
export const infoOf = (
  branch: Branch,
  id: StepId,
  attempt: number
): Effect.Effect<StepInfo, never, Digest.Digest> =>
  stepKey(id).pipe(
    Effect.map((key) => ({
      key,
      idempotencyKey: branch.state.idempotencyKey(key),
      attempt,
    }))
  );

/** The step key of a step, for errors. @internal */
export const keyOf = (
  id: StepId
): Effect.Effect<string, never, Digest.Digest> => stepKey(id);

const isFinal = (row: Row): boolean =>
  row.state === "completed" || row.state === "failed";
const triesOf = (row: Row): number => row.attempt ?? 1;

/** passGate, then mayStart, then a place in each group with a limit, then mayStart again. @internal */
export const newWork = (
  branch: Branch,
  step: NewStep
): Effect.Effect<void, Control> =>
  Effect.gen(function* () {
    const { state } = branch;
    yield* state.passGate(branch, step);
    yield* state.mayStart(branch, step.type);
    if (branch.slots.length > 0) {
      for (const slot of branch.slots) {
        yield* slot.take(branch);
      }
      yield* state.mayStart(branch, step.type);
    }
  });

/** What the code of a run step is: an effect of the customer code, given the info of its try. @internal */
export type StepCode = (
  info: StepInfo
) => Effect.Effect<unknown, CodeFailure, CoreServices>;

/** The options of a run step. @internal */
export interface RunOptions {
  /** The retry policy sent with each failed try. */
  readonly retry?: RetryPolicy | undefined;
}

/**
 * A step that the client runs and saves when it ended. A saved final row is returned without running the code; a
 * failed try is tried again as Strait says, in this call or a later one.
 *
 * @internal
 */
export const runStep = (
  branch: Branch,
  id: StepId,
  type: string,
  code: StepCode,
  options: RunOptions
): Effect.Effect<Row, Control | WorkflowFailure, CoreServices> =>
  Effect.gen(function* () {
    const { state } = branch;
    let row = yield* state.lookup(id, type);
    if (row !== undefined && isFinal(row)) {
      return row;
    }
    yield* newWork(branch, { id, type });
    while (true) {
      let attempt = 1;
      if (row !== undefined) {
        attempt = triesOf(row) + 1;
        yield* state.waitRetry(branch, id);
        yield* state.mayStart(branch, type);
      }
      const write = yield* runOnce(branch, id, type, code, attempt, options);
      row = yield* branch.saver.save(write);
      if (isFinal(row)) {
        return row;
      }
    }
  });

/** Tells the log that a try of a step failed. */
const reportTry = (id: StepId, key: string, attempt: number, error: unknown) =>
  Effect.map(FailureReports, (reports) =>
    reports.stepFailed({ name: id.name, key, attempt, error })
  );

/** The retry rule of a failed try, unless its error says that another try cannot help. */
const retryOf = (fields: EndFields, { retry }: RunOptions) =>
  fields.state === "failed" &&
  fields.error.retry !== false &&
  retry !== undefined
    ? { retry }
    : {};

/** Runs one try and returns what to save. */
const runOnce = (
  branch: Branch,
  id: StepId,
  type: string,
  code: StepCode,
  attempt: number,
  options: RunOptions
): Effect.Effect<StepWrite, Control, CoreServices> =>
  Effect.gen(function* () {
    const { state } = branch;
    const telemetry = yield* Telemetry;
    const info = yield* infoOf(branch, id, attempt);
    if (state.notAwaited.length > 0) {
      // The code returned while the key was made, and did not wait for this step.
      return yield* aborted;
    }
    yield* telemetry.emit({
      kind: "step_ran",
      name: id.name,
      branch: id.branch,
      attempt,
    });
    const started = yield* Clock.currentTimeMillis;
    const ending = yield* runCode(branch, code(info));
    const took = Math.max((yield* Clock.currentTimeMillis) - started, 0);
    if (ending._tag === "Control") {
      return yield* Effect.fail(ending.control);
    }
    const base = {
      ...(id.branch === "" ? {} : { branch: id.branch }),
      name: id.name,
      ...(id.counter === 0 ? {} : { counter: id.counter }),
      type,
      ...(attempt > 1 ? { attempt } : {}),
      took_ms: Math.min(took, 86_400_000),
    };
    let fields: EndFields = { state: "completed" };
    if (ending._tag === "Error") {
      fields = yield* failedFields(ending.error);
    } else if (type !== "cleanup") {
      fields = yield* valueFields(
        state,
        "The result of the step",
        ending.value
      );
    }
    if (fields.state === "failed") {
      const error =
        ending._tag === "Error"
          ? ending.error
          : { _tag: "WorkflowFailure", ...fields.error };
      yield* reportTry(id, info.key, attempt, error);
    }
    return {
      ...base,
      ...fields,
      ...retryOf(fields, options),
    } satisfies StepWrite;
  });

/** The result of a final row as the code sees it: its value, or its error with the step key. @internal */
export const resultOf = (
  branch: Branch,
  id: StepId,
  row: Row
): Effect.Effect<unknown, WorkflowFailure, ValueStore | Digest.Digest> =>
  Effect.gen(function* () {
    const key = yield* keyOf(id);
    return yield* branch.state.rowResult(row, key);
  });
