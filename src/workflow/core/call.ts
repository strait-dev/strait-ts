import { Clock, Deferred, Effect, Fiber, Result } from "effect";
import { clientError, isWorkflowFailure } from "../errors";
import { Telemetry } from "../ports/telemetry";
import { ErrorType } from "../protocol/errors";
import { PROTOCOL_VERSION } from "../protocol/limits";
import type { Call, Outcome } from "../protocol/wire";
import type { CodeFailure, CoreServices, Ending } from "./branch";
import { Branch, errorBodyOf, jsonOf, runCode } from "./branch";
import { Saver } from "./saver";
import { CallState, stopped } from "./state";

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

const runCall = (
  state: CallState,
  saver: Saver,
  code: WorkflowCode
): Effect.Effect<Outcome, never, CoreServices> =>
  Effect.gen(function* () {
    const { call } = state;
    const loaded = yield* state
      .loadJournal(call.journal, call.next, undefined)
      .pipe(Effect.result);
    if (Result.isFailure(loaded)) {
      return stopped("the journal of the run could not be read");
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
    const root = new Branch(state, saver, "", []);
    state.setWorking(root);
    const now = yield* Clock.currentTimeMillis;
    const timer = yield* Effect.forkDetach(
      Effect.sleep(Math.max(state.timeoutEnd - now, 0)).pipe(
        Effect.andThen(
          Effect.sync(() =>
            state.endWith(stopped("the call reached its timeout"))
          )
        )
      )
    );
    const rootFiber = yield* state.fork(runCode(root, code(input, root)));
    const ending = yield* Effect.raceFirst(
      Fiber.join(rootFiber),
      Deferred.await(state.endSignal).pipe(
        Effect.as<Ending | undefined>(undefined)
      )
    );
    state.setIdle(root);
    yield* finishFibers(state);
    yield* Fiber.interrupt(timer);
    return yield* outcomeOf(state, ending);
  });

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
      return failed(met, yield* errorBodyOf(error));
    }
    if (ending._tag === "Error") {
      const { error } = ending;
      const step = isWorkflowFailure(error) ? error.step : undefined;
      return failed(met, yield* errorBodyOf(error), step);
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
