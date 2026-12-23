/**
 * The calls behind `strait.trigger`, `strait.sendEvent`, `strait.run` and `strait.app`, as Effects. A job or a workflow is
 * found in Strait by its slug, and its id is kept for the life of the client.
 *
 * @module
 */
import { Effect, Predicate, Result, Schema, Stream } from "effect";
import type { SecureRandom } from "effect/crypto";
import type { EffectDomains } from "../client/_generated/effect-domains";
import type {
  BulkTriggerItem,
  Operations,
  Run,
  TriggeredJob,
  TriggerRequest,
  TriggerWorkflowRequest,
} from "../client/_generated/types";
import type { EffectHelpers } from "../client/client";
import type { StraitError } from "../client/errors";
import { straitError } from "../client/errors";
import { keyProblem } from "../client/idempotency-key";
import type { JobId, RunId, WorkflowId } from "../client/ids";
import type { RunStatus } from "../client/status";
import { RUN_STATUSES } from "../client/status";
import type { RunStreamMessage, WaitOptions } from "../client/types";
import type { AnySchema } from "../definition/carried";
import type { Duration } from "../duration";
import { readDuration } from "../duration";
import type { AnyDeclaredError } from "../workflow/authoring/declared";
import { errorForCode, isErrorList } from "../workflow/authoring/declared";
import {
  isSchemaInput,
  outputCheck,
  validate,
} from "../workflow/authoring/schema";
import { WorkflowError } from "../workflow/authoring/workflow-error";
import { WorkflowFailure } from "../workflow/errors";
import { toJson } from "../workflow/protocol/json";
import { startMany } from "./many";
import type {
  BufferedTrigger,
  JobTriggerOptions,
  RunMessage,
  SendEventOptions,
  SentEvent,
  TriggerManyOptions,
  TriggerOptions,
} from "./types";

/** What the calls read of a definition. One that only a type names has its kind and slug. */
export interface Target {
  /** The declared errors, or `undefined` when only the type of the definition is there. */
  readonly errors?: readonly AnyDeclaredError[] | undefined;
  /**
   * What the settings of the job hold a trigger with, when the code sets that. `unknown` when only the types know, as
   * for `strait.app`: such a call gives what Strait says.
   */
  readonly holds?: "batch" | "debounce" | "unknown" | undefined;
  readonly input?: AnySchema | undefined;
  readonly kind: "job" | "workflow";
  readonly output?: AnySchema | undefined;
  readonly slug: string;
}

/** A run, with nothing said of its types. */
export interface AnyHandle {
  readonly cancel: (reason?: string) => Effect.Effect<void, StraitError>;
  readonly id: RunId;
  readonly messages: Stream.Stream<RunMessage<unknown>, StraitError>;
  readonly output: (
    options?: WaitOptions
  ) => Effect.Effect<unknown, WorkflowError | StraitError>;
  readonly replay: Effect.Effect<AnyHandle, StraitError>;
  readonly status: Effect.Effect<RunStatus, StraitError>;
}

/** What a trigger gives, with nothing said of its types. */
export type AnyTriggered =
  (AnyHandle & { readonly started: true }) | BufferedTrigger;

/** The typed calls of a client, with nothing said of their types. */
export interface Calls {
  readonly run: (target: Target, id: RunId) => AnyHandle;
  readonly sendEvent: (
    event: { readonly event: string; readonly schema: unknown },
    payload: unknown,
    options?: SendEventOptions
  ) => Effect.Effect<SentEvent, StraitError>;
  readonly trigger: (
    target: Target,
    input: unknown,
    options?: JobTriggerOptions
  ) => Effect.Effect<AnyTriggered, StraitError>;
  readonly triggerMany: (
    target: Target,
    inputs: readonly unknown[],
    options?: TriggerManyOptions
  ) => Effect.Effect<readonly AnyTriggered[], StraitError>;
}

/** The options that only a job takes. A new one of `JobTriggerOptions` that is not here does not compile. */
const ONLY_JOBS: Readonly<
  Record<Exclude<keyof JobTriggerOptions, keyof TriggerOptions>, true>
> = {
  batchKey: true,
  debounceKey: true,
  maxAttempts: true,
  startAt: true,
  tags: true,
};

/** What holds the triggers of a definition, by its settings. */
const holdsOf = (settings: unknown): Target["holds"] => {
  if (Predicate.hasProperty(settings, "batch")) {
    return "batch";
  }
  return Predicate.hasProperty(settings, "debounce") ? "debounce" : undefined;
};

const readJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Unknown)
);

const invalid = (what: string, field: string) =>
  straitError("strait.invalid_input", what, { field });

/**
 * A value that code gave as a definition, read as one. A slug in its place is refused: `strait.app` is for a reader who
 * has no definition.
 */
export const targetOf = (
  definition: unknown,
  call: string
): Effect.Effect<Target, StraitError> => {
  const value = (
    Predicate.isObjectKeyword(definition) ? definition : {}
  ) as Partial<Record<keyof Target | "settings", unknown>>;
  const { errors, input, kind, output, settings, slug } = value;
  const holds = holdsOf(settings);
  if ((kind !== "job" && kind !== "workflow") || typeof slug !== "string") {
    return Effect.fail(
      invalid(
        `${call} takes a job of defineJob or a workflow of defineWorkflow${typeof definition === "string" ? `, not the slug "${definition}". With only the type of an app, use strait.app` : ""}`,
        "definition"
      )
    );
  }
  return Effect.succeed({
    kind,
    slug,
    errors: isErrorList(errors) ? errors : [],
    ...(holds === undefined ? {} : { holds }),
    ...(isSchemaInput(input) ? { input } : {}),
    ...(isSchemaInput(output) ? { output } : {}),
  });
};

/** The JSON of a value that is sent, checked with its schema when there is one. The schema sees what will arrive. */
const jsonToSend = Effect.fn("strait.jsonToSend")(function* (
  value: unknown,
  schema: AnySchema | undefined,
  what: string,
  field: string
) {
  const json = toJson(value);
  if (Result.isFailure(json)) {
    return yield* invalid(`${what} cannot become JSON: ${json.failure}`, field);
  }
  if (schema !== undefined) {
    const checked = yield* validate(schema, json.success);
    if (Result.isFailure(checked)) {
      return yield* invalid(
        `${what} does not fit its schema: ${checked.failure}`,
        field
      );
    }
  }
  return json.success;
});

const wholeSeconds = (
  duration: Duration | undefined,
  field: string
): Effect.Effect<number | undefined, StraitError> => {
  if (duration === undefined) {
    return Effect.undefined;
  }
  const ms = readDuration(field, duration);
  return typeof ms === "number"
    ? Effect.succeed(Math.ceil(ms / 1000))
    : Effect.fail(invalid(`${ms.what}. ${ms.fix}`, field));
};

const timeText = (
  time: Date | string | undefined
): Effect.Effect<string | undefined, StraitError> => {
  if (!(time instanceof Date)) {
    return Effect.succeed(time);
  }
  return Number.isNaN(time.getTime())
    ? Effect.fail(invalid("startAt is a Date with no time", "startAt"))
    : Effect.succeed(time.toISOString());
};

/** The fields of a body that are set. */
const setOnly = <T extends object>(fields: T): T =>
  Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined)
  ) as T;

/** Refuses an option of a job in the trigger of a workflow. The types do too; in JavaScript it would be ignored. */
const checkOptions = (
  target: Target,
  options: object
): Effect.Effect<void, StraitError> => {
  const [wrong] =
    target.kind === "workflow"
      ? (Object.entries(options).find(
          ([name, value]) => name in ONLY_JOBS && value !== undefined
        ) ?? [])
      : [];
  return wrong === undefined
    ? Effect.void
    : Effect.fail(
        invalid(
          `Only a job takes the option ${wrong}, and "${target.slug}" is a workflow. Leave it out`,
          wrong
        )
      );
};

/** Refuses a key that is blank: the server takes it as no key. */
const checkKey = (
  key: unknown,
  field: string
): Effect.Effect<void, StraitError> => {
  const problem = keyProblem(key, field);
  return problem === undefined ? Effect.void : Effect.fail(problem);
};

/** The options of the trigger of a job, as its body has them. */
const jobFields = Effect.fnUntraced(function* (
  options: Omit<JobTriggerOptions, "idempotencyKey">
) {
  return setOnly({
    concurrency_key: options.concurrencyKey,
    max_attempts: options.maxAttempts,
    priority: options.priority,
    scheduled_at: yield* timeText(options.startAt),
    tags: options.tags,
    ttl_secs: yield* wholeSeconds(options.ttl, "ttl"),
  });
});

const statusOf = (status: string | undefined): RunStatus | undefined =>
  RUN_STATUSES.find((known) => known === status);

/** The declared error of a run as a reader sees it who has no class for it. */
const remoteError = (failure: WorkflowFailure): WorkflowError => {
  const error = new WorkflowError(failure.message, {
    type: failure.type,
    data: failure.data,
    retry: failure.retry,
  });
  Object.defineProperty(error, "_tag", {
    configurable: true,
    enumerable: false,
    value: failure.type,
    writable: true,
  });
  return error;
};

/** The declared error a run ended with, as the errors of a workflow are read. */
const declaredFailure = ({
  declared_error: declared,
}: Run): WorkflowFailure | undefined =>
  declared === undefined
    ? undefined
    : new WorkflowFailure({
        type: declared.type,
        message: declared.message ?? declared.type,
        ...(declared.data === undefined ? {} : { data: declared.data }),
        ...(declared.retry === undefined ? {} : { retry: declared.retry }),
      });

/** Whether a new lookup may help: the id names nothing any more. */
const isGone = (error: StraitError): boolean =>
  error.status === 404 || error.status === 410;

/** The typed calls of one client. */
export const makeCalls = (
  client: EffectDomains & EffectHelpers,
  random: SecureRandom.SecureRandom["Service"]
): Calls => {
  const ids = {
    job: new Map<string, JobId>(),
    workflow: new Map<string, WorkflowId>(),
  };

  const missing = ({ kind, slug }: Target) =>
    straitError(
      "not_found",
      `There is no ${kind} with the slug "${slug}" in the environment of the API key. Register it: run your register script or strait deploy`,
      { field: "slug" }
    );

  const findJob = Effect.fn("strait.findJob")(function* (target: Target) {
    const { slug } = target;
    const page = yield* client.jobs.list({ query: { slug } });
    const id = page.data?.find((job) => job.slug === slug)?.id;
    if (id === undefined) {
      return yield* missing(target);
    }
    ids.job.set(slug, id);
    return id;
  });

  // The server finds no workflow by its slug, so the list is read, and each id on the way is kept.
  const findWorkflow = Effect.fn("strait.findWorkflow")(function* (
    target: Target
  ) {
    ids.workflow.delete(target.slug);
    yield* client
      .paginate(
        (input: Operations["list-workflows"]["input"]) =>
          client.workflows.list(input),
        { query: { archived: "false" } }
      )
      .pipe(
        Stream.takeUntil((workflow) => workflow.slug === target.slug),
        Stream.runForEach((workflow) =>
          Effect.sync(() => {
            ids.workflow.set(workflow.slug, workflow.id);
          })
        )
      );
    return ids.workflow.get(target.slug) ?? (yield* missing(target));
  });

  /** Sends with the id of a target. An id that was kept and names nothing any more is looked up again, once. */
  const withId = <Id, A>(
    kept: Id | undefined,
    find: Effect.Effect<Id, StraitError>,
    send: (id: Id) => Effect.Effect<A, StraitError>
  ): Effect.Effect<A, StraitError> => {
    const fresh = Effect.flatMap(find, send);
    return kept === undefined
      ? fresh
      : Effect.catch(send(kept), (error) =>
          isGone(error) ? fresh : Effect.fail(error)
        );
  };

  const resultOf = Effect.fn("strait.resultOf")(function* (run: Run) {
    if (run.result_ref === undefined) {
      return run.result ?? null;
    }
    const bytes = yield* client.runs.downloadResult({
      path: { run_id: run.id },
    });
    return yield* readJson(new TextDecoder().decode(bytes)).pipe(
      Effect.mapError((cause) =>
        straitError(
          "strait.decode",
          `The stored output of the run ${run.id} is not JSON`,
          { cause }
        )
      )
    );
  });

  const outputOf = Effect.fn("strait.outputOf")(function* (
    target: Target,
    id: RunId,
    json: unknown
  ) {
    if (target.output === undefined) {
      return json;
    }
    const checked = yield* outputCheck(target.output)(json);
    return Result.isSuccess(checked)
      ? checked.success
      : yield* straitError(
          "strait.invalid_output",
          `The output of the run ${id} does not fit the output schema of the ${target.kind} "${target.slug}": ${checked.failure}`,
          { field: "output" }
        );
  });

  const errorOf = Effect.fn("strait.errorOf")(function* (
    target: Target,
    run: Run
  ) {
    const failure = declaredFailure(run);
    if (failure !== undefined && failure.type?.startsWith("strait.") !== true) {
      if (target.errors === undefined) {
        return remoteError(failure);
      }
      const error = yield* errorForCode(failure, target.errors);
      if (target.errors.some((known) => error instanceof known)) {
        return error;
      }
    }
    const why = failure?.message ?? run.error ?? run.failure_reason;
    return straitError(
      "strait.run_failed",
      `The run ${run.id} of the ${target.kind} "${target.slug}" ended ${run.status}${why === undefined ? "" : `: ${why}`}`,
      { cause: failure === undefined ? undefined : remoteError(failure) }
    );
  });

  /** Refuses a run of another kind. A run names its target by an id only, so a wrong slug shows in the output. */
  const checkTarget = (target: Target, run: Run) =>
    run.target.kind === target.kind
      ? Effect.void
      : Effect.fail(
          invalid(
            `The run ${run.id} is a run of a ${run.target.kind}, not of the ${target.kind} "${target.slug}"`,
            "id"
          )
        );

  const messageOf = Effect.fn("strait.messageOf")(function* (
    target: Target,
    id: RunId,
    message: RunStreamMessage
  ) {
    const status = statusOf(message.status);
    const { attempt, error, result, type } = message;
    const plain = {
      type,
      runId: id,
      ...(status === undefined ? {} : { status }),
      ...(attempt === undefined ? {} : { attempt }),
      ...(error === undefined ? {} : { error }),
    };
    return result === undefined || status !== "completed"
      ? plain
      : { ...plain, output: yield* outputOf(target, id, result) };
  });

  const handleOf: Calls["run"] = (target, id) => ({
    id,
    cancel: Effect.fn("strait.cancel")(function* (reason?: string) {
      yield* client.runs.cancel({
        path: { run_id: id },
        ...(reason === undefined ? {} : { body: { reason } }),
      });
    }),
    replay: Effect.gen(function* () {
      const next = yield* client.runs.replay({
        path: { run_id: id },
        body: { from: "start" },
      });
      return handleOf(target, next.id);
    }).pipe(Effect.withSpan("strait.replay")),
    status: Effect.gen(function* () {
      const now = yield* client.runs.get({ path: { run_id: id } });
      yield* checkTarget(target, now);
      return now.status;
    }).pipe(Effect.withSpan("strait.status")),
    output: Effect.fn("strait.output")(function* (options?: WaitOptions) {
      const ended = yield* client.waitForRun(id, options);
      yield* checkTarget(target, ended);
      return ended.status === "completed"
        ? yield* outputOf(target, id, yield* resultOf(ended))
        : yield* Effect.fail(yield* errorOf(target, ended));
    }),
    messages: client
      .subscribe(id)
      .pipe(Stream.mapEffect((message) => messageOf(target, id, message))),
  });

  const triggerJob = Effect.fn("strait.triggerJob")(function* (
    target: Target,
    payload: unknown,
    headers: Readonly<Record<string, string>>,
    options: JobTriggerOptions
  ) {
    const body: TriggerRequest = setOnly({
      payload,
      batch_key: options.batchKey,
      debounce_key: options.debounceKey,
      ...(yield* jobFields(options)),
    });
    return yield* withId(ids.job.get(target.slug), findJob(target), (job_id) =>
      client.jobs.trigger({ path: { job_id }, headers, body })
    );
  });

  const triggerWorkflow = Effect.fn("strait.triggerWorkflow")(function* (
    target: Target,
    payload: unknown,
    headers: Readonly<Record<string, string>>,
    options: JobTriggerOptions
  ) {
    const body: TriggerWorkflowRequest = setOnly({
      payload,
      concurrency_key: options.concurrencyKey,
      priority: options.priority,
      ttl_secs: yield* wholeSeconds(options.ttl, "ttl"),
    });
    return yield* withId(
      ids.workflow.get(target.slug),
      findWorkflow(target),
      (workflow_id) =>
        client.workflows.trigger({ path: { workflow_id }, headers, body })
    );
  });

  /** Triggers one run, from a payload that was checked. */
  const start = Effect.fn("strait.start")(function* (
    target: Target,
    payload: unknown,
    options: JobTriggerOptions
  ) {
    const headers: Readonly<Record<string, string>> =
      options.idempotencyKey === undefined
        ? {}
        : { "Idempotency-Key": options.idempotencyKey };
    const send = target.kind === "job" ? triggerJob : triggerWorkflow;
    const answer: Partial<TriggeredJob> = yield* send(
      target,
      payload,
      headers,
      options
    );
    if (answer.id !== undefined && answer.id !== "") {
      return { ...handleOf(target, answer.id), started: true } as const;
    }
    const bufferedBy = answer.buffered === true ? "batch" : "debounce";
    if (
      target.holds === undefined &&
      options.batchKey === undefined &&
      options.debounceKey === undefined
    ) {
      return yield* straitError(
        "strait.trigger_buffered",
        `Strait took the trigger of "${target.slug}", and it has no run yet: a ${bufferedBy} of the job holds it`,
        { field: `${bufferedBy}Key` }
      );
    }
    return { started: false, bufferedBy } as const;
  });

  const trigger: Calls["trigger"] = Effect.fn("strait.trigger")(function* (
    target: Target,
    input: unknown,
    options: JobTriggerOptions = {}
  ) {
    yield* checkOptions(target, options);
    yield* checkKey(options.idempotencyKey, "idempotencyKey");
    const payload = yield* jsonToSend(
      input,
      target.input,
      `The input of the ${target.kind} "${target.slug}"`,
      "input"
    );
    return yield* start(target, payload, options);
  });

  const bulk = (target: Target, items: readonly BulkTriggerItem[]) =>
    withId(ids.job.get(target.slug), findJob(target), (job_id) =>
      client.jobs.bulkTrigger({ path: { job_id }, body: { items } })
    );

  /** Finds a target that is not known yet, so that a slug Strait does not have fails before a run starts. */
  const findFirst = Effect.fnUntraced(function* (target: Target) {
    if (!ids[target.kind].has(target.slug)) {
      yield* target.kind === "job" ? findJob(target) : findWorkflow(target);
    }
  });

  const triggerMany: Calls["triggerMany"] = Effect.fn("strait.triggerMany")(
    function* (
      target: Target,
      inputs: readonly unknown[],
      options: TriggerManyOptions = {}
    ) {
      yield* checkOptions(target, options);
      if (!Array.isArray(inputs)) {
        return yield* invalid(
          "strait.triggerMany takes a list of inputs",
          "inputs"
        );
      }
      if (options.idempotencyKey !== undefined) {
        return yield* invalid(
          "One idempotencyKey for every input would start one run. Give idempotencyKeys, a key for each",
          "idempotencyKey"
        );
      }
      const fields = yield* jobFields(options);
      const payloads = yield* Effect.forEach(inputs, (input, index) =>
        jsonToSend(
          input,
          target.input,
          `The input ${index} of the ${target.kind} "${target.slug}"`,
          `inputs.${index}`
        )
      );
      return yield* startMany(
        { bulk, find: findFirst, handleOf, random, start },
        target,
        payloads,
        options,
        fields
      );
    }
  );

  const sendEvent: Calls["sendEvent"] = Effect.fn("strait.sendEvent")(
    function* (
      event: { readonly event: string; readonly schema: unknown },
      payload: unknown,
      options: SendEventOptions = {}
    ) {
      if (
        typeof (event as { readonly event?: unknown } | undefined)?.event !==
          "string" ||
        !isSchemaInput(event.schema)
      ) {
        return yield* invalid(
          "strait.sendEvent takes an event of defineEvent, called with the parts of its key",
          "event"
        );
      }
      yield* checkKey(options.dedupeKey, "dedupeKey");
      const json = yield* jsonToSend(
        payload,
        event.schema,
        `The payload of the event "${event.event}"`,
        "payload"
      );
      const answer = yield* client.events.send({
        body: setOnly({
          key: event.event,
          payload: json,
          dedupe_key: options.dedupeKey,
        }),
      });
      return {
        duplicate: answer.duplicate === true,
        ...(answer.event_id === undefined ? {} : { eventId: answer.event_id }),
      };
    }
  );

  return { run: handleOf, sendEvent, trigger, triggerMany };
};

/**
 * `strait.app`: what `remote` makes of each slug that is asked for. Only the types know the slugs of the app, so every
 * text is taken as one, and Strait says when there is none.
 */
export const makeApp = <R>(
  remote: (target: Target) => R
): Readonly<Record<"jobs" | "workflows", Readonly<Record<string, R>>>> => {
  const bySlug = (kind: Target["kind"]): Readonly<Record<string, R>> => {
    const made = new Map<string, R>();
    return new Proxy<Record<string, R>>(
      {},
      {
        get: (_, slug) => {
          if (typeof slug !== "string") {
            return;
          }
          const known =
            made.get(slug) ?? remote({ kind, slug, holds: "unknown" });
          made.set(slug, known);
          return known;
        },
      }
    );
  };
  return { jobs: bySlug("job"), workflows: bySlug("workflow") };
};
