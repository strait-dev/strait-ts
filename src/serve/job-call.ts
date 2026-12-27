/**
 * The core of `serve()`: one Web `Request` in, one `Response` out, as an Effect. It reads the call once,
 * sends a workflow call to the workflow seam, verifies a job call before any customer code runs, routes it,
 * runs the job until the call's deadline, and answers the way the dispatcher reads an answer
 * (`apps/strait/internal/dispatch/http_target.go`): the raw output, a declared error, or a status.
 *
 * @module
 */
import {
  Clock,
  DateTime,
  Duration,
  Effect,
  Option,
  Redacted,
  Schema,
} from "effect";
import type { Digest } from "effect/crypto";
import { RunId } from "../client/ids";
import { receivedBy } from "../job/batch";
import type { RunContext } from "../job/promise";
import { jsonOutput, notJsonText } from "../json-output";
import type { AttemptOf } from "../log/failures";
import { FailureReports, logFailure, workflowReports } from "../log/failures";
import type { Log } from "../log/logger";
import { cutSecrets } from "../log/secrets";
import { thrownText } from "../log/thrown";
import type { DefinitionsDocument } from "../register/definitions";
import type { StandardSchemaV1 } from "../standard-schema";
import { API_URL_HINT } from "../strait-env";
import { verifyRequest } from "../verify";
import { readAtMost } from "./body";
import {
  DESCRIBE_RUN_PREFIX,
  decodeDescribeBody,
  describeAnswer,
  isDescribeCall,
  perBuildUrl,
} from "./describe";
import type { DeclaredErrorWire } from "./protocol";
import {
  ContentType,
  DeclaredErrorWire as DeclaredErrorWireSchema,
  declaredErrorOf,
  Header,
  JOB_QUERY_PARAMETER,
  Limit,
  mediaType,
  toDeclaredErrorWire,
  ValueRef,
} from "./protocol";
import type { ValueError } from "./values";
import { readValue, uploadValue } from "./values";
import type { WorkflowCallHandler } from "./workflow-call";

/**
 * What `serve()` and `createWorker()` give `job.run` about the call: the fields of the run context that say something.
 * `defineJob` makes the whole `RunContext` of it.
 *
 * @internal
 */
export type CallContext = Pick<
  RunContext,
  | "attempt"
  | "deadline"
  | "idempotencyKey"
  | "lastCheckpoint"
  | "lastCheckpointAt"
  | "previousError"
  | "runId"
  | "secrets"
  | "signal"
  | "trace"
>;

/** How a job of `defineJob` reaches the run API of its call. Its token opens the run, so code never gets it by name. */
export interface CallAccess {
  /** `serve({ allowHttp })`, then `STRAIT_ALLOW_HTTP`. */
  readonly allowHttp: boolean;
  /** `serve({ apiUrl })`, then `STRAIT_API_URL`, then `STRAIT_BASE_URL`, or `undefined` when none is set. */
  readonly apiUrl: string | undefined;
  /** The token of the attempt (`X-Run-Token`). Redacted, so a context that is printed does not show it. */
  readonly runToken: Redacted.Redacted<string> | undefined;
  /**
   * Whether `serve()` checked the signature of the call. A signed call always carries its run token; one without
   * it lost the header on the way.
   */
  readonly signed: boolean;
}

/** `Symbol.for`, so two copies of the SDK agree. A context copied with spread keeps it. */
const CallAccessKey = Symbol.for("@strait/ts/serve/CallAccess");

/** The access of a context that `serve()` made. A worker makes the run API itself, so its context has none. */
export const callAccessOf = (ctx: object): CallAccess | undefined => {
  // Only `serve()` sets the key.
  return Reflect.get(ctx, CallAccessKey) as CallAccess | undefined;
};

/**
 * A job `serve()` can run: its slug, an optional input schema (any Standard Schema library), and the
 * function that runs it. `defineJob` returns one.
 *
 * @example
 * ```ts
 * import { serve, type ServeJob } from "@strait/ts/serve";
 *
 * const ping: ServeJob<{ readonly host: string }, string> = {
 *   slug: "ping",
 *   run: async (input) => `pong from ${input.host}`,
 * };
 * export const POST = serve({ jobs: [ping] });
 * ```
 */
export type ServeJob<I = unknown, O = unknown> = {
  /** The job's slug, as Strait knows it and as `?strait_job=` names it. */
  readonly slug: string;
  /** The public job id once a registration has mapped it, so a call is routed by `X-Job-Id` too. */
  readonly id?: string | undefined;
  /** Checks and decodes the payload before `run` sees it. */
  readonly input?: StandardSchemaV1<unknown, I> | undefined;
  /**
   * Runs the job on the input and on what the call says: the fields of `RunContext` that are values. For the calls,
   * such as `ctx.log` and `ctx.checkpoint`, use `defineJob`. Its return value is the run's
   * output; a thrown declared error is answered as one.
   */
  readonly run: (input: I, ctx: CallContext) => O | Promise<O>;
};

/**
 * Any {@link ServeJob}, whatever its input and output.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import { defineJob } from "@strait/ts";
 * import type { AnyServeJob } from "@strait/ts/serve";
 *
 * const noop = defineJob({ slug: "noop", input: Schema.Struct({}) }, async () => null);
 * const jobs: readonly AnyServeJob[] = [noop];
 * ```
 */
export type AnyServeJob = {
  readonly slug: string;
  readonly id?: string | undefined;
  readonly input?: StandardSchemaV1<unknown, unknown> | undefined;
  readonly run: (input: never, ctx: CallContext) => unknown;
};

/** What the core needs, resolved once when `serve()` is built. */
export type ServeConfig = {
  /** Whether the run API may be at a plain `http://` address that is not local. */
  readonly allowHttp: boolean;
  readonly jobs: readonly AnyServeJob[];
  /** The accepted signing secrets, or `undefined` in development with no secret: verification is skipped. */
  readonly secrets: readonly string[] | undefined;
  /** The Strait API, for large values and the run context. `undefined` when no option and no variable gives it. */
  readonly apiUrl: string | undefined;
  readonly workflowCall: WorkflowCallHandler;
  /** The code version of this deploy, worked out once and kept. */
  readonly codeVersion: Effect.Effect<string, never, Digest.Digest>;
  /** The jobs and workflows this deploy runs, as the describe call answers them. */
  readonly definitions: DefinitionsDocument;
  /** The `url` option, answered as the per-build URL as it is. */
  readonly url: string | undefined;
  /** The origin of this build as the host gives it (`VERCEL_URL` and others), read when `serve()` is built. */
  readonly hostOrigin: string | undefined;
  readonly log: Log;
  /** The signing secrets and the API key, which must not be in a log line or an answer. */
  readonly knownSecrets: readonly string[];
};

const Json = Schema.fromJsonString(Schema.Unknown);
const decodeJson = Schema.decodeUnknownEffect(Json);
const encodeJson = Schema.encodeUnknownEffect(Json);
const decodeValueRef = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ValueRef)
);
const encodeDeclaredError = Schema.encodeEffect(
  Schema.fromJsonString(DeclaredErrorWireSchema)
);
const ErrorBody = Schema.fromJsonString(
  Schema.Struct({
    error: Schema.Struct({ code: Schema.String, message: Schema.String }),
  })
);
const encodeErrorBody = Schema.encodeEffect(ErrorBody);

const textDecoder = new TextDecoder();
const textEncoder = new TextEncoder();

/** An answer with a JSON error body `{"error": {"code", "message"}}`: the call was not run, or failed. */
const errorResponse = Effect.fn("strait.serve.errorResponse")(function* (
  status: number,
  code: string,
  message: string,
  headers?: Record<string, string>
) {
  const body = yield* Effect.orDie(
    encodeErrorBody({ error: { code, message } })
  );
  return new Response(body, {
    status,
    headers: { "content-type": ContentType.json, ...headers },
  });
});

/** An answer with a declared error: Strait records its type and follows its retry choice. */
const declaredResponse = Effect.fn("strait.serve.declaredResponse")(function* (
  wire: DeclaredErrorWire
) {
  const body = yield* encodeDeclaredError(wire).pipe(
    // Data that is not JSON is left out, so the type and the retry choice still reach Strait.
    Effect.orElseSucceed(() => undefined)
  );
  const sent =
    body ??
    (yield* Effect.orDie(encodeDeclaredError({ ...wire, data: undefined })));
  const headers: Record<string, string> = {
    "content-type": ContentType.declaredError,
  };
  if (wire.retry_after_ms !== undefined) {
    headers[Header.retryAfter] = String(Math.ceil(wire.retry_after_ms / 1000));
  }
  const status = wire.retry === false ? 422 : 503;
  return new Response(sent, { status, headers });
});

const strait = (
  type: string,
  message: string,
  retry: boolean
): DeclaredErrorWire => ({ type, message, retry });

/**
 * The error of a call that needs the Strait API when `serve()` has no URL for it. A retry finds the same deploy, so
 * there is none.
 */
export const missingApiUrl = () =>
  ({
    type: "strait.missing_api_url",
    message: `serve() has no API URL, which this call needs. Pass serve({ apiUrl }), or ${API_URL_HINT}.`,
    retry: false,
  }) satisfies DeclaredErrorWire;

const integer = (value: string | null, fallback: number) => {
  const parsed = value === null ? Number.NaN : Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : fallback;
};

/** Headers whose values say nothing of the customer, or are in every log entry anyway. */
const PLAIN_HEADERS: ReadonlySet<string> = new Set([
  "x-run-id",
  Header.jobId,
  Header.attempt,
  Header.deadline,
  Header.contentType,
  Header.traceparent,
  Header.tracestate,
  Header.sentryTrace,
  Header.baggage,
  // The message of the attempt before: a job that fails twice for one reason must not lose it.
  Header.previousError,
  "accept",
  "accept-encoding",
  "accept-language",
  "connection",
  "content-length",
  "host",
  "user-agent",
]);

/** The attempt of a call, for its log entry: its secrets, and the header values that must not be printed. */
const attemptOf = (
  kind: AttemptOf["kind"],
  slug: string,
  headers: Headers
): AttemptOf => ({
  kind,
  slug,
  runId: headers.get("x-run-id") ?? "",
  attempt: integer(headers.get(Header.attempt), 1),
  secrets: [
    headers.get(Header.runToken) ?? "",
    ...Object.values(secretsOf(headers)),
  ],
  headers: [...headers]
    .filter(([name]) => !PLAIN_HEADERS.has(name))
    .map(([, value]) => value),
});

const CallHead = Schema.fromJsonString(
  Schema.Struct({ workflow: Schema.String })
);
const decodeCallHead = Schema.decodeUnknownOption(CallHead);

const secretsOf = (headers: Headers) => {
  const secrets: Record<string, string> = {};
  headers.forEach((value, name) => {
    if (
      name.startsWith(Header.secretPrefix) &&
      name.length > Header.secretPrefix.length
    ) {
      secrets[name.slice(Header.secretPrefix.length)] = value;
    }
  });
  return secrets;
};

const optional = (value: string | null) =>
  value === null || value === "" ? undefined : value;

const route = (jobs: readonly AnyServeJob[], request: Request) => {
  const slug = new URL(request.url).searchParams.get(JOB_QUERY_PARAMETER);
  if (slug !== null) {
    return { job: jobs.find((job) => job.slug === slug), named: slug };
  }
  const jobId = optional(request.headers.get(Header.jobId));
  const byId =
    jobId === undefined ? undefined : jobs.find((job) => job.id === jobId);
  if (byId !== undefined) {
    return { job: byId, named: jobId };
  }
  return { job: jobs.length === 1 ? jobs[0] : undefined, named: jobId };
};

/** The payload bytes of the call: the body, or the value its reference points to. */
const payloadBytes = Effect.fn("strait.serve.payloadBytes")(function* (
  config: ServeConfig,
  request: Request,
  body: Uint8Array,
  runId: string
) {
  if (
    mediaType(request.headers.get(Header.contentType)) !== ContentType.valueRef
  ) {
    return body;
  }
  const ref = yield* decodeValueRef(textDecoder.decode(body)).pipe(
    Effect.mapError(() =>
      strait(
        "strait.invalid_call",
        "The payload reference of the call is not a value reference.",
        false
      )
    )
  );
  const { apiUrl } = config;
  if (apiUrl === undefined) {
    return yield* Effect.fail(missingApiUrl());
  }
  return yield* readValue(
    { apiUrl, runId, runToken: optional(request.headers.get(Header.runToken)) },
    ref
  ).pipe(
    Effect.mapError((error: ValueError) =>
      strait(error.code, error.message, true)
    )
  );
});

/** What a job call has read so far, and the attempt its log entry is about. */
interface Seen {
  readonly attempt: AttemptOf;
  input?: unknown;
}

/** Decodes the payload and checks it against the job's input schema. */
const decodeInput = Effect.fn("strait.serve.decodeInput")(function* (
  job: AnyServeJob,
  bytes: Uint8Array,
  seen: Seen
) {
  const raw =
    bytes.length === 0
      ? undefined
      : yield* decodeJson(textDecoder.decode(bytes)).pipe(
          Effect.mapError(() =>
            strait(
              "strait.invalid_input",
              `The payload of job "${job.slug}" is not JSON. Trigger the job with a JSON payload.`,
              false
            )
          )
        );
  seen.input = raw;
  const schema = receivedBy(job) ?? job.input;
  if (schema === undefined) {
    return raw;
  }
  const result = yield* Effect.tryPromise({
    try: () => Promise.resolve(schema["~standard"].validate(raw)),
    catch: () =>
      strait(
        "strait.invalid_input",
        `The input schema of job "${job.slug}" threw while checking the payload.`,
        false
      ),
  });
  if (result.issues !== undefined) {
    const paths = result.issues.map((issue) =>
      (issue.path ?? [])
        .map((part) => String(typeof part === "object" ? part.key : part))
        .join(".")
    );
    return yield* Effect.fail({
      ...strait(
        "strait.invalid_input",
        `The payload of job "${job.slug}" does not match its input schema at: ${paths.map((path) => path || "(root)").join(", ")}. Trigger the job with a payload of that shape.`,
        false
      ),
      data: { paths },
    } satisfies DeclaredErrorWire);
  }
  return result.value;
});

/** A job threw or rejected; `cause` is what it threw. */
class JobThrew extends Schema.TaggedError<
  JobThrew,
  { readonly brand: unique symbol }
>()("JobThrew", { cause: Schema.Unknown }) {}

const report = (
  config: ServeConfig,
  seen: Seen,
  failure: Parameters<typeof logFailure>[2]
): void => {
  logFailure(config.log, { ...seen.attempt, input: seen.input }, failure);
};

const failureOf = (
  config: ServeConfig,
  seen: Seen,
  thrown: unknown
): Effect.Effect<Response> => {
  const declared = declaredErrorOf(thrown);
  const wire =
    declared === undefined ? undefined : toDeclaredErrorWire(declared);
  report(config, seen, { error: thrown, code: wire?.type });
  if (wire !== undefined) {
    return declaredResponse(wire);
  }
  const message =
    thrown instanceof Error
      ? `${thrown.name}: ${thrown.message}`
      : `The job threw a value that is not an Error: ${thrownText(thrown)}`;
  const safe = cutSecrets(message, [
    ...config.knownSecrets,
    ...seen.attempt.secrets,
  ]);
  return errorResponse(500, "strait.job_failed", safe.slice(0, 1024));
};

/** The answer of a job's output: inline JSON, or a value reference above the inline limit. */
const outputResponse = Effect.fn("strait.serve.outputResponse")(function* (
  config: ServeConfig,
  request: Request,
  runId: string,
  output: unknown
) {
  if (output === undefined) {
    return new Response(null, { status: 200 });
  }
  const text = yield* Effect.fromResult(jsonOutput(output)).pipe(
    Effect.mapError((why) => notJsonText("job", why)),
    Effect.flatMap((json) =>
      encodeJson(json).pipe(
        Effect.mapError(() =>
          notJsonText("job", {
            place: "output",
            reason: "it cannot be written as JSON",
          })
        )
      )
    ),
    Effect.mapError((message) => strait("strait.not_json", message, false))
  );
  const bytes = textEncoder.encode(text);
  if (bytes.length <= Limit.inlineAnswerBytes) {
    return new Response(bytes, {
      status: 200,
      headers: { "content-type": ContentType.json },
    });
  }
  const { apiUrl } = config;
  if (apiUrl === undefined) {
    return yield* Effect.fail(missingApiUrl());
  }
  const stored = yield* uploadValue(
    { apiUrl, runId, runToken: optional(request.headers.get(Header.runToken)) },
    bytes
  ).pipe(Effect.result);
  if (stored._tag === "Failure") {
    return yield* Effect.fail(
      strait(
        stored.failure.code,
        stored.failure.message,
        stored.failure.code !== "strait.value_too_large"
      )
    );
  }
  const ref = yield* Effect.orDie(
    Schema.encodeEffect(Schema.fromJsonString(ValueRef))(stored.success)
  );
  return new Response(ref, {
    status: 200,
    headers: { "content-type": ContentType.valueRef },
  });
});

/** Runs one job call that has been verified and routed. */
const runJob = Effect.fn("strait.serve.runJob")(function* (
  config: ServeConfig,
  request: Request,
  body: Uint8Array,
  job: AnyServeJob,
  runId: string,
  idempotencyKey: string,
  deadline: DateTime.Utc | undefined,
  seen: Seen
) {
  const remaining =
    deadline === undefined
      ? undefined
      : DateTime.toEpochMillis(deadline) - (yield* Clock.currentTimeMillis);
  if (remaining !== undefined && remaining <= 0) {
    return yield* Effect.fail(
      strait(
        "strait.deadline_exceeded",
        "The call's deadline (Strait-Deadline) passed before the job started.",
        true
      )
    );
  }

  const bytes = yield* payloadBytes(config, request, body, runId);
  const input = yield* decodeInput(job, bytes, seen);
  const { headers } = request;
  const lastCheckpoint = yield* decodeJson(
    headers.get(Header.lastCheckpoint) ?? ""
  ).pipe(Effect.orElseSucceed(() => undefined));
  const { apiUrl } = config;
  const runToken = optional(headers.get(Header.runToken));
  const access: CallAccess = {
    allowHttp: config.allowHttp,
    apiUrl,
    signed: config.secrets !== undefined,
    runToken: runToken === undefined ? undefined : Redacted.make(runToken),
  };
  const context = (
    signal: AbortSignal
  ): CallContext & { readonly [CallAccessKey]: CallAccess } => ({
    [CallAccessKey]: access,
    runId: RunId(runId),
    attempt: integer(headers.get(Header.attempt), 1),
    idempotencyKey,
    deadline: deadline === undefined ? undefined : DateTime.toDateUtc(deadline),
    signal,
    secrets: secretsOf(headers),
    previousError: optional(headers.get(Header.previousError)),
    lastCheckpoint,
    lastCheckpointAt: optional(headers.get(Header.checkpointAt)),
    trace: {
      traceparent: optional(headers.get(Header.traceparent)),
      tracestate: optional(headers.get(Header.tracestate)),
      sentryTrace: optional(headers.get(Header.sentryTrace)),
      baggage: optional(headers.get(Header.baggage)),
    },
  });

  const run = job.run as (input: unknown, ctx: CallContext) => unknown;
  const ran = Effect.tryPromise({
    try: (signal) => Promise.resolve(run(input, context(signal))),
    catch: (cause) => JobThrew.make({ cause }),
  });
  const timed =
    remaining === undefined
      ? Effect.asSome(ran)
      : Effect.timeoutOption(ran, Duration.millis(remaining));
  const outcome = yield* Effect.result(timed);
  if (outcome._tag === "Failure") {
    return yield* failureOf(config, seen, outcome.failure.cause);
  }
  if (Option.isNone(outcome.success)) {
    return yield* Effect.fail(
      strait(
        "strait.deadline_exceeded",
        `Job "${job.slug}" was stopped at the call's deadline (Strait-Deadline). Long work belongs on a worker, or split it into steps.`,
        true
      )
    );
  }
  return yield* outputResponse(config, request, runId, outcome.success.value);
});

/** Verifies, routes and runs one job call. */
const jobCall = Effect.fn("strait.serve.jobCall")(function* (
  config: ServeConfig,
  request: Request,
  body: Uint8Array
) {
  const runId = optional(request.headers.get("x-run-id"));
  if (config.secrets !== undefined) {
    if (runId === undefined) {
      return yield* errorResponse(
        401,
        "strait.missing_run_id",
        "The request has no X-Run-Id header, so it is not a job call from Strait. Only Strait can call this endpoint."
      );
    }
    const refused = yield* verifyRequest(
      { headers: request.headers, body },
      config.secrets
    ).pipe(
      Effect.as(undefined),
      Effect.catchTag("SignatureRefusal", (error) =>
        errorResponse(401, error.code, error.message)
      )
    );
    if (refused !== undefined) {
      return refused;
    }
  }
  if (runId === undefined) {
    return yield* errorResponse(
      400,
      "strait.invalid_call",
      "The call has no X-Run-Id header."
    );
  }
  const idempotencyKey = optional(request.headers.get(Header.idempotencyKey));
  if (idempotencyKey === undefined) {
    return yield* errorResponse(
      400,
      "strait.invalid_call",
      "The call has no Strait-Idempotency-Key header."
    );
  }
  const deadlineHeader = optional(request.headers.get(Header.deadline));
  const deadline =
    deadlineHeader === undefined
      ? undefined
      : DateTime.make(deadlineHeader).pipe(Option.map(DateTime.toUtc));
  if (deadline !== undefined && Option.isNone(deadline)) {
    return yield* errorResponse(
      400,
      "strait.invalid_call",
      "Strait-Deadline is not an RFC 3339 time."
    );
  }

  const { job, named } = route(config.jobs, request);
  if (job === undefined) {
    const known = config.jobs.map((each) => each.slug).join(", ") || "none";
    return yield* errorResponse(
      404,
      "strait.unknown_job",
      named === undefined
        ? `The call does not name a job and this handler serves ${config.jobs.length}. Register each job with its endpoint URL ending in ?${JOB_QUERY_PARAMETER}=<slug>. Served: ${known}.`
        : `This handler serves no job "${named}". Pass it to serve({ jobs }), or fix the job's endpoint URL. Served: ${known}.`
    );
  }

  const seen: Seen = { attempt: attemptOf("job", job.slug, request.headers) };
  return yield* runJob(
    config,
    request,
    body,
    job,
    runId,
    idempotencyKey,
    deadline === undefined ? undefined : deadline.value,
    seen
  ).pipe(
    Effect.catch((wire: DeclaredErrorWire) => {
      // Made by the SDK: it names fields and never a value.
      report(config, seen, {
        error: wire,
        code: wire.type,
        message: wire.message,
      });
      return declaredResponse(wire);
    })
  );
});

/** One request to `serve()`, end to end. It never fails: every failure is an answer. */
/**
 * The describe call: verified like any call, then answered with what this deploy runs. A describe call whose run id
 * does not start with `dsc_`, or whose body is not `{"type":"describe"}`, is refused with 400.
 */
const describeCall = Effect.fn("strait.serve.describeCall")(function* (
  config: ServeConfig,
  request: Request,
  body: Uint8Array
) {
  const runId = optional(request.headers.get("x-run-id"));
  if (config.secrets !== undefined) {
    if (runId === undefined) {
      return yield* errorResponse(
        401,
        "strait.missing_run_id",
        "The request has no X-Run-Id header, so it is not a call from Strait. Only Strait can call this endpoint."
      );
    }
    const refused = yield* verifyRequest(
      { headers: request.headers, body },
      config.secrets
    ).pipe(
      Effect.as(undefined),
      Effect.catchTag("SignatureRefusal", (error) =>
        errorResponse(401, error.code, error.message)
      )
    );
    if (refused !== undefined) {
      return refused;
    }
  }
  if (runId === undefined || !runId.startsWith(DESCRIBE_RUN_PREFIX)) {
    return yield* errorResponse(
      400,
      "strait.invalid_call",
      `A describe call has an X-Run-Id that starts with ${DESCRIBE_RUN_PREFIX}.`
    );
  }
  const decoded = yield* decodeDescribeBody(textDecoder.decode(body)).pipe(
    Effect.option
  );
  if (Option.isNone(decoded)) {
    return yield* errorResponse(
      400,
      "strait.invalid_call",
      'A describe call has the body {"type":"describe"}.'
    );
  }
  const answer = describeAnswer({
    codeVersion: yield* config.codeVersion,
    definitions: config.definitions,
    url: perBuildUrl(config.url, config.hostOrigin, request.url),
  });
  const text = yield* Effect.orDie(encodeJson(answer));
  return new Response(text, {
    status: 200,
    headers: { "content-type": ContentType.json },
  });
});

export const handle = Effect.fn("strait.serve")(function* (
  config: ServeConfig,
  request: Request
) {
  if (request.method.toUpperCase() !== "POST") {
    return yield* errorResponse(
      405,
      "strait.method_not_allowed",
      "Strait calls this endpoint with POST only.",
      {
        allow: "POST",
      }
    );
  }
  const body = yield* Effect.option(readAtMost(request, Limit.callBytes));
  if (Option.isNone(body)) {
    return yield* errorResponse(
      413,
      "strait.call_too_large",
      `The body is larger than ${Limit.callBytes} bytes or could not be read. Strait sends a large payload as a value reference.`
    );
  }
  if (isDescribeCall(request.headers)) {
    return yield* describeCall(config, request, body.value);
  }
  // The describe header is not signed but the run id is: a signed describe call sent again without the header
  // must not run a job or a workflow.
  if ((request.headers.get("x-run-id") ?? "").startsWith(DESCRIBE_RUN_PREFIX)) {
    return yield* errorResponse(
      400,
      "strait.invalid_call",
      `A call whose X-Run-Id starts with ${DESCRIBE_RUN_PREFIX} is a describe call and must carry X-Strait-Call: describe.`
    );
  }
  if (
    mediaType(request.headers.get(Header.contentType)) ===
    ContentType.workflowCall
  ) {
    const attempt = attemptOf("workflow", "", request.headers);
    const reports = workflowReports(
      config.log,
      {
        ...attempt,
        // Only a call that failed after its checks asks for it.
        slugOf: () =>
          Option.match(decodeCallHead(textDecoder.decode(body.value)), {
            onNone: () => "",
            onSome: (head) => head.workflow,
          }),
      },
      () => config.knownSecrets
    );
    return yield* config
      .workflowCall({
        headers: request.headers,
        body: body.value,
        secrets: config.secrets,
      })
      .pipe(Effect.provideService(FailureReports, reports));
  }
  return yield* jobCall(config, request, body.value);
});
