/**
 * A test gateway for workflow calls on the worker stream. It plays the gateway's side of
 * `contracts/protocol/worker/v1/examples/04-workflow-run.json`: it sends a call as a `task_assignment` with its
 * `workflow_call`, carries each `step_save` to the in-memory Strait as the JSON body of the save route, answers with a
 * `step_save_reply`, and reads the outcome from the `task_result`.
 *
 * Its conversions are those of the README of the workflow protocol ("Rules of the JSON form"), written over the JSON
 * form of protobuf, apart from the conversions of the worker: the two meet only on the wire.
 */
import type { JsonObject, JsonValue } from "@bufbuild/protobuf";
import { fromJson, toJson } from "@bufbuild/protobuf";
import { sleep } from "bun";
import type {
  StepSave,
  TaskResult,
} from "../../src/worker/_generated/worker/v1/worker_pb";
import {
  StepSaveReplySchema,
  StepSaveSchema,
  TaskAssignmentSchema,
  WorkflowOutcomeSchema,
} from "../../src/worker/_generated/worker/v1/worker_pb";
import type { WorkerHandle, WorkerOptions } from "../../src/worker/create";
import { createWorker } from "../../src/worker/create";
import type { AnyWorkflow } from "../../src/workflow/authoring/types";
import type { SaveAnswer } from "../../src/workflow/ports/run-link";
import type * as Wire from "../../src/workflow/protocol/wire";
import type { FakeStream } from "../worker/fake-gateway";
import { makeFakeGateway, server } from "../worker/fake-gateway";

/** The fields that hold a JSON value, `x` here and `x_json` on the stream. `retry` is one only as an object. */
const JSON_FIELDS = new Set(["result", "data", "filter", "input", "output"]);
/** The fields that are an `int64` on the stream, which the JSON form of protobuf writes as a string. */
const INT64_FIELDS = new Set([
  "ms",
  "retry_after_ms",
  "retry_in_ms",
  "timeout_ms",
  "took_ms",
]);
const FRACTION = /(?:\.(?<digits>\d+))?Z$/u;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const base64 = (bytes: Uint8Array): string =>
  Buffer.from(bytes).toString("base64");
const fromBase64 = (text: string): Uint8Array =>
  new Uint8Array(Buffer.from(text, "base64"));
const jsonBase64 = (value: unknown): string =>
  base64(new TextEncoder().encode(JSON.stringify(value)));

/** A value of the protocol in the JSON form of protobuf. */
const toProto = (value: unknown): JsonValue => {
  if (Array.isArray(value)) {
    return value.map(toProto);
  }
  if (!isObject(value)) {
    return value as JsonValue;
  }
  const out: JsonObject = {};
  for (const [key, field] of Object.entries(value)) {
    if (JSON_FIELDS.has(key) || (key === "retry" && isObject(field))) {
      out[`${key}_json`] = jsonBase64(field);
    } else if (key.endsWith("_ref") && isObject(field)) {
      out[key] = {
        uri: field.key as string,
        size_bytes: String(field.size),
        sha256: base64(Buffer.from(field.sha256 as string, "hex")),
      };
    } else {
      out[key] = toProto(field);
    }
  }
  return out;
};

/** RFC 3339 to the millisecond, as the protocol writes a time. */
const millis = (time: string): string =>
  time.replace(
    FRACTION,
    (_match, digits: string | undefined) =>
      `.${(digits ?? "").padEnd(3, "0").slice(0, 3)}Z`
  );

/** A message in the JSON form of protobuf as a value of the protocol. */
const fromProto = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(fromProto);
  }
  if (!isObject(value)) {
    return value;
  }
  const out: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(value)) {
    if (key.endsWith("_json") && typeof field === "string") {
      out[key.slice(0, -"_json".length)] = JSON.parse(
        new TextDecoder().decode(fromBase64(field))
      );
    } else if (key.endsWith("_ref") && isObject(field)) {
      out[key] = {
        key: field.uri,
        size: Number(field.size_bytes),
        sha256: Buffer.from(fromBase64(field.sha256 as string)).toString("hex"),
      };
    } else if (INT64_FIELDS.has(key) && typeof field === "string") {
      out[key] = Number(field);
    } else if (key === "until" && typeof field === "string") {
      out[key] = millis(field);
    } else {
      out[key] = fromProto(field);
    }
  }
  return out;
};

const ASSIGNMENT_ID = "019b1c5e-7d3a-7c21-9f00-3f1b5a0c7e12";

/** The `task_assignment` of a call, as the gateway sends it. */
const assignmentOf = (call: Wire.Call, token: string, assignmentId: string) => {
  const { cleanup } = call;
  const json = {
    run_id: call.run_id,
    ...(call.input === undefined
      ? {}
      : { payload_json: jsonBase64(call.input) }),
    ...(call.input_ref === undefined
      ? {}
      : {
          payload_ref: (toProto({ x_ref: call.input_ref }) as JsonObject).x_ref,
        }),
    timeout_ms: String(call.timeout_ms),
    run_token_jwt: token,
    assignment_id: assignmentId,
    attempt: call.attempt,
    idempotency_key: call.idempotency_key,
    claim_generation: String(call.claim),
    run_kind: "RUN_KIND_WORKFLOW",
    ...(call.deadline === undefined ? {} : { deadline: call.deadline }),
    workflow_call: {
      workflow: call.workflow,
      code_version: call.code_version,
      budget_ms: String(call.budget_ms),
      journal: toProto(call.journal),
      steps: call.steps,
      ...(call.next === undefined ? {} : { next: call.next }),
      ...(call.seen === undefined ? {} : { seen: call.seen }),
      limits: toProto(call.limits),
      ...(cleanup === undefined
        ? {}
        : {
            cleanup: {
              run_id: cleanup.run_id,
              journal: toProto(cleanup.journal),
              steps: cleanup.steps,
              ...(cleanup.next === undefined ? {} : { next: cleanup.next }),
            },
          }),
    },
  };
  return fromJson(TaskAssignmentSchema, json);
};

/** The JSON body of the save route for a `step_save`. */
const saveBodyOf = (save: StepSave): string => {
  const {
    run_id: _run,
    assignment_id: _assignment,
    claim_generation: _claim,
    save_id: _id,
    ...fields
  } = toJson(StepSaveSchema, save, { useProtoFieldName: true }) as JsonObject;
  return JSON.stringify(fromProto(fields));
};

/** The `step_save_reply` for the answer of the save route. */
const replyOf = (save: StepSave, answer: SaveAnswer) => {
  const parsed = JSON.parse(answer.body) as Record<string, unknown>;
  const ids = {
    run_id: save.runId,
    assignment_id: save.assignmentId,
    save_id: String(save.saveId),
  };
  return fromJson(
    StepSaveReplySchema,
    answer.status === 200
      ? { ...ids, ...(toProto(parsed) as JsonObject) }
      : { ...ids, error: toProto(parsed.error) }
  );
};

/** The outcome of a `task_result`, as the HTTP intake answers it. */
const outcomeOf = (result: TaskResult): Wire.Outcome => {
  const outcome = result.workflowOutcome;
  if (outcome === undefined) {
    throw new Error("the task_result has no workflow_outcome");
  }
  const fields = fromProto(
    toJson(WorkflowOutcomeSchema, outcome, { useProtoFieldName: true })
  ) as Record<string, unknown>;
  const output =
    result.outputJson.length > 0
      ? { output: JSON.parse(new TextDecoder().decode(result.outputJson)) }
      : {};
  const outputRef =
    result.outputRef === undefined
      ? {}
      : {
          output_ref: {
            key: result.outputRef.uri,
            size: Number(result.outputRef.sizeBytes),
            sha256: Buffer.from(result.outputRef.sha256).toString("hex"),
          },
        };
  // The JSON form of protobuf leaves out a 0; the outcomes that count the rows the code met always have `met`.
  const met = ["completed", "failed", "waiting", "continue"].includes(
    outcome.outcome
  )
    ? { met: outcome.met }
    : {};
  return {
    protocol: "1.0",
    ...fields,
    ...met,
    ...output,
    ...outputRef,
  } as Wire.Outcome;
};

/** What one call on the stream gave. */
export interface StreamCall {
  readonly outcome: Wire.Outcome;
  /** The `step_save` messages of the call. */
  readonly saves: readonly StepSave[];
}

const STEP_SAVE_TIMEOUT_MS = 10_000;

/**
 * Sends one call on the open stream of a worker and plays the gateway until its `task_result`: each `step_save` goes to
 * `save`, and its answer goes back as the `step_save_reply`.
 */
export const callOnStream = async (options: {
  readonly stream: FakeStream;
  readonly call: Wire.Call;
  readonly token: string;
  readonly save: (body: string) => Promise<SaveAnswer>;
  /** The id of this assignment; the calls of one stream each need their own. */
  readonly assignmentId?: string;
}): Promise<StreamCall> => {
  const { stream } = options;
  let read = stream.received.length;
  stream.send(
    server({
      payload: {
        case: "taskAssignment",
        value: assignmentOf(
          options.call,
          options.token,
          options.assignmentId ?? ASSIGNMENT_ID
        ),
      },
    })
  );
  const saves: StepSave[] = [];
  const deadline = Date.now() + STEP_SAVE_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const message = stream.received[read];
    if (message === undefined) {
      // biome-ignore lint/performance/noAwaitInLoops: the gateway reads the worker's messages one at a time, in order
      await sleep(1);
      continue;
    }
    read += 1;
    const { payload } = message;
    if (payload.case === "stepSave") {
      saves.push(payload.value);
      const answer = await options.save(saveBodyOf(payload.value));
      stream.send(
        server({
          payload: {
            case: "stepSaveReply",
            value: replyOf(payload.value, answer),
          },
        })
      );
    } else if (payload.case === "taskResult") {
      return { outcome: outcomeOf(payload.value), saves };
    }
  }
  throw new Error("the worker sent no task_result in time");
};

/**
 * Sends one call of the workflow to a worker over the stream and returns its outcome. Saves go to `save`; the pages of
 * the journal and the values go to `apiUrl` with `token`, as the worker sends them.
 */
export const sendOnStream = async (options: {
  readonly call: Wire.Call;
  readonly workflow: AnyWorkflow;
  readonly token: string;
  readonly apiUrl: string;
  readonly save: (body: string) => Promise<SaveAnswer>;
  readonly codeVersion?: string;
  /** The `createWorker` to run, such as that of a published release. Left out, the one of this repo. */
  readonly createWorker?: (options: WorkerOptions) => WorkerHandle;
}): Promise<StreamCall> => {
  const gateway = makeFakeGateway();
  const worker = (options.createWorker ?? createWorker)({
    apiKey: "sk_test_workflows",
    transport: gateway.transport,
    workflows: [options.workflow],
    apiUrl: options.apiUrl,
    // The worker runs the code version of the call, unless the test says another.
    codeVersion: options.codeVersion ?? options.call.code_version,
    workerId: "worker-workflows",
    hostname: "test",
    onNotice: () => undefined,
  });
  const started = worker.start();
  try {
    const stream = await gateway.nextStream();
    await stream.next("registration");
    stream.connect();
    await started;
    return await callOnStream({
      stream,
      call: options.call,
      token: options.token,
      save: options.save,
    });
  } finally {
    await worker.stop();
  }
};
