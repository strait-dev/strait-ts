/**
 * The retrace of one run: the workflow engine runs new code over the saved steps of the run and starts no step. The
 * ports it gets here send nothing: a save is answered on the spot, and an upload stays in memory.
 *
 * @module
 */
import { Clock, Effect } from "effect";
import type { Digest } from "effect/crypto";
import type { FailureReportsService } from "../log/failures";
import { FailureReports } from "../log/failures";
import { errorBodyOf } from "../workflow/core/branch";
import type { Retraced, WorkflowCode } from "../workflow/core/call";
import { retraceCall } from "../workflow/core/call";
import type { NewStep } from "../workflow/core/state";
import { rowId } from "../workflow/core/state";
import { isWorkflowFailure } from "../workflow/errors";
import { LinkError } from "../workflow/ports/link-error";
import { RunLink } from "../workflow/ports/run-link";
import { Telemetry } from "../workflow/ports/telemetry";
import { ValueStore } from "../workflow/ports/value-store";
import { ErrorType } from "../workflow/protocol/errors";
import type { StepId } from "../workflow/protocol/key";
import { idString, stepKey } from "../workflow/protocol/key";
import { Limits, PROTOCOL_VERSION } from "../workflow/protocol/limits";
import type { Call, Row, ValueRef } from "../workflow/protocol/wire";
import type { NotCheckedReason, RunVerdict } from "./types";

/** The most branches of a group when the project sets no limit of its own. */
const DEFAULT_BRANCHES = 200;
/** The longest budget of a call: the retrace ends by its timeout. */
const BUDGET_MS = 86_400_000;
const NAMED_STEPS = 3;

/** One run to retrace. */
export interface RunToRetrace {
  /** The limit of branches of the project, when it could be read. */
  readonly branchLimit: number | undefined;
  /** For a cleanup run: the run that ended, whose journal `journal` is. */
  readonly cleanupOf?: string | undefined;
  readonly code: WorkflowCode;
  /** Reads the bytes of a large value of the run. */
  readonly download: (ref: ValueRef) => Effect.Effect<Uint8Array, LinkError>;
  readonly idempotencyKey: string;
  readonly input?: unknown;
  readonly inputRef?: ValueRef | undefined;
  readonly journal: readonly Row[];
  readonly runId: string;
  readonly slug: string;
  readonly timeoutMs: number;
}

/** A run that could not be checked. */
export const notChecked = (
  reason: NotCheckedReason,
  message: string
): RunVerdict => ({ result: "not_checked", reason, message });

/** What the ports saw during a retrace. */
interface Seen {
  /** The new code reached the save of a step, which only the end of a group does here. */
  decision: boolean;
  /** The error that ended the function. */
  error: unknown;
  readonly read: Set<string>;
}

const callOf = (run: RunToRetrace, branches: number): Call => ({
  protocol: PROTOCOL_VERSION,
  run_id: run.runId,
  workflow: run.slug,
  code_version: "retrace",
  claim: 1,
  attempt: 1,
  idempotency_key: run.idempotencyKey,
  budget_ms: BUDGET_MS,
  timeout_ms: run.timeoutMs,
  ...(run.inputRef === undefined
    ? { input: run.input }
    : { input_ref: run.inputRef }),
  journal: run.cleanupOf === undefined ? run.journal : [],
  steps: run.cleanupOf === undefined ? run.journal.length : 0,
  limits: {
    inline_bytes: Limits.inlineBytesMax,
    steps: Number.MAX_SAFE_INTEGER,
    branches,
  },
  ...(run.cleanupOf === undefined
    ? {}
    : {
        cleanup: {
          run_id: run.cleanupOf,
          journal: run.journal,
          steps: run.journal.length,
        },
      }),
});

/** What a retrace tells of the errors of the code: nothing. */
const silent: FailureReportsService = {
  callEnded: () => undefined,
  callFailed: () => undefined,
  input: () => undefined,
  stepFailed: () => undefined,
  textOf: () => "",
};

const noAnswer = LinkError.make({ message: "a retrace reads one journal" });

/** The ports of a retrace. None of them reaches a network, but for the reads of `download`. */
const withPorts =
  (run: RunToRetrace, seen: Seen) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(RunLink, {
        // The call ends here: whether the group is decided so is for the real run to save.
        save: () =>
          Effect.sync(() => {
            seen.decision = true;
            return { status: 409, body: '{"error":{"code":"run_ended"}}' };
          }),
        steps: () => Effect.fail(noAnswer),
      }),
      Effect.provideService(ValueStore, {
        upload: (value) =>
          Effect.succeed({
            key: "retrace",
            size: value.length,
            sha256: "0".repeat(64),
          }),
        download: (ref) => {
          seen.read.add(ref.key);
          return run.download(ref);
        },
      }),
      Effect.provideService(Telemetry, {
        emit: (event) =>
          event.kind === "step_ran"
            ? Effect.die(new Error("a retrace started a step"))
            : Effect.void,
      }),
      Effect.provideService(FailureReports, silent)
    );

/** A step as a sentence names it. */
const placeOf = ({ branch, counter, name }: StepId): string =>
  `"${name}"${counter === 0 ? "" : ` (number ${counter + 1} of that name)`}${branch === "" ? "" : ` in the branch "${branch}"`}`;

const listOf = (steps: readonly NewStep[]): string => {
  const named = steps
    .slice(0, NAMED_STEPS)
    .map(({ id, type }) => `${type} ${placeOf(id)}`)
    .join(", ");
  const more = steps.length - NAMED_STEPS;
  return more > 0 ? `${named} and ${more} more` : named;
};

const namesOf = (steps: readonly NewStep[]): readonly string[] => [
  ...new Set(steps.map(({ id }) => id.name)),
];

/** The verdict of saved steps the code does not reach. `unmet` has at least one. */
const notMet = (
  unmet: readonly NewStep[],
  instead: readonly NewStep[],
  isEnded: (step: NewStep) => boolean,
  ending = ""
): RunVerdict => {
  const step = unmet.find(isEnded) ?? unmet[0];
  const fresh =
    instead.length === 0
      ? ""
      : ` New steps it reaches in their place: ${listOf(instead)}.`;
  return {
    result: "breaks",
    mismatch: "step_not_met",
    step: step?.id.name ?? "",
    unmetSteps: namesOf(unmet),
    newSteps: namesOf(instead),
    message: `The code does not reach saved steps of the run: ${listOf(unmet)}.${fresh}${ending}`,
  };
};

/** The saved step an error is about, or `undefined`. */
const stepOf = Effect.fn("stepOf")(function* (
  rows: Iterable<Row>,
  error: unknown
) {
  const key = isWorkflowFailure(error) ? error.step : undefined;
  if (key === undefined) {
    return;
  }
  for (const row of rows) {
    if ((yield* stepKey(rowId(row))) === key) {
      return row;
    }
  }
});

/** The type of an error of the code. Its message may hold a value of the run, so nobody gets it. */
const typeOf = (error: unknown): Effect.Effect<string | null> =>
  errorBodyOf(error).pipe(
    Effect.map(({ type }) => type ?? null),
    Effect.provideService(FailureReports, silent)
  );

const errorText = (code: string | null): string =>
  code === null ? "an error that has no type" : `the error ${code}`;

const runFails = Effect.fn("runFails")(function* (
  { outcome, state }: Retraced,
  seen: Seen
) {
  const about = yield* stepOf(state.rows.values(), seen.error);
  const last = state.rows.get([...state.met].at(-1) ?? "");
  const code = outcome.error?.type ?? null;
  const step = about ?? last;
  const place = () => {
    if (step === undefined) {
      return "before its first saved step";
    }
    return `${about === undefined ? "after" : "at"} the step ${placeOf(rowId(step))}`;
  };
  return {
    result: "breaks",
    mismatch: "run_fails",
    step: step?.name ?? null,
    code,
    message: `The code ends the run with ${errorText(code)}, ${place()}.`,
  } satisfies RunVerdict;
});

const timedOut = (run: RunToRetrace): RunVerdict =>
  notChecked(
    "timed_out",
    `The code did not end or reach a new step in ${run.timeoutMs} ms.`
  );

/** What a cleanup needs: its code must still reach every `defer` of the run that ended. */
const cleanupVerdict = (run: RunToRetrace, { state }: Retraced): RunVerdict => {
  const registered = new Set(state.defers.map(({ id }) => idString(id)));
  const lost = run.journal
    .filter(
      (row) => row.type === "defer" && !registered.has(idString(rowId(row)))
    )
    .map((row) => ({ id: rowId(row), type: row.type }));
  return lost.length === 0
    ? {
        result: "ok",
        message: "The code reaches every cleanup of the run that ended.",
      }
    : notMet(lost, [], () => true);
};

const verdictOf = Effect.fn("verdictOf")(function* (
  run: RunToRetrace,
  retraced: Retraced,
  seen: Seen
) {
  const { outcome, state } = retraced;
  // First: code may catch the error of a value and go on another way than the real run.
  if ([...seen.read].some((key) => !state.values.has(key))) {
    return notChecked(
      "unreadable",
      "A large value of the run could not be read, or does not have the size and hash of its reference."
    );
  }
  const { mismatch } = state;
  if (mismatch !== undefined && "row" in mismatch) {
    const { row, type } = mismatch;
    return {
      result: "breaks",
      mismatch: "step_type_changed",
      step: row.name,
      savedType: row.type,
      codeType: type,
      message: `The step ${placeOf(rowId(row))} is saved as ${row.type} and is ${type} in the code.`,
    } satisfies RunVerdict;
  }
  if (mismatch !== undefined) {
    return notMet(
      mismatch.unmet,
      mismatch.instead.map(({ step }) => step),
      ({ id }) => {
        const saved = state.rows.get(idString(id))?.state;
        return saved === "completed" || saved === "failed";
      },
      seen.error === undefined
        ? ""
        : ` It ended with ${errorText(yield* typeOf(seen.error))} before them.`
    );
  }
  if (outcome.outcome === "stopped" && !seen.decision) {
    return timedOut(run);
  }
  if (run.cleanupOf !== undefined) {
    return cleanupVerdict(run, retraced);
  }
  if (outcome.outcome === "failed") {
    return yield* runFails(retraced, seen);
  }
  return state.decided && state.met.size === state.journalSize
    ? ({
        result: "ok",
        message: `The code reaches all ${state.journalSize} saved steps of the run.`,
      } satisfies RunVerdict)
    : notChecked(
        "not_compared",
        "The code ended before its steps were compared with the saved ones."
      );
});

const retraceWith = Effect.fn("retraceWith")(function* (
  run: RunToRetrace,
  branches: number
) {
  const seen: Seen = { decision: false, error: undefined, read: new Set() };
  const received = yield* Clock.currentTimeMillis;
  const retraced = yield* retraceCall(
    callOf(run, branches),
    (input, root) =>
      run.code(input, root).pipe(
        Effect.tapError((error) =>
          Effect.sync(() => {
            seen.error = error;
          })
        )
      ),
    received
  ).pipe(withPorts(run, seen));
  return yield* verdictOf(run, retraced, seen);
});

/** Runs the code of a workflow over the saved steps of a run and says whether it fits. It starts no step. */
export const retrace: (
  run: RunToRetrace
) => Effect.Effect<RunVerdict, never, Digest.Digest> = Effect.fn("retrace")(
  function* (run: RunToRetrace) {
    const verdict = yield* retraceWith(
      run,
      run.branchLimit ?? DEFAULT_BRANCHES
    );
    if (
      run.branchLimit !== undefined ||
      verdict.result !== "breaks" ||
      verdict.mismatch !== "run_fails" ||
      verdict.code !== ErrorType.invalidStep
    ) {
      return verdict;
    }
    const wider = yield* retraceWith(run, Limits.branchesMax);
    return wider.result === "ok"
      ? notChecked(
          "branch_limit",
          `A group of the code has more than ${DEFAULT_BRANCHES} branches, and the limit of the project could not be read: use a key with projects:read.`
        )
      : wider;
  }
);
