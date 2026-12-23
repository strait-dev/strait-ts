import {
  Clock,
  DateTime,
  Deferred,
  Effect,
  Fiber,
  Option,
  Result,
} from "effect";
import type { Digest } from "effect/crypto";
import { FailureReports } from "../../log/failures";
import { clientError, isWorkflowFailure } from "../errors";
import { Telemetry } from "../ports/telemetry";
import { ErrorType } from "../protocol/errors";
import { stepKey } from "../protocol/key";
import { PROTOCOL_VERSION } from "../protocol/limits";
import type { Call, Outcome } from "../protocol/wire";
import type { CodeFailure, CoreServices, Ending } from "./branch";
import { Branch, errorBodyOf, jsonOf, runCode, runStep } from "./branch";
import type { Control } from "./control";
import { isControl } from "./control";
import { Saver } from "./saver";
import { CallState, rowId, stopped } from "./state";

/**
 * The code of a workflow as the core runs it: given the input of the run and the root branch, an effect of the
 * customer code. The API flavors make one from the function of a workflow.
 *
 * @internal
 */
export type WorkflowCode = (
  input: unknown,
  root: Branch
) => Effect.Effect<unknown, CodeFailure, CoreServices>;

/**
 * Runs one call of a workflow run and returns its outcome. It always ends with one outcome and never fails: the
 * errors of the customer code, of Strait and of the client each have their outcome. `received` is when the call came,
 * in milliseconds of the Clock: the budget and the timeout count from it.
 *
 * @internal
 */
export const executeCall = (
  call: Call,
  code: WorkflowCode,
  received: number
): Effect.Effect<Outcome, never, CoreServices> =>
  Effect.gen(function* () {
    const state = new CallState(call, received);
    const saver = new Saver(state);
    const telemetry = yield* Telemetry;
    const outcome = yield* runCall(state, saver, code);
    (yield* FailureReports).callEnded(outcome);
    yield* telemetry.emit({
      kind: "call_ended",
      outcome: outcome.outcome,
      met: outcome.met,
    });
    return outcome;
  }).pipe(
    Effect.withSpan("strait.workflow.call", {
      attributes: { "strait.run_id": call.run_id },
    })
  );

/** A retrace of a run: how the call ended, and its state then. @internal */
export interface Retraced {
  readonly outcome: Outcome;
  readonly state: CallState;
}

/**
 * Runs the code of a workflow over the saved steps of a run, as {@link executeCall} does, and starts no new step: the
 * call is paused from its start, so the first step without a saved result ends it. The journal is compared as in every
 * call.
 *
 * @internal
 */
export const retraceCall = (
  call: Call,
  code: WorkflowCode,
  received: number
): Effect.Effect<Retraced, never, CoreServices> =>
  Effect.gen(function* () {
    const state = new CallState(call, received);
    state.pause = true;
    const outcome = yield* runCall(state, new Saver(state), code);
    return { outcome, state };
  });

const runCall = (
  state: CallState,
  saver: Saver,
  code: WorkflowCode
): Effect.Effect<Outcome, never, CoreServices> =>
  Effect.gen(function* () {
    const { call } = state;
    if (call.cleanup === undefined) {
      const loaded = yield* state
        .loadJournal(call.journal, call.next, undefined)
        .pipe(Effect.result);
      if (Result.isFailure(loaded)) {
        return stopped("the journal of the run could not be read");
      }
    }
    let input: unknown = call.input;
    if (call.input_ref !== undefined) {
      const read = yield* state.readValue(call.input_ref).pipe(Effect.result);
      if (Result.isFailure(read)) {
        return failed(
          0,
          yield* errorBodyOf(
            clientError(
              ErrorType.valueUnavailable,
              "The input of the run could not be read."
            )
          )
        );
      }
      input = read.success;
    }
    (yield* FailureReports).input(input);
    const timer = yield* Effect.forkDetach(endTimer(state));
    const outcome = yield* (
      call.cleanup === undefined
        ? runRoot(state, saver, code, input)
        : runCleanup(state, saver, code, input)
    ).pipe(
      Effect.onInterrupt(() =>
        Effect.sync(() => {
          state.endWith(stopped("the call was canceled"));
          for (const fiber of state.fibers) {
            fiber.interruptUnsafe();
          }
          timer.interruptUnsafe();
        })
      )
    );
    yield* Fiber.interrupt(timer);
    return outcome;
  });

/** When the call must stop: at its timeout, or at the deadline of the run when that comes first. */
const endTimer = (state: CallState): Effect.Effect<void> =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const deadline = Option.getOrUndefined(
      Option.map(
        DateTime.make(state.call.deadline ?? ""),
        DateTime.toEpochMillis
      )
    );
    const byDeadline =
      state.call.deadline !== undefined &&
      deadline !== undefined &&
      deadline < state.timeoutEnd;
    const end =
      byDeadline && deadline !== undefined ? deadline : state.timeoutEnd;
    yield* Effect.sleep(Math.max(end - now, 0));
    state.endWith(
      stopped(
        byDeadline
          ? "the run reached its deadline"
          : "the call reached its timeout"
      )
    );
  });

/** Runs the function of the workflow on the root branch, and turns its end into the outcome. */
const runRoot = (
  state: CallState,
  saver: Saver,
  code: WorkflowCode,
  input: unknown
): Effect.Effect<Outcome, never, CoreServices> =>
  Effect.gen(function* () {
    const ending = yield* walk(state, saver, code, input);
    return yield* outcomeOf(state, ending);
  });

/** Runs the function on a new root branch until it ends or the call ends, then waits for every branch. */
const walk = (
  state: CallState,
  saver: Saver,
  code: WorkflowCode,
  input: unknown
): Effect.Effect<Ending | undefined, never, CoreServices> =>
  Effect.gen(function* () {
    const root = new Branch(state, saver, "", []);
    state.setWorking(root);
    const rootFiber = yield* state.fork(
      runCode(
        root,
        code(input, root).pipe(
          Effect.tap(() => Effect.sync(() => state.codeReturned()))
        )
      )
    );
    const ending = yield* Effect.raceFirst(
      Fiber.join(rootFiber),
      Deferred.await(state.endSignal).pipe(
        Effect.as<Ending | undefined>(undefined)
      )
    );
    root.ended = true;
    state.setIdle(root);
    yield* finishFibers(state);
    return ending;
  });

/**
 * A cleanup call. It walks the function over the journal of the ended run, which runs nothing and stops at the first
 * step without a row: so it finds the cleanups. Then it runs them from the highest order down, each saved as a step
 * of type `cleanup` with the key of its defer row. A cleanup that fails does not stop the next one.
 */
const runCleanup = (
  state: CallState,
  saver: Saver,
  code: WorkflowCode,
  input: unknown
): Effect.Effect<Outcome, never, CoreServices> =>
  Effect.gen(function* () {
    const parent = state.call.cleanup;
    if (parent === undefined) {
      return stopped("the call is not a cleanup call");
    }
    state.cleanupRun = true;
    const loaded = yield* state
      .loadJournal(parent.journal, parent.next, "parent")
      .pipe(Effect.result);
    if (Result.isFailure(loaded)) {
      return stopped("the journal of the ended run could not be read");
    }
    yield* walk(state, saver, code, input);
    if (state.end !== undefined) {
      return state.end;
    }
    const defers = [...state.defers].sort((a, b) => b.order - a.order);
    state.endCleanupWalk();
    const own = yield* state
      .loadJournal(state.call.journal, state.call.next, undefined)
      .pipe(Effect.result);
    if (Result.isFailure(own)) {
      return stopped("the journal of the cleanup run could not be read");
    }
    const root = new Branch(state, saver, "", []);
    state.setWorking(root);
    const runAll = Effect.gen(function* () {
      let failures = 0;
      for (const deferral of defers) {
        const ran = yield* runStep(
          root,
          deferral.id,
          "cleanup",
          deferral.code,
          {}
        ).pipe(Effect.result);
        if (Result.isFailure(ran)) {
          if (isControl(ran.failure)) {
            return { failures, control: ran.failure };
          }
          failures += 1;
        } else if (ran.success.state === "failed") {
          failures += 1;
        }
      }
      return { failures, control: undefined as Control | undefined };
    });
    const ranFiber = yield* state.fork(runAll);
    const ran = yield* Effect.raceFirst(
      Fiber.join(ranFiber),
      Deferred.await(state.endSignal).pipe(Effect.as(undefined))
    );
    state.setIdle(root);
    yield* finishFibers(state);
    const met = state.met.size;
    const end = endOf(state);
    if (end !== undefined) {
      return { ...end, met };
    }
    if (ran === undefined || state.halted || state.pause) {
      return yield* state.pausedOutcome(met);
    }
    if (ran.control !== undefined) {
      return yield* state.pausedOutcome(met);
    }
    if (ran.failures > 0) {
      const error = yield* errorBodyOf(
        clientError(
          ErrorType.cleanupFailed,
          `${ran.failures} cleanups failed: each used up its tries. The errors are on their cleanup steps.`
        )
      );
      return failed(met, error);
    }
    return {
      protocol: PROTOCOL_VERSION,
      outcome: "completed",
      met,
    } satisfies Outcome;
  });

/** The outcome of the call so far, read again after the call may have ended. */
const endOf = (state: CallState): Outcome | undefined => state.end;

/**
 * Waits for every fiber of the call, so that no save is in flight when the call answers. After the end of the call
 * they are stopped first.
 */
const finishFibers = (state: CallState): Effect.Effect<void> =>
  Effect.gen(function* () {
    while (state.fibers.size > 0) {
      const fibers = [...state.fibers];
      if (state.end !== undefined) {
        for (const fiber of fibers) {
          fiber.interruptUnsafe();
        }
      }
      yield* Fiber.awaitAll(fibers);
      for (const fiber of fibers) {
        state.fibers.delete(fiber);
      }
    }
  });

const failed = (
  met: number,
  error: Outcome["error"] & object,
  step?: string
): Outcome => ({
  protocol: PROTOCOL_VERSION,
  outcome: "failed",
  met,
  error,
  ...(step === undefined ? {} : { step }),
});

/**
 * The key of the failed step whose saved error ended the function. An error about a step that did not fail, such as a
 * saved result its schema refuses, names no failed step: Strait would look for a failed row and find none.
 */
const failedStepOf = (
  state: CallState,
  error: unknown
): Effect.Effect<string | undefined, never, Digest.Digest> =>
  Effect.gen(function* () {
    const step = isWorkflowFailure(error) ? error.step : undefined;
    if (step === undefined) {
      return;
    }
    for (const row of state.rows.values()) {
      if (row.state === "failed" && (yield* stepKey(rowId(row))) === step) {
        return step;
      }
    }
  });

/** The name of the failed step with a key, for the log. */
const nameOf = (state: CallState, key: string) =>
  Effect.gen(function* () {
    for (const row of state.rows.values()) {
      if (row.state === "failed" && (yield* stepKey(rowId(row))) === key) {
        return row.name;
      }
    }
  });

/** Tells the log that the function failed, and with the error of which step. */
const reportFailure = (
  state: CallState,
  error: unknown,
  step: string | undefined
) =>
  Effect.gen(function* () {
    const stepName =
      step === undefined ? undefined : yield* nameOf(state, step);
    (yield* FailureReports).callFailed({ error, step, stepName });
  });

/** Turns the end of the function into the outcome of the call. */
const outcomeOf = (
  state: CallState,
  ending: Ending | undefined
): Effect.Effect<Outcome, never, CoreServices> =>
  Effect.gen(function* () {
    const met = state.met.size;
    if (state.end !== undefined) {
      return { ...state.end, met };
    }
    if (ending === undefined || ending._tag === "Control") {
      const kind = ending?.control.kind;
      if (state.quiet || kind === "suspend" || kind === "halt") {
        return yield* state.pausedOutcome(met);
      }
      const error = clientError(
        ErrorType.protocolError,
        `the client stopped the function for the reason ${kind}`
      );
      const body = yield* errorBodyOf(error);
      return failed(met, body);
    }
    if (ending._tag === "Error") {
      const { error } = ending;
      const body = yield* errorBodyOf(error);
      const step = yield* failedStepOf(state, error);
      yield* reportFailure(state, error, step);
      return failed(met, body, step);
    }
    const lost = state.notAwaitedError();
    if (lost !== undefined) {
      yield* reportFailure(state, lost, undefined);
      return failed(met, yield* errorBodyOf(lost));
    }
    const output = yield* jsonOf(
      "The output of the workflow",
      ending.value
    ).pipe(
      Effect.flatMap((json) => state.storeValue(json)),
      Effect.result
    );
    if (Result.isFailure(output)) {
      return failed(met, yield* errorBodyOf(output.failure));
    }
    const value = output.success;
    return {
      protocol: PROTOCOL_VERSION,
      outcome: "completed",
      met,
      ...(value._tag === "Inline" ? { output: value.value } : {}),
      ...(value._tag === "Ref" ? { output_ref: value.ref } : {}),
    } satisfies Outcome;
  });
