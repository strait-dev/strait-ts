/**
 * The stream intake: the workflow calls of a worker. The gateway sends a call in a `task_assignment` with its
 * `workflow_call`; this module reads it as the call of protocol 1.0 that the HTTP intake reads, runs it with the same
 * core, and answers with the outcome. A save goes on the stream as a `step_save` and its answer is the
 * `step_save_reply`; the pages of the journal and the values go to the Strait API with the run token of the assignment.
 *
 * @module
 */
import type { MessageInitShape } from "@bufbuild/protobuf";
import { create } from "@bufbuild/protobuf";
import { timestampFromMs, timestampMs } from "@bufbuild/protobuf/wkt";
import {
  Clock,
  Context,
  Data,
  DateTime,
  Effect,
  Layer,
  Redacted,
  Result,
  Schema,
} from "effect";
import type { Digest } from "effect/crypto";
import { Hex } from "effect/encoding";
import type { HttpClient } from "effect/http";
import type { WorkflowSettingsBody } from "../../definition/settings";
import type {
  JournalStep,
  SavedStep,
  StepError,
  StepErrorSchema,
  StepSaveReply,
  StepWaitSchema,
  StepWriteSchema,
  TaskAssignment,
  ValueRef,
  WorkflowCall,
  WorkflowRegistered,
} from "../../worker/_generated/worker/v1/worker_pb";
import { ValueRefSchema } from "../../worker/_generated/worker/v1/worker_pb";
import type {
  StepSaveInit,
  WorkflowAnswer,
  WorkflowCallScope,
} from "../../worker/workflow";
import { WorkflowCalls } from "../../worker/workflow";
import { httpRunLink } from "../adapters/http-link";
import type { WorkflowCode } from "../core/call";
import { executeCall } from "../core/call";
import { RunLink } from "../ports/run-link";
import { ErrorType } from "../protocol/errors";
import { jsonText, parseJson } from "../protocol/json";
import { Limits, PROTOCOL_VERSION } from "../protocol/limits";
import * as Wire from "../protocol/wire";

/** What a worker serves. @internal */
export interface StreamIntakeOptions {
  /** The Strait API, for the pages of the journal and the values. */
  readonly apiUrl: string;
  /** The code version of the worker, registered with its workflows. The worker answers a call of another one `version_gone`. */
  readonly codeVersion: string;
  /** What the code sets of each workflow, by slug: only that is registered besides the slug. */
  readonly settings?: ReadonlyMap<string, WorkerWorkflowSettings> | undefined;
  /** The workflows, by name. */
  readonly workflows: ReadonlyMap<string, WorkflowCode>;
}

/** The settings of a workflow that a worker registers, with the names of `POST /v2/workflows/register`. */
export interface WorkerWorkflowSettings extends WorkflowSettingsBody {
  readonly description?: string | undefined;
}

/** A call the worker cannot read as a call of the protocol. */
class CallUnreadable extends Data.TaggedError("CallUnreadable")<{
  readonly message: string;
}> {}

const decodeCall = Schema.decodeUnknownEffect(Wire.Call);
const decodeSave = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Wire.SaveRequest)
);
const encodeOutcome = Schema.encodeEffect(Wire.Outcome);

const utf8 = new TextDecoder("utf-8", { fatal: true });
const encoder = new TextEncoder();
const EMPTY = new Uint8Array();

/** A JSON value in bytes of UTF-8. */
const jsonBytes = (value: unknown): Effect.Effect<Uint8Array> =>
  jsonText(value).pipe(Effect.map((text) => encoder.encode(text)));

/** The JSON value of a field `x_json` of the stream. */
const jsonOfBytes = (
  bytes: Uint8Array,
  field: string
): Effect.Effect<unknown, CallUnreadable> =>
  Effect.try({
    try: () => utf8.decode(bytes),
    catch: () => new CallUnreadable({ message: `${field} is not UTF-8` }),
  }).pipe(
    Effect.flatMap((text) =>
      parseJson(text).pipe(
        Effect.mapError(
          () => new CallUnreadable({ message: `${field} is not JSON` })
        )
      )
    )
  );

/** A field `x_json` that is set, as `{ x: value }`; an empty one is absent. */
const jsonField = (
  name: string,
  bytes: Uint8Array
): Effect.Effect<Record<string, unknown>, CallUnreadable> =>
  bytes.length === 0
    ? Effect.succeed({})
    : jsonOfBytes(bytes, `${name}_json`).pipe(
        Effect.map((value) => ({ [name]: value }))
      );

/** A text field that is set; an empty one is absent. */
const textField = (name: string, value: string): Record<string, string> =>
  value === "" ? {} : { [name]: value };

/** A number field that is set; 0 is absent. */
const countField = (
  name: string,
  value: number | bigint
): Record<string, number> =>
  value === 0 || value === 0n ? {} : { [name]: Number(value) };

/** A time of the stream as the protocol writes it: RFC 3339 in UTC, to the millisecond. */
const timeOf = (ms: number): string =>
  DateTime.formatIso(DateTime.makeUnsafe(ms));

const refOf = (ref: ValueRef): Wire.ValueRef => ({
  key: ref.uri,
  size: Number(ref.sizeBytes),
  sha256: Hex.encode(ref.sha256),
});

const protoRefOf = (ref: Wire.ValueRef): ValueRef =>
  create(ValueRefSchema, {
    uri: ref.key,
    sizeBytes: BigInt(ref.size),
    sha256: Result.getOrElse(Hex.decode(ref.sha256), () => EMPTY),
  });

/** A value field and its reference, as `{ x }` or `{ x_ref }`. */
const valueFields = (
  name: string,
  bytes: Uint8Array,
  ref: ValueRef | undefined
): Effect.Effect<Record<string, unknown>, CallUnreadable> =>
  ref === undefined
    ? jsonField(name, bytes)
    : Effect.succeed({ [`${name}_ref`]: refOf(ref) });

const errorBodyOf = (
  error: StepError
): Effect.Effect<Record<string, unknown>, CallUnreadable> =>
  jsonField("data", error.dataJson).pipe(
    Effect.map((data) => ({
      ...textField("type", error.type),
      message: error.message,
      ...(error.retry === undefined ? {} : { retry: error.retry }),
      ...countField("retry_after_ms", error.retryAfterMs),
      ...data,
      ...textField("reason", error.reason),
      ...(error.cut ? { cut: true } : {}),
    }))
  );

const childOf = (
  child: { readonly runId: string; readonly state: string } | undefined
): Record<string, unknown> =>
  child === undefined
    ? {}
    : { child: { run_id: child.runId, ...textField("state", child.state) } };

/** The fields that a row and a saved step share. */
const endFields = (
  step: JournalStep | SavedStep
): Effect.Effect<Record<string, unknown>, CallUnreadable> =>
  Effect.gen(function* () {
    return {
      state: step.state,
      ...countField("attempt", step.attempt),
      ...(yield* valueFields("result", step.resultJson, step.resultRef)),
      ...(step.error === undefined
        ? {}
        : { error: yield* errorBodyOf(step.error) }),
      // A running step always says when its next try may start, 0 included.
      ...(step.state === "running" || step.retryInMs !== 0n
        ? { retry_in_ms: Number(step.retryInMs) }
        : {}),
      ...textField("decided_by", step.decidedBy),
      ...(step.timedOut ? { timed_out: true } : {}),
      ...childOf(step.child),
    };
  });

const rowOf = (
  step: JournalStep
): Effect.Effect<Record<string, unknown>, CallUnreadable> =>
  endFields(step).pipe(
    Effect.map((fields) => ({
      ...textField("branch", step.branch),
      name: step.name,
      ...countField("counter", step.counter),
      type: step.type,
      ...fields,
      ...countField("order", step.order),
    }))
  );

const rowsOf = (journal: readonly JournalStep[]) =>
  Effect.forEach(journal, rowOf);

/** How long the call may take: `timeout_ms`, or `timeout_secs` of an older gateway. */
const timeoutOf = (assignment: TaskAssignment): number =>
  assignment.timeoutMs === 0n
    ? assignment.timeoutSecs * 1000
    : Number(assignment.timeoutMs);

/**
 * The call of protocol 1.0 that an assignment carries, checked as the HTTP intake checks the body of a call.
 *
 * @internal
 */
export const callOf = (
  assignment: TaskAssignment,
  call: WorkflowCall
): Effect.Effect<Wire.Call, CallUnreadable> =>
  Effect.gen(function* () {
    const { cleanup, limits } = call;
    const body = {
      protocol: PROTOCOL_VERSION,
      run_id: assignment.runId,
      workflow: call.workflow,
      code_version: call.codeVersion,
      claim: Number(assignment.claimGeneration),
      attempt: assignment.attempt,
      idempotency_key: assignment.idempotencyKey,
      budget_ms: Number(call.budgetMs),
      timeout_ms: timeoutOf(assignment),
      ...(assignment.deadline === undefined
        ? {}
        : { deadline: timeOf(timestampMs(assignment.deadline)) }),
      ...(yield* valueFields(
        "input",
        assignment.payloadJson,
        assignment.payloadRef
      )),
      journal: yield* rowsOf(call.journal),
      steps: call.steps,
      ...textField("next", call.next),
      ...countField("seen", call.seen),
      limits: {
        inline_bytes: limits?.inlineBytes ?? 0,
        steps: limits?.steps ?? 0,
        branches: limits?.branches ?? 0,
      },
      ...(cleanup === undefined
        ? {}
        : {
            cleanup: {
              run_id: cleanup.runId,
              journal: yield* rowsOf(cleanup.journal),
              steps: cleanup.steps,
              ...textField("next", cleanup.next),
            },
          }),
    };
    return yield* decodeCall(body).pipe(
      Effect.mapError(
        (error) =>
          new CallUnreadable({
            message: `the call is not a call of protocol ${PROTOCOL_VERSION}: ${error.message}`,
          })
      )
    );
  });

// Saves

type StepErrorInit = MessageInitShape<typeof StepErrorSchema>;
type StepWaitInit = MessageInitShape<typeof StepWaitSchema>;
type StepWriteInit = MessageInitShape<typeof StepWriteSchema>;

const protoErrorOf = (
  error: Wire.StepErrorBody
): Effect.Effect<StepErrorInit> =>
  Effect.gen(function* () {
    return {
      type: error.type ?? "",
      message: error.message,
      ...(error.retry === undefined ? {} : { retry: error.retry }),
      retryAfterMs: BigInt(error.retry_after_ms ?? 0),
      dataJson: error.data === undefined ? EMPTY : yield* jsonBytes(error.data),
      reason: error.reason ?? "",
      cut: error.cut ?? false,
    };
  });

const untilOf = (until: string): number =>
  DateTime.toEpochMillis(DateTime.makeUnsafe(until));

const waitOf = (wait: Wire.WaitBody): Effect.Effect<StepWaitInit> =>
  Effect.gen(function* () {
    return {
      ...(wait.ms === undefined ? {} : { ms: BigInt(wait.ms) }),
      ...(wait.until === undefined
        ? {}
        : { until: timestampFromMs(untilOf(wait.until)) }),
      event: wait.event ?? "",
      filterJson:
        wait.filter === undefined ? EMPTY : yield* jsonBytes(wait.filter),
      ...(wait.invoke === undefined
        ? {}
        : {
            invoke: {
              kind: wait.invoke.kind,
              slug: wait.invoke.slug,
              version: wait.invoke.version ?? "",
            },
          }),
      inputJson:
        wait.input === undefined ? EMPTY : yield* jsonBytes(wait.input),
      ...(wait.input_ref === undefined
        ? {}
        : { inputRef: protoRefOf(wait.input_ref) }),
      timeoutMs: BigInt(wait.timeout_ms ?? 0),
    };
  });

const writeOf = (step: Wire.StepWrite): Effect.Effect<StepWriteInit> =>
  Effect.gen(function* () {
    const branches: Record<string, StepWaitInit> = {};
    for (const [label, wait] of Object.entries(step.branches ?? {})) {
      branches[label] = yield* waitOf(wait);
    }
    return {
      branch: step.branch ?? "",
      name: step.name,
      counter: step.counter ?? 0,
      type: step.type,
      state: step.state,
      attempt: step.attempt ?? 0,
      tookMs: BigInt(step.took_ms ?? 0),
      resultJson:
        step.result === undefined ? EMPTY : yield* jsonBytes(step.result),
      ...(step.result_ref === undefined
        ? {}
        : { resultRef: protoRefOf(step.result_ref) }),
      ...(step.error === undefined
        ? {}
        : { error: yield* protoErrorOf(step.error) }),
      retryJson:
        step.retry === undefined ? EMPTY : yield* jsonBytes(step.retry),
      ...(step.wait === undefined ? {} : { wait: yield* waitOf(step.wait) }),
      branches,
      decidedBy: step.decided_by ?? "",
    };
  });

/** The HTTP status of each code of a save, as `errors.json` lists them. An unknown code is a bad request. */
const SAVE_STATUS: Readonly<Record<string, number>> = {
  bad_request: 400,
  upgrade_required: 400,
  server_older: 400,
  authentication_required: 401,
  forbidden: 403,
  not_found: 404,
  claim_lost: 409,
  code_changed: 409,
  too_many_steps: 409,
  run_ended: 410,
  too_large: 413,
  value_missing: 422,
  unsupported_step_type: 422,
  rate_limited: 429,
  internal_error: 500,
  service_unavailable: 503,
};

/** A `step_save_reply` as the answer of the save route: its status and its body. */
const answerOf = (
  reply: StepSaveReply
): Effect.Effect<{ readonly status: number; readonly body: string }> =>
  Effect.gen(function* () {
    const { error } = reply;
    if (error !== undefined) {
      const body = yield* jsonText({
        error: {
          code: error.code,
          message: error.message,
          ...textField("field", error.field),
          ...countField("retry_after_ms", error.retryAfterMs),
        },
      });
      return { status: SAVE_STATUS[error.code] ?? 400, body };
    }
    const fields = yield* Effect.all({
      saved: Effect.forEach(reply.saved, (saved) =>
        endFields(saved).pipe(
          Effect.map((each) => ({ fresh: saved.fresh, ...each }))
        )
      ),
      resolved: rowsOf(reply.resolved),
    }).pipe(Effect.result);
    // A reply the worker cannot read is an answer the saver cannot read: it ends the call.
    if (Result.isFailure(fields)) {
      return { status: 200, body: "{}" };
    }
    const body = yield* jsonText({
      saved: fields.success.saved,
      ...(reply.resolved.length === 0
        ? {}
        : { resolved: fields.success.resolved }),
      seen: reply.seen,
      ...(reply.more ? { more: true } : {}),
      ...(reply.pause ? { pause: true } : {}),
    });
    return { status: 200, body };
  });

/**
 * The run link of one call on the stream: a save is a `step_save`, and the same bytes keep the same `save_id`, so a
 * save sent again is the same save.
 */
const streamSave = (scope: WorkflowCallScope) => {
  const ids = new Map<string, bigint>();
  return Effect.fn("strait.workflow.stream.save")(function* (body: string) {
    let saveId = ids.get(body);
    if (saveId === undefined) {
      saveId = BigInt(ids.size + 1);
      ids.set(body, saveId);
    }
    const request = yield* decodeSave(body).pipe(Effect.orDie);
    const save: StepSaveInit = {
      saveId,
      ...(request.met === undefined ? {} : { met: request.met }),
      seen: request.seen ?? 0,
      steps: yield* Effect.forEach(request.steps, writeOf),
    };
    return yield* scope.save(save).pipe(Effect.flatMap(answerOf));
  });
};

// Outcomes

const answerOfOutcome = (
  outcome: Wire.Outcome
): Effect.Effect<WorkflowAnswer> =>
  Effect.gen(function* () {
    const message =
      outcome.message === undefined
        ? ""
        : [...outcome.message].slice(0, Limits.messageCharacters).join("");
    let output: WorkflowAnswer["output"];
    if (outcome.output_ref !== undefined) {
      output = { ref: protoRefOf(outcome.output_ref) };
    } else if (outcome.output !== undefined) {
      output = { inline: yield* jsonBytes(outcome.output) };
    }
    return {
      outcome: {
        outcome: outcome.outcome,
        met: outcome.met ?? 0,
        blocked: [...(outcome.blocked ?? [])],
        ...(outcome.error === undefined
          ? {}
          : { error: yield* protoErrorOf(outcome.error) }),
        step: outcome.step ?? "",
        message,
      },
      ...(output === undefined ? {} : { output }),
    };
  });

const failedAnswer = (
  message: string,
  retry: boolean,
  type?: string
): WorkflowAnswer => ({
  outcome: {
    outcome: "failed",
    error: { ...(type === undefined ? {} : { type }), message, retry },
  },
});

/**
 * Runs one workflow call of the stream. It never fails: a call it cannot run is a failed outcome. The worker answers
 * a call of another code version `version_gone` before it gets here.
 *
 * @internal
 */
export const runStreamCall = (
  options: StreamIntakeOptions,
  scope: WorkflowCallScope
): Effect.Effect<
  WorkflowAnswer,
  never,
  HttpClient.HttpClient | Digest.Digest
> =>
  Effect.gen(function* () {
    const received = yield* Clock.currentTimeMillis;
    const { assignment, call } = scope;
    const code = options.workflows.get(call.workflow);
    if (code === undefined) {
      return failedAnswer(
        `This worker does not serve the workflow "${call.workflow}". Pass the workflow to createWorker({ workflows }), or let a worker that serves it take its runs.`,
        true
      );
    }
    const read = yield* callOf(assignment, call).pipe(Effect.result);
    if (Result.isFailure(read)) {
      return failedAnswer(
        `Strait sent a workflow call this worker cannot read: ${read.failure.message}. Update @strait/ts.`,
        false,
        ErrorType.protocolError
      );
    }
    const services = yield* httpRunLink({
      api: options.apiUrl,
      runId: read.success.run_id,
      token: Redacted.make(assignment.runTokenJwt),
    });
    const link = Context.get(services, RunLink);
    const context = Context.add(
      services,
      RunLink,
      RunLink.of({ ...link, save: streamSave(scope) })
    );
    const outcome = yield* executeCall(read.success, code, received).pipe(
      Effect.provide(context)
    );
    const checked = yield* encodeOutcome(outcome).pipe(Effect.result);
    return Result.isFailure(checked)
      ? {
          outcome: {
            outcome: "stopped",
            message: "the outcome could not be written",
          },
        }
      : yield* answerOfOutcome(outcome);
  });

/**
 * A workflow as the worker registers it: its slug and the settings of its code. A field that is not set is left out,
 * so a workflow without settings is registered as before and its code version does not conflict.
 */
const definitionOf = Effect.fnUntraced(function* (
  slug: string,
  settings: WorkerWorkflowSettings = {}
) {
  const { description, retry } = settings;
  const ms = (value: number | undefined) =>
    value === undefined ? undefined : BigInt(value);
  return Object.fromEntries(
    Object.entries({
      slug,
      description,
      retryJson: retry === undefined ? undefined : yield* jsonBytes(retry),
      budgetMs: ms(settings.budget_ms),
      timeoutMs: ms(settings.timeout_ms),
      runTimeoutMs: ms(settings.run_timeout_ms),
      versionGonePolicy: settings.version_gone_policy,
    }).filter(([, value]) => value !== undefined)
  );
});

/** Says what the gateway refused of the workflows the worker registered. */
const registered = (workflows: readonly WorkflowRegistered[]) =>
  Effect.forEach(
    workflows.filter((workflow) => workflow.error !== undefined),
    (workflow) =>
      Effect.logWarning(
        `Strait refused the workflow "${workflow.slug}" (${workflow.error?.code ?? ""}): ${workflow.error?.message ?? ""}. The worker gets no call of it.`
      ),
    { discard: true }
  );

/**
 * The workflows of a worker as the {@link WorkflowCalls} it runs.
 *
 * @internal
 */
export const streamWorkflowCalls = (
  options: StreamIntakeOptions
): Layer.Layer<WorkflowCalls, never, HttpClient.HttpClient | Digest.Digest> =>
  Layer.effect(
    WorkflowCalls,
    Effect.gen(function* () {
      const services = yield* Effect.context<
        HttpClient.HttpClient | Digest.Digest
      >();
      return WorkflowCalls.of({
        definitions: yield* Effect.forEach(options.workflows.keys(), (slug) =>
          definitionOf(slug, options.settings?.get(slug))
        ),
        codeVersion: options.codeVersion,
        registered,
        run: (scope) =>
          runStreamCall(options, scope).pipe(Effect.provide(services)),
      });
    })
  );
