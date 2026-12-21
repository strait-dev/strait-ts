/**
 * The messages of workflow protocol 1.0 as Effect Schemas, one for each JSON Schema of
 * `contracts/protocol/workflow/v1/schemas`. A reader ignores a field it does not know. `messages.json` drives
 * `test/workflow/vectors.test.ts` against them.
 *
 * @internal
 */
import { Schema } from "effect";
import { utf8Length, validText } from "./key";
import { Limits } from "./limits";

const has = (value: object, field: string): boolean =>
  Object.hasOwn(value, field);

const noneOf = (value: object, fields: readonly string[]): boolean =>
  fields.every((field) => !has(value, field));

const int = (minimum: number, maximum: number = Limits.maxInteger) =>
  Schema.Number.check(Schema.isInt(), Schema.isBetween({ minimum, maximum }));

const text = (minimum: number, maximum: number) =>
  Schema.String.check(Schema.isBetweenCodePoints(minimum, maximum));

const pattern = (regex: RegExp) => Schema.String.check(Schema.isPattern(regex));

const NameOf = (most: number) =>
  Schema.String.check(
    Schema.makeFilter<string>((value) =>
      validText(value, most)
        ? true
        : `1 to ${most} characters without control characters`
    )
  );

/** Any JSON value. */
const Value = Schema.Unknown;

/** A protocol version, major.minor. */
export const ProtocolVersion = pattern(
  /^(?:0|[1-9][0-9]{0,3})\.(?:0|[1-9][0-9]{0,3})$/u
);
/** An id of Strait: opaque text. */
export const Id = text(1, 128);
/** A step name, a label, a patch id. */
export const Name = NameOf(Limits.nameCharacters);
/** A slug of a job, a pipeline or a workflow. */
export const Slug = NameOf(Limits.nameCharacters);
/** A code version. */
export const CodeVersion = pattern(/^[A-Za-z0-9][A-Za-z0-9._:+/@-]{0,127}$/u);
/** A branch path. Empty outside of parallel parts. */
export const BranchPath = Schema.String.check(
  Schema.isPattern(
    /^(?:[^/:]+:(?:0|[1-9][0-9]*):[^/:]+(?:\/[^/:]+:(?:0|[1-9][0-9]*):[^/:]+)*)?$/u
  ),
  Schema.makeFilter<string>((value) =>
    utf8Length(value) <= Limits.branchPathBytes
      ? true
      : `at most ${Limits.branchPathBytes} bytes`
  )
);
/** The counter of a step name in its branch. Absent means 0. */
export const Counter = int(0, 99_999);
/** A step key: 32 lower case hex digits. */
export const StepKeyText = pattern(/^[0-9a-f]{32}$/u);
/** A SHA-256, lower case hex. */
export const Sha256 = pattern(/^[0-9a-f]{64}$/u);
/** RFC 3339 in UTC, to the millisecond. */
export const Time = pattern(
  /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$/u
);
/** A type of step. */
export const StepType = pattern(/^[a-z][a-z_]{0,31}$/u);

/** A value in object storage. */
export const ValueRef = Schema.Struct({
  key: text(1, 512),
  size: int(1, Limits.valueBytes),
  sha256: Sha256,
});
/** A value in object storage. @internal */
export type ValueRef = typeof ValueRef.Type;

/** An error on the wire. */
export const StepErrorBody = Schema.Struct({
  type: Schema.optionalKey(
    Schema.String.check(
      Schema.isMaxLength(128),
      Schema.isPattern(/^[A-Za-z][A-Za-z0-9_.:-]*$/u)
    )
  ),
  message: Schema.String.check(Schema.isMaxLength(Limits.errorBytes)),
  retry: Schema.optionalKey(Schema.Boolean),
  retry_after_ms: Schema.optionalKey(int(0, Limits.waitMs)),
  data: Schema.optionalKey(Value),
  reason: Schema.optionalKey(
    Schema.Literals([
      "job_error",
      "system_error",
      "crash",
      "non_retryable",
      "unreachable",
      "code_changed",
    ])
  ),
  cut: Schema.optionalKey(Schema.Boolean),
});
/** An error on the wire. @internal */
export type StepErrorBody = typeof StepErrorBody.Type;

/** The run that an invoke started. */
export const ChildRun = Schema.Struct({
  run_id: Id,
  state: Schema.optionalKey(
    Schema.Literals([
      "completed",
      "failed",
      "timed_out",
      "expired",
      "canceled",
      "dead_letter",
    ])
  ),
});

/** A retry policy, as a job has one. */
export const RetryPolicy = Schema.Struct({
  max_attempts: Schema.optionalKey(int(1, 100)),
  backoff: Schema.optionalKey(
    Schema.Literals(["exponential", "fixed", "linear", "custom"])
  ),
  initial_delay_secs: Schema.optionalKey(int(0, 2_592_000)),
  max_delay_secs: Schema.optionalKey(int(0, 2_592_000)),
  delays_secs: Schema.optionalKey(
    Schema.Array(int(1, 2_592_000)).check(Schema.isMaxLength(100))
  ),
  jitter_pct: Schema.optionalKey(int(0, 100)),
  retry_on: Schema.optionalKey(
    Schema.Array(
      Schema.Literals(["job_error", "unreachable", "crash", "system_error"])
    )
  ),
  give_up_after_secs: Schema.optionalKey(int(0, 2_592_000)),
  window_cron: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(255))),
  window_timezone: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(64))
  ),
});
/** A retry policy. @internal */
export type RetryPolicy = typeof RetryPolicy.Type;

const waitAlternatives: ReadonlyArray<(wait: object) => boolean> = [
  (wait) =>
    has(wait, "ms") &&
    noneOf(wait, ["filter", "input", "input_ref", "timeout_ms"]),
  (wait) =>
    has(wait, "until") &&
    noneOf(wait, ["filter", "input", "input_ref", "timeout_ms"]),
  (wait) => has(wait, "event") && noneOf(wait, ["input", "input_ref"]),
  (wait) => has(wait, "invoke") && noneOf(wait, ["filter"]),
];

/** One wait: exactly one of `ms`, `until`, `event` and `invoke`. */
export const WaitBody = Schema.Struct({
  ms: Schema.optionalKey(int(0)),
  until: Schema.optionalKey(Time),
  event: Schema.optionalKey(NameOf(Limits.eventKeyCharacters)),
  filter: Schema.optionalKey(Schema.Record(Schema.String, Value)),
  invoke: Schema.optionalKey(
    Schema.Struct({
      kind: Schema.Literals(["job", "pipeline", "workflow"]),
      slug: Slug,
      version: Schema.optionalKey(text(1, 128)),
    })
  ),
  input: Schema.optionalKey(Value),
  input_ref: Schema.optionalKey(ValueRef),
  timeout_ms: Schema.optionalKey(int(1, Limits.waitMs)),
}).check(
  Schema.makeFilter((wait) => {
    if (has(wait, "input") && has(wait, "input_ref")) {
      return "input and input_ref together";
    }
    const matches = waitAlternatives.filter((alternative) =>
      alternative(wait)
    ).length;
    return matches === 1
      ? true
      : "exactly one of ms, until, event and invoke, with the fields of that wait";
  })
);
/** One wait. @internal */
export type WaitBody = typeof WaitBody.Type;

const stateEnum = Schema.Literals([
  "running",
  "waiting",
  "completed",
  "failed",
]);

type RowShape = typeof RowFields.Type;

/** Each rule gives the message of the broken rule, or `undefined`. */
const firstBroken = <T>(
  rules: readonly ((value: T) => string | undefined)[],
  value: T
): true | string => {
  for (const rule of rules) {
    const broken = rule(value);
    if (broken !== undefined) {
      return broken;
    }
  }
  return true;
};

const when = (broken: boolean, message: string): string | undefined =>
  broken ? message : undefined;

const isEnd = (state: string): boolean =>
  state === "completed" || state === "failed";

const rowRuleList: readonly ((row: RowShape) => string | undefined)[] = [
  (row) =>
    when(
      has(row, "result") && has(row, "result_ref"),
      "result and result_ref together"
    ),
  (row) =>
    when(
      row.state === "running" &&
        !(has(row, "error") && has(row, "retry_in_ms")),
      "a running row has error and retry_in_ms"
    ),
  (row) =>
    when(
      row.state === "failed" && !has(row, "error"),
      "a failed row has an error"
    ),
  (row) =>
    when(
      row.state === "waiting" &&
        !noneOf(row, [
          "result",
          "result_ref",
          "error",
          "decided_by",
          "timed_out",
        ]),
      "a waiting row has no result, error, decided_by or timed_out"
    ),
  (row) =>
    when(
      row.type === "defer" && !(row.state === "completed" && has(row, "order")),
      "a defer row is completed and has an order"
    ),
  (row) =>
    when(
      row.type === "patched" && row.state !== "completed",
      "a patched row is completed"
    ),
  (row) =>
    when(
      row.type === "all" && !(row.state === "failed" && has(row, "decided_by")),
      "an all row is failed and has decided_by"
    ),
  (row) =>
    when(
      row.type === "race" && !(isEnd(row.state) && has(row, "decided_by")),
      "a race row is completed or failed and has decided_by"
    ),
];

const rowRules = (row: RowShape): true | string =>
  firstBroken(rowRuleList, row);

const RowFields = Schema.Struct({
  branch: Schema.optionalKey(BranchPath),
  name: Name,
  counter: Schema.optionalKey(Counter),
  type: StepType,
  state: stateEnum,
  attempt: Schema.optionalKey(int(1, 100)),
  result: Schema.optionalKey(Value),
  result_ref: Schema.optionalKey(ValueRef),
  error: Schema.optionalKey(StepErrorBody),
  retry_in_ms: Schema.optionalKey(int(0, 2_595_600_000)),
  order: Schema.optionalKey(int(1)),
  decided_by: Schema.optionalKey(Name),
  timed_out: Schema.optionalKey(Schema.Literal(true)),
  child: Schema.optionalKey(ChildRun),
});

/** One row of a step journal. */
export const Row = RowFields.check(Schema.makeFilter(rowRules));
/** One row of a step journal. @internal */
export type Row = typeof Row.Type;

/** The row as it is in the journal after a save. */
export const SavedStep = Schema.Struct({
  fresh: Schema.optionalKey(Schema.Boolean),
  state: stateEnum,
  attempt: Schema.optionalKey(int(1, 100)),
  result: Schema.optionalKey(Value),
  result_ref: Schema.optionalKey(ValueRef),
  error: Schema.optionalKey(StepErrorBody),
  retry_in_ms: Schema.optionalKey(int(0, 2_595_600_000)),
  decided_by: Schema.optionalKey(Name),
  timed_out: Schema.optionalKey(Schema.Literal(true)),
  child: Schema.optionalKey(ChildRun),
}).check(
  Schema.makeFilter((saved) => {
    if (has(saved, "result") && has(saved, "result_ref")) {
      return "result and result_ref together";
    }
    if (saved.state === "running" && !has(saved, "retry_in_ms")) {
      return "a running row has retry_in_ms";
    }
    return true;
  })
);
/** The row after a save. @internal */
export type SavedStep = typeof SavedStep.Type;

const ofTypes = (type: string, types: readonly string[]): boolean =>
  types.includes(type);

type StepShape = typeof StepWriteFields.Type;

const waitField: Readonly<Record<string, string>> = {
  sleep: "ms",
  sleep_until: "until",
  wait_for_event: "event",
  invoke: "invoke",
};

const waitRule = (step: StepShape): string | undefined => {
  const { type } = step;
  const field = waitField[type];
  if (field === undefined) {
    return;
  }
  if (step.state !== "waiting" || step.wait === undefined) {
    return `a ${type} step is saved waiting, with its wait`;
  }
  if (!noneOf(step, ["branches", "decided_by", "result", "result_ref"])) {
    return `a ${type} step has no branches, decided_by or result`;
  }
  return when(
    !has(step.wait, field),
    `the wait of a ${type} step has ${field}`
  );
};

const errorRule = (step: StepShape): string | undefined =>
  step.state === "failed"
    ? when(
        !has(step, "error") || has(step, "result") || has(step, "result_ref"),
        "a failed step has an error and no result"
      )
    : when(
        has(step, "error") || has(step, "retry"),
        "only a failed step has an error or a retry policy"
      );

const stepRuleList: readonly ((step: StepShape) => string | undefined)[] = [
  (step) =>
    when(
      has(step, "result") && has(step, "result_ref"),
      "result and result_ref together"
    ),
  errorRule,
  (step) =>
    when(
      ofTypes(step.type, ["run", "cleanup"]) &&
        (step.state === "waiting" ||
          !noneOf(step, ["wait", "branches", "decided_by"])),
      `a ${step.type} step is completed or failed, without a wait`
    ),
  waitRule,
  (step) =>
    when(
      step.type === "select" &&
        (step.state !== "waiting" || !has(step, "branches")),
      "a select is saved waiting, with its branches"
    ),
  (step) =>
    when(
      step.type === "select" &&
        !noneOf(step, ["wait", "decided_by", "result", "result_ref"]),
      "a select has no wait, decided_by or result"
    ),
  (step) =>
    when(
      step.type === "race" &&
        (step.state === "waiting" || !has(step, "decided_by")),
      "a race is completed or failed, with decided_by"
    ),
  (step) =>
    when(
      step.type === "all" &&
        (step.state !== "failed" || !has(step, "decided_by")),
      "an all is saved failed, with decided_by"
    ),
  (step) =>
    when(
      ofTypes(step.type, ["race", "all"]) &&
        !noneOf(step, ["wait", "branches", "retry"]),
      `a ${step.type} has no wait, branches or retry`
    ),
  (step) =>
    when(
      ofTypes(step.type, ["patched", "defer"]) &&
        (step.state !== "completed" ||
          !noneOf(step, [
            "wait",
            "branches",
            "decided_by",
            "result",
            "result_ref",
          ])),
      `a ${step.type} step is completed, with nothing else`
    ),
];

const stepWriteRules = (step: StepShape): true | string =>
  firstBroken(stepRuleList, step);

const StepWriteFields = Schema.Struct({
  branch: Schema.optionalKey(BranchPath),
  name: Name,
  counter: Schema.optionalKey(Counter),
  type: StepType,
  state: Schema.Literals(["completed", "failed", "waiting"]),
  attempt: Schema.optionalKey(int(1, 100)),
  took_ms: Schema.optionalKey(int(0, 86_400_000)),
  result: Schema.optionalKey(Value),
  result_ref: Schema.optionalKey(ValueRef),
  error: Schema.optionalKey(StepErrorBody),
  retry: Schema.optionalKey(RetryPolicy),
  wait: Schema.optionalKey(WaitBody),
  branches: Schema.optionalKey(
    Schema.Record(Name, WaitBody).check(
      Schema.isMinProperties(1),
      Schema.isMaxProperties(200)
    )
  ),
  decided_by: Schema.optionalKey(Name),
});

/** One step of a save. */
export const StepWrite = StepWriteFields.check(
  Schema.makeFilter(stepWriteRules)
);
/** One step of a save. @internal */
export type StepWrite = typeof StepWrite.Type;

/** Save steps: `POST /v2/sdk/runs/{run_id}/steps`. */
export const SaveRequest = Schema.Struct({
  met: Schema.optionalKey(int(0)),
  seen: Schema.optionalKey(int(0)),
  steps: Schema.Array(StepWrite).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(Limits.saveRequestSteps)
  ),
}).check(
  Schema.makeFilter((request) => {
    const waits = request.steps.filter(
      (step) => step.state === "waiting"
    ).length;
    return waits === 0 || waits === request.steps.length
      ? true
      : "waits that open and steps that ended together";
  })
);
/** A save request. @internal */
export type SaveRequest = typeof SaveRequest.Type;

/** The answer to saved steps. */
export const SaveReply = Schema.Struct({
  saved: Schema.Array(SavedStep).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(Limits.saveRequestSteps)
  ),
  resolved: Schema.optionalKey(Schema.Array(Row)),
  seen: Schema.optionalKey(int(0)),
  more: Schema.optionalKey(Schema.Boolean),
  pause: Schema.optionalKey(Schema.Boolean),
});
/** The answer to a save. @internal */
export type SaveReply = typeof SaveReply.Type;

/** A page of a journal: `GET /v2/sdk/runs/{run_id}/steps`. */
export const StepsPage = Schema.Struct({
  steps: Schema.Array(Row),
  next: Schema.optionalKey(StepKeyText),
  seen: Schema.optionalKey(int(0)),
  more: Schema.optionalKey(Schema.Boolean),
});
/** A page of a journal. @internal */
export type StepsPage = typeof StepsPage.Type;

/** The limits of the project of a run. */
export const CallLimits = Schema.Struct({
  inline_bytes: int(1024, Limits.inlineBytesMax),
  steps: int(1),
  branches: int(1),
});

/** A call of a workflow run: Strait to the client. */
export const Call = Schema.Struct({
  protocol: ProtocolVersion,
  run_id: Id,
  workflow: Slug,
  code_version: CodeVersion,
  claim: int(1),
  attempt: int(1),
  idempotency_key: text(1, 128),
  budget_ms: int(1, 86_400_000),
  timeout_ms: int(1, 86_400_000),
  deadline: Schema.optionalKey(Time),
  input: Schema.optionalKey(Value),
  input_ref: Schema.optionalKey(ValueRef),
  journal: Schema.Array(Row).check(Schema.isMaxLength(10_000)),
  steps: int(0),
  next: Schema.optionalKey(StepKeyText),
  seen: Schema.optionalKey(int(0)),
  limits: CallLimits,
  cleanup: Schema.optionalKey(
    Schema.Struct({
      run_id: Id,
      journal: Schema.Array(Row).check(Schema.isMaxLength(10_000)),
      steps: int(1),
      next: Schema.optionalKey(StepKeyText),
    })
  ),
}).check(
  Schema.makeFilter((call) =>
    has(call, "input") && has(call, "input_ref")
      ? "input and input_ref together"
      : true
  )
);
/** A call. @internal */
export type Call = typeof Call.Type;

const outcomeForbids: Record<string, readonly string[]> = {
  completed: ["blocked", "error", "step"],
  failed: ["blocked", "output", "output_ref"],
  waiting: ["error", "step", "output", "output_ref"],
  continue: ["blocked", "error", "step", "output", "output_ref"],
  code_changed: ["blocked", "error", "step", "output", "output_ref"],
  stopped: ["blocked", "error", "step", "output", "output_ref"],
};

const outcomeRequires: Record<string, readonly string[]> = {
  completed: ["met"],
  failed: ["met", "error"],
  waiting: ["met", "blocked"],
  continue: ["met"],
  code_changed: ["message"],
  stopped: ["message"],
};

/** How a call ended. */
export const Outcome = Schema.Struct({
  protocol: ProtocolVersion,
  outcome: Schema.Literals([
    "completed",
    "failed",
    "waiting",
    "continue",
    "code_changed",
    "stopped",
  ]),
  met: Schema.optionalKey(int(0)),
  output: Schema.optionalKey(Value),
  output_ref: Schema.optionalKey(ValueRef),
  blocked: Schema.optionalKey(
    Schema.Array(StepKeyText).check(Schema.isMinLength(1), Schema.isUnique())
  ),
  error: Schema.optionalKey(StepErrorBody),
  step: Schema.optionalKey(StepKeyText),
  message: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(Limits.messageCharacters))
  ),
}).check(
  Schema.makeFilter((outcome) => {
    if (has(outcome, "output") && has(outcome, "output_ref")) {
      return "output and output_ref together";
    }
    const required = outcomeRequires[outcome.outcome] ?? [];
    const forbidden = outcomeForbids[outcome.outcome] ?? [];
    if (!required.every((field) => has(outcome, field))) {
      return `a ${outcome.outcome} outcome has ${required.join(" and ")}`;
    }
    return noneOf(outcome, forbidden)
      ? true
      : `a ${outcome.outcome} outcome has none of ${forbidden.join(", ")}`;
  })
);
/** An outcome. @internal */
export type Outcome = typeof Outcome.Type;

/** The refusals of a call. */
export const RefusalCode = Schema.Literals([
  "invalid_signature",
  "stale_signature",
  "invalid_call",
  "protocol_unsupported",
  "unknown_workflow",
  "duplicate_call",
  "version_gone",
]);

/** The client did not run the call. */
export const Refusal = Schema.Struct({
  protocol: ProtocolVersion,
  refusal: RefusalCode,
  message: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(Limits.messageCharacters))
  ),
  code_version: Schema.optionalKey(CodeVersion),
  minimum_version: Schema.optionalKey(ProtocolVersion),
  maximum_version: Schema.optionalKey(ProtocolVersion),
}).check(
  Schema.makeFilter((refusal) => {
    if (refusal.refusal === "version_gone" && !has(refusal, "code_version")) {
      return "version_gone names the code version that is there";
    }
    if (
      refusal.refusal === "protocol_unsupported" &&
      !(has(refusal, "minimum_version") && has(refusal, "maximum_version"))
    ) {
      return "protocol_unsupported names minimum_version and maximum_version";
    }
    return true;
  })
);
/** A refusal. @internal */
export type Refusal = typeof Refusal.Type;

/** Every answer of Strait that is not 2xx. */
export const ErrorAnswer = Schema.Struct({
  error: Schema.Struct({
    code: pattern(/^[a-z][a-z_]*$/u),
    message: Schema.String,
    field: Schema.optionalKey(Schema.String),
    retry_after_ms: Schema.optionalKey(int(0, 86_400_000)),
    minimum_version: Schema.optionalKey(ProtocolVersion),
    maximum_version: Schema.optionalKey(ProtocolVersion),
    details: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
  request_id: Schema.optionalKey(Schema.String),
});
/** An error answer. @internal */
export type ErrorAnswer = typeof ErrorAnswer.Type;

/** Register workflows and a code version: `POST /v2/workflows/register`. */
export const RegisterRequest = Schema.Struct({
  protocol: ProtocolVersion,
  code_version: CodeVersion,
  sdk: Schema.optionalKey(
    Schema.Struct({
      name: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(64))),
      version: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(64))),
    })
  ),
  url: Schema.String.check(
    Schema.isMaxLength(2048),
    Schema.isPattern(/^https?:\/\//u)
  ),
  signing_secret: Schema.optionalKey(text(32, 4096)),
  activate: Schema.optionalKey(Schema.Boolean),
  workflows: Schema.Array(
    Schema.Struct({
      slug: Slug,
      name: Schema.optionalKey(Name),
      description: Schema.optionalKey(
        Schema.String.check(Schema.isMaxLength(4096))
      ),
      input_schema: Schema.optionalKey(Schema.Record(Schema.String, Value)),
      retry: Schema.optionalKey(RetryPolicy),
      budget_ms: Schema.optionalKey(int(1000, 86_400_000)),
      timeout_ms: Schema.optionalKey(int(1000, 86_400_000)),
      run_timeout_ms: Schema.optionalKey(int(1000, Limits.waitMs)),
    })
  ).check(Schema.isMinLength(1), Schema.isMaxLength(100)),
});

/** The answer to a registration. */
export const RegisterReply = Schema.Struct({
  protocol: ProtocolVersion,
  notice: Schema.optionalKey(Schema.String),
  signing_secret: Schema.optionalKey(Schema.String),
  workflows: Schema.Array(
    Schema.Struct({
      slug: Slug,
      workflow_id: Id,
      status: Schema.Literals(["created", "unchanged"]),
      current: Schema.Boolean,
    })
  ),
});
