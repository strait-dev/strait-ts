/**
 * The log entry of a failed attempt: one for each attempt of a job, a workflow call, a step or a tool that failed, on a
 * worker and in `serve()`.
 *
 * @module
 */
import { Context } from "effect";
import type { Log, LogEntry } from "./logger";
import { cutSecrets, cutValues } from "./secrets";
import { readThrown, thrownText } from "./thrown";

/** The call an attempt belongs to, and what of it must not be printed. */
export interface AttemptOf {
  readonly attempt: number;
  /** The headers of the call, whose values are cut out of the message. */
  readonly headers?: unknown;
  /** The input of the call, whose values are cut out of the message. */
  readonly input?: unknown;
  readonly kind: "job" | "tool" | "workflow";
  readonly runId: string;
  /** Secrets of this call: its run token and the secrets of the job. */
  readonly secrets: readonly string[];
  readonly slug: string;
}

/** How an attempt failed. */
export interface AttemptFailure {
  /** The code of the entry, before the one of the error. */
  readonly code?: string | undefined;
  /** What was thrown, or the failure the SDK made. */
  readonly error: unknown;
  /** What to print in place of the message and stack of the error: a sentence of the SDK, which holds no value. */
  readonly message?: string | undefined;
  readonly step?: string | undefined;
  readonly stepAttempt?: number | undefined;
}

/** The code of a failure that has none. */
export const JOB_FAILED = "strait.job_failed";

/** Cuts the values of the input and of the headers of a call out of a text. */
const cutCall = (call: AttemptOf, text: string): string =>
  cutValues(cutValues(text, call.input, "[input]"), call.headers, "[header]");

const OVER: ReadonlySet<string> = new Set(["claim_lost", "run_ended", "gone"]);

/** Logs one failed attempt. */
export const logFailure = (
  log: Log,
  call: AttemptOf,
  failure: AttemptFailure
): void => {
  const thrown = readThrown(failure.error);
  const read =
    failure.message === undefined
      ? thrown
      : { ...thrown, message: failure.message, stack: "" };
  const code = failure.code ?? read.code ?? JOB_FAILED;
  const cut = (text: string): string => cutCall(call, text);
  const what =
    failure.step === undefined
      ? `The ${call.kind} "${call.slug}" failed`
      : `The step "${failure.step}" of the workflow "${call.slug}" failed`;
  const entry: LogEntry = {
    // Its run went to another attempt or ended: nothing is wrong with the code.
    level: OVER.has(code) ? "warn" : "error",
    event: "attempt_failed",
    message: read.message,
    runId: call.runId,
    slug: call.slug,
    attempt: call.attempt,
    step: failure.step,
    stepAttempt: failure.stepAttempt,
    code,
    stack: read.stack,
  };
  // The known secrets go first: a value of the input may be a part of one, and would hide the rest of it.
  log(entry, { lead: `${what}: `, secrets: call.secrets, cut });
};

/** How a workflow call ended, as much of it as a report needs. */
export interface EndedCall {
  readonly error?:
    | { readonly message?: string; readonly type?: string }
    | undefined;
  readonly message?: string | undefined;
  readonly outcome?: string | undefined;
}

/** What the workflow core tells of a call while it runs it. */
export interface FailureReportsService {
  /** The call ended. A failure nobody reported before is reported from its outcome. */
  readonly callEnded: (outcome: EndedCall) => void;
  /** The function of the workflow failed; `step` is the key of the step whose saved error it is. */
  readonly callFailed: (failure: {
    readonly error: unknown;
    readonly step?: string | undefined;
    readonly stepName?: string | undefined;
  }) => void;
  /** The input of the run, once it was read. */
  readonly input: (input: unknown) => void;
  /** A try of a step failed. */
  readonly stepFailed: (failure: {
    readonly attempt: number;
    readonly error: unknown;
    readonly key: string;
    readonly name: string;
  }) => void;
  /** What Strait gets for a thrown value that is no `Error`: the value as text, without the known secrets. */
  readonly textOf: (thrown: unknown) => string;
}

/** Where the workflow core reports what failed; by default nowhere. */
export const FailureReports: Context.Reference<FailureReportsService> =
  Context.Reference<FailureReportsService>("@strait/ts/log/FailureReports", {
    defaultValue: () => ({
      callEnded: () => undefined,
      callFailed: () => undefined,
      input: () => undefined,
      stepFailed: () => undefined,
      textOf: (thrown) => cutSecrets(thrownText(thrown), []),
    }),
  });

/** The code of the entry of a call that ended early: its timeout, its deadline, or a save Strait refused. */
export const CALL_STOPPED = "strait.call_stopped";

// The run was canceled, or its attempt is over: nothing failed.
const NO_FAILURE =
  /^(?:the call was canceled|Strait refused the save: (?:claim_lost|run_ended)\b)/u;

/** The reports of a workflow call, and what of the call must not be in any other text about it. */
export interface WorkflowReports extends FailureReportsService {
  /** The call failed with this error; it is reported when nothing was, as for a call that never reached the core. */
  readonly callRefused: (error: {
    readonly message?: string;
    readonly type?: string;
  }) => void;
  /** Cuts the values of the input out of a text. */
  readonly cut: (text: string) => string;
}

/**
 * The reports of one workflow call, logged. A step that failed and ended the call is one entry, not two: the entry of
 * the step has the stack.
 */
export const workflowReports = (
  log: Log,
  call: AttemptOf & { readonly slugOf?: () => string },
  knownSecrets: () => Iterable<string>
): WorkflowReports => {
  const steps = new Set<string>();
  let { input } = call;
  let failed = false;
  const report = (failure: AttemptFailure) => {
    const slug = call.slugOf?.() ?? call.slug;
    logFailure(log, { ...call, slug, input }, failure);
  };
  const refused = (error: EndedCall["error"]) => {
    if (!failed) {
      failed = true;
      report({ error: { _tag: "WorkflowFailure", ...error } });
    }
  };
  return {
    callRefused: refused,
    cut: (text) => cutCall({ ...call, input }, text),
    input: (value) => {
      input = value;
    },
    stepFailed: ({ name, key, attempt, error }) => {
      steps.add(key);
      report({ error, step: name, stepAttempt: attempt });
    },
    textOf: (thrown) =>
      cutSecrets(thrownText(thrown), [...call.secrets, ...knownSecrets()]),
    callFailed: ({ error, step, stepName }) => {
      failed = true;
      if (step === undefined || !steps.has(step)) {
        report({ error, step: stepName });
      }
    },
    callEnded: ({ outcome, error, message = "" }) => {
      if (outcome === "failed") {
        refused(error);
      } else if (outcome === "code_changed") {
        report({ error: message, code: "strait.code_changed" });
      } else if (outcome === "stopped" && !NO_FAILURE.test(message)) {
        report({ error: message, code: CALL_STOPPED });
      }
    },
  };
};
