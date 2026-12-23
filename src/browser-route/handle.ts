/**
 * One request of a browser: who may ask, for which run, and the answer. Every check comes before the call of Strait it
 * guards, and what is refused says no more than that.
 *
 * @module
 */
import {
  Cause,
  Clock,
  Duration,
  Effect,
  Exit,
  Option,
  Result,
  Schema,
  Scope,
  Stream,
} from "effect";
import { HttpClient } from "effect/http";
import type { Run } from "../client/_generated/types";
import type { StraitError } from "../client/errors";
import { RunId } from "../client/ids";
import { openRunEvents, openRunStream } from "../client/sse";
import type { RunStatus } from "../client/status";
import { isRunEnded, RUN_STATUSES } from "../client/status";
import { cutValues } from "../log/secrets";
import { readThrown } from "../log/thrown";
import type { Target } from "../trigger/calls";
import { outputCheck } from "../workflow/authoring/schema";
import { WorkflowError } from "../workflow/authoring/workflow-error";
import type { AllowedTarget, AnyCall, RouteConfig } from "./config";
import type { ErrorWire, RunWire, TextWire, TriggerAnswer } from "./wire";
import { INVALID_OUTPUT, Query, RUN_FAILED } from "./wire";

/** A comment this often keeps a quiet stream open through a proxy, and shows a browser that is gone. */
const KEEP_ALIVE = Duration.seconds(15);
/** A stream closes after this long. The browser opens it again, and `authorize` decides again. */
const LONGEST_STREAM = Duration.minutes(15);

/** How long the slug of a job id is kept: each read of a run needs it, and a job rarely gets another one. */
const SLUG_KEPT_MS = 60_000;

/** The answer to a request that is not served. Its message goes to the browser. */
class Refused extends Schema.TaggedError<
  Refused,
  { readonly brand: unique symbol }
>()("BrowserRouteRefused", {
  code: Schema.String,
  message: Schema.String,
  status: Schema.Int,
  headers: Schema.optional(Schema.Record(Schema.String, Schema.String)),
}) {}

const refuse = (
  status: number,
  code: string,
  message: string,
  headers?: Readonly<Record<string, string>>
) =>
  Refused.make({
    status,
    code,
    message,
    ...(headers === undefined ? {} : { headers }),
  });

/** One answer for a run that does not exist, one of a job that is not allowed, and one `authorize` refused. */
const noSuchRun = () =>
  refuse(404, "not_found", "There is no such run, or you may not read it.");
const forbidden = () => refuse(403, "forbidden", "You may not do this.");
const badRequest = (message: string) => refuse(400, "bad_request", message);

const encodeJson = Schema.encodeUnknownEffect(
  Schema.fromJsonString(Schema.Unknown)
);
const decodeBody = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      slug: Schema.String,
      input: Schema.optional(Schema.Unknown),
    })
  )
);
const decodeStored = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Unknown)
);
const decodeChunk = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      chunk: Schema.optional(Schema.String),
      done: Schema.optional(Schema.Boolean),
      stream_id: Schema.optional(Schema.String),
    })
  )
);

const PLAIN = {
  "cache-control": "private, no-store",
  "x-content-type-options": "nosniff",
} as const;

const json = Effect.fnUntraced(function* (
  status: number,
  body: ErrorWire | TriggerAnswer,
  headers: Readonly<Record<string, string>> = {}
) {
  return new Response(yield* Effect.orDie(encodeJson(body)), {
    status,
    headers: { ...PLAIN, "content-type": "application/json", ...headers },
  });
});

/** Logs what the browser is not told, without the input and the known secrets. */
const report = (
  config: RouteConfig,
  what: string,
  error: unknown,
  facts: {
    readonly input?: unknown;
    readonly runId?: string;
    readonly slug?: string;
  } = {}
) => {
  const thrown = readThrown(error);
  config.log(
    {
      level: "error",
      event: "browser_call",
      message: thrown.message,
      runId: facts.runId,
      slug: facts.slug,
      code: thrown.code,
      stack: thrown.stack,
    },
    {
      lead: `The browser route ${what}: `,
      cut: (text) => cutValues(text, facts.input, "[input]"),
    }
  );
};

/**
 * Refuses a page of another site, whose request would carry the cookies of the user. A browser says where a request
 * comes from in `Sec-Fetch-Site`, or in `Origin` when it is older or the page has no TLS, and a page cannot change
 * either.
 */
const checkOrigin = (
  config: RouteConfig,
  request: Request
): Effect.Effect<void, Refused> => {
  const origin = request.headers.get("origin");
  if (origin !== null && config.origins.has(origin)) {
    return Effect.void;
  }
  const site = request.headers.get("sec-fetch-site");
  const own =
    site === null
      ? origin === null ||
        (URL.canParse(origin) &&
          new URL(origin).host === new URL(request.url).host)
      : site === "same-origin";
  return own
    ? Effect.void
    : Effect.fail(
        refuse(
          403,
          "forbidden",
          "This route takes no request of another origin. List yours in origins of createBrowserRoute()."
        )
      );
};

const JSON_TYPE = /^application\/json\s*(?:;|$)/iu;

/** Reads a body up to a limit, and stops there: a larger one is never held in memory. */
const readText = Effect.fnUntraced(function* (request: Request, most: number) {
  const tooLarge = refuse(
    413,
    "payload_too_large",
    `The body is larger than ${most} bytes.`
  );
  if (Number(request.headers.get("content-length") ?? "0") > most) {
    return yield* tooLarge;
  }
  const { body } = request;
  if (body === null) {
    return "";
  }
  let size = 0;
  const text = yield* Stream.fromReadableStream({
    evaluate: () => body,
    onError: () => badRequest("The body could not be read."),
  }).pipe(
    Stream.mapEffect((chunk) => {
      size += chunk.byteLength;
      return size > most ? Effect.fail(tooLarge) : Effect.succeed(chunk);
    }),
    Stream.decodeText(),
    Stream.mkString
  );
  return text;
});

/** Asks the function of the user. Only `true` allows, and an error of it refuses. */
const isAuthorized = Effect.fnUntraced(function* (
  config: RouteConfig,
  call: AnyCall
) {
  const { input, runId, slug } = call;
  const answer = yield* Effect.tryPromise({
    try: () => Promise.resolve(config.authorize(call)),
    catch: (cause) => ({ _tag: "AuthorizeFailed", cause }) as const,
  }).pipe(
    Effect.catch(({ cause }) =>
      Effect.gen(function* () {
        report(config, "refused a call, because authorize threw", cause, {
          input,
          slug,
          ...(runId === undefined ? {} : { runId }),
        });
        return yield* refuse(
          500,
          "internal_error",
          "The request could not be checked."
        );
      })
    )
  );
  if (answer === true) {
    return true;
  }
  config.log({
    level: "debug",
    event: "browser_call",
    message: `authorize did not allow a browser to ${call.action} "${slug}"`,
    slug,
    runId,
  });
  return false;
});

/** What the browser is told of a call of Strait that failed. The reason is logged, never sent. */
const upstream = (
  config: RouteConfig,
  facts: {
    readonly input?: unknown;
    readonly runId?: string;
    readonly slug: string;
  }
) =>
  Effect.mapError((error: StraitError) => {
    if (error.code === "strait.trigger_buffered") {
      return refuse(
        409,
        error.code,
        "The trigger was taken and has no run yet: the job holds it. Do not send it again."
      );
    }
    report(config, "got no answer from Strait", error, facts);
    if (error.status === 429) {
      return refuse(
        429,
        "rate_limited",
        "Too many requests. Try again later.",
        error.retryAfterMs === undefined
          ? undefined
          : { "retry-after": String(Math.ceil(error.retryAfterMs / 1000)) }
      );
    }
    return refuse(502, "service_unavailable", "The request failed. Try again.");
  });

/** What is wrong with an input, or nothing. A run that was started with nothing has `null` for it. */
const inputProblem = Effect.fnUntraced(function* (
  target: AllowedTarget,
  input: unknown
) {
  const checked = yield* outputCheck(target.input)(input ?? null);
  return Result.isFailure(checked) ? checked.failure : undefined;
});

const trigger = Effect.fn("strait.browserRoute.trigger")(function* (
  config: RouteConfig,
  request: Request
) {
  if (!JSON_TYPE.test(request.headers.get("content-type") ?? "")) {
    return yield* refuse(
      415,
      "bad_request",
      "A trigger is sent as application/json."
    );
  }
  const body = decodeBody(yield* readText(request, config.maxBodyBytes));
  if (Option.isNone(body)) {
    return yield* badRequest("The body is not a trigger.");
  }
  const { input, slug } = body.value;
  const target = config.allowed.get(slug);
  if (target === undefined) {
    return yield* forbidden();
  }
  const problem = yield* inputProblem(target, input);
  if (problem !== undefined) {
    // The text of the schema goes to the log: nobody was authorized yet.
    config.log(
      {
        level: "warn",
        event: "browser_call",
        message: problem,
        slug,
        code: "strait.invalid_input",
      },
      {
        lead: `A browser sent an input that does not fit the schema of "${slug}": `,
        cut: (text) => cutValues(text, input, "[input]"),
      }
    );
    return yield* refuse(
      422,
      "strait.invalid_input",
      `The input does not fit the input schema of "${slug}". The log of the server says why.`
    );
  }
  if (
    !(yield* isAuthorized(config, { action: "trigger", slug, input, request }))
  ) {
    return yield* forbidden();
  }
  // The input was checked above, so the target goes without its schema.
  const started = yield* config.calls
    .trigger({ kind: target.kind, slug }, input)
    .pipe(upstream(config, { slug, input }));
  if (!started.started) {
    return yield* refuse(
      409,
      "strait.trigger_buffered",
      "The trigger was taken and has no run yet."
    );
  }
  return yield* json(201, { id: started.id });
});

/** The slug of what a run runs. The server gives a run the id of its job or workflow, and no slug. */
const slugOf = Effect.fnUntraced(function* (config: RouteConfig, run: Run) {
  const { id, kind } = run.target;
  const key = `${kind}:${id}`;
  if (kind === "pipeline") {
    return;
  }
  const at = yield* Clock.currentTimeMillis;
  const known = config.slugs.get(key);
  if (known !== undefined && at - known.at < SLUG_KEPT_MS) {
    return known.slug;
  }
  const { slug } = yield* kind === "job"
    ? config.client.jobs.get({ path: { job_id: id as never } })
    : config.client.workflows.get({ path: { workflow_id: id as never } });
  config.slugs.set(key, { at, slug });
  return slug;
});

/** The input a run was started with, also one that is kept in object storage. */
const inputOf = Effect.fnUntraced(function* (config: RouteConfig, run: Run) {
  if (run.payload_ref === undefined) {
    return run.payload;
  }
  const bytes = yield* config.client.runs.downloadPayload({
    path: { run_id: run.id },
  });
  return Option.getOrUndefined(decodeStored(new TextDecoder().decode(bytes)));
});

const isMissing = (error: StraitError): boolean =>
  error.code === "strait.invalid_input" ||
  error.status === 400 ||
  error.status === 404 ||
  error.status === 422;

/** The run a browser asks for, when it may read it. */
const readable = Effect.fn("strait.browserRoute.readable")(function* (
  config: RouteConfig,
  request: Request,
  slug: string,
  id: string
) {
  const target = config.allowed.get(slug);
  if (target === undefined) {
    return yield* noSuchRun();
  }
  const facts = { slug, runId: id };
  const found = yield* Effect.gen(function* () {
    const run = yield* config.client.runs.get({ path: { run_id: RunId(id) } });
    const isOfTarget =
      run.target.kind === target.kind && (yield* slugOf(config, run)) === slug;
    return isOfTarget ? { run, input: yield* inputOf(config, run) } : undefined;
  }).pipe(
    Effect.catchIf(isMissing, () => Effect.undefined),
    upstream(config, facts)
  );
  if (found === undefined) {
    return yield* noSuchRun();
  }
  const { input, run } = found;
  const problem = yield* inputProblem(target, input);
  if (problem !== undefined) {
    // authorize was promised an input of the schema.
    report(
      config,
      "does not show a run whose input does not fit the schema of today",
      problem,
      { ...facts, input }
    );
    return yield* noSuchRun();
  }
  const call = { action: "read", slug, input, request, runId: run.id } as const;
  if (!(yield* isAuthorized(config, call))) {
    return yield* noSuchRun();
  }
  return { run, target };
});

/** How a run ended: its output when it fits the schema, or its error when it was declared. */
const endOf = Effect.fnUntraced(function* (
  config: RouteConfig,
  target: Target,
  id: RunId,
  status: RunStatus,
  attempt: { readonly attempt?: number }
) {
  const { kind, slug } = target;
  const facts = { slug, runId: id };
  const plain = { id, status, ...attempt };
  const failed = (type: string, message: string): RunWire => ({
    ...plain,
    error: { type, message },
  });
  // Without the schema and the errors it gives the JSON of both, which is what a browser is sent.
  const ended = yield* config.calls
    .run({ kind, slug }, id)
    .output({ timeout: "30s" })
    .pipe(Effect.result);
  if (Result.isSuccess(ended)) {
    const checked =
      target.output === undefined
        ? undefined
        : yield* outputCheck(target.output)(ended.success);
    if (checked === undefined || Result.isSuccess(checked)) {
      return { ...plain, output: ended.success } satisfies RunWire;
    }
    report(
      config,
      "does not send an output that does not fit its schema",
      cutValues(checked.failure, ended.success, "[output]"),
      facts
    );
    return failed(INVALID_OUTPUT, "The output of the run cannot be read.");
  }
  const error = ended.failure;
  if (error instanceof WorkflowError) {
    const declared = target.errors?.some(({ type }) => type === error.type);
    if (declared === true && error.type !== undefined) {
      return {
        ...plain,
        error: {
          type: error.type,
          message: error.message,
          ...(error.data === undefined ? {} : { data: error.data }),
        },
      } satisfies RunWire;
    }
    return failed(RUN_FAILED, `The run ended ${status}.`);
  }
  if (error.code === "strait.run_failed") {
    return failed(RUN_FAILED, `The run ended ${status}.`);
  }
  return yield* Effect.fail(error).pipe(upstream(config, facts));
});

const statusOf = (status: string | undefined): RunStatus | undefined =>
  RUN_STATUSES.find((known) => known === status);

const attemptOf = ({ attempt }: { readonly attempt?: number | undefined }) =>
  attempt === undefined ? {} : { attempt };

/** The run as it is, then each change of it. It ends with the run, or when the connection to Strait drops. */
const followRun = Effect.fnUntraced(function* (
  config: RouteConfig,
  target: Target,
  found: Run
) {
  const { id } = found;
  const facts = { slug: target.slug, runId: id };
  if (isRunEnded(found.status)) {
    return Stream.make(
      yield* endOf(config, target, id, found.status, attemptOf(found))
    );
  }
  const events = yield* openRunStream(config.settings, id).pipe(
    Effect.catchIf(
      (error) => error.code === "gone",
      () => Effect.succeed(undefined)
    ),
    upstream(config, facts)
  );
  // Read again now that the stream is open, so that no change falls between the two.
  const run = yield* config.client.runs
    .get({ path: { run_id: id } })
    .pipe(upstream(config, facts));
  if (isRunEnded(run.status)) {
    return Stream.make(
      yield* endOf(config, target, id, run.status, attemptOf(run))
    );
  }
  const now: RunWire = { id, status: run.status, ...attemptOf(run) };
  if (events === undefined) {
    return Stream.make(now);
  }
  const changes = events.pipe(
    Stream.mapEffect((message) => {
      const status = statusOf(message.status);
      if (status === undefined) {
        return Effect.undefined;
      }
      return isRunEnded(status)
        ? endOf(config, target, id, status, attemptOf(message))
        : Effect.succeed<RunWire>({ id, status, ...attemptOf(message) });
    }),
    Stream.filter((state) => state !== undefined),
    Stream.takeUntil(({ status }) => isRunEnded(statusOf(status) ?? "failed"))
  );
  return Stream.concat(Stream.make(now), changes);
});

/** The text that the code of a run sends while it runs. `undefined` when the run has ended. */
const followText = Effect.fnUntraced(function* (
  config: RouteConfig,
  target: Target,
  run: Run,
  name: string
) {
  if (isRunEnded(run.status)) {
    return;
  }
  const events = yield* openRunEvents(
    config.settings,
    run.id,
    "chunk-stream"
  ).pipe(
    Effect.catchIf(
      (error) => error.code === "gone",
      () => Effect.succeed(undefined)
    ),
    upstream(config, { slug: target.slug, runId: run.id })
  );
  return events?.pipe(
    Stream.map((event) => decodeChunk(event.data)),
    Stream.filter(Option.isSome),
    Stream.filter(({ value }) => (value.stream_id ?? "default") === name),
    Stream.map(
      ({ value: { chunk, done } }): TextWire => ({
        ...(chunk === undefined ? {} : { chunk }),
        ...(done === undefined ? {} : { done }),
      })
    )
  );
});

/** An event stream that holds its connection to Strait until the browser goes or the stream ends. */
const eventStream = <A extends RunWire | TextWire, E>(
  items: Stream.Stream<A, E>,
  scope: Scope.Closeable
): Response => {
  const text = items.pipe(
    Stream.mapEffect((item) => Effect.orDie(encodeJson(item))),
    Stream.map((data) => `data: ${data}\n\n`),
    // It dropped, and the reason is logged: the browser opens it again and gets the run as it is then.
    Stream.catchCause(() => Stream.empty)
  );
  const body = Stream.concat(Stream.make(": open\n\n"), text).pipe(
    Stream.merge(Stream.tick(KEEP_ALIVE).pipe(Stream.map(() => ": wait\n\n")), {
      haltStrategy: "left",
    }),
    Stream.interruptWhen(Effect.sleep(LONGEST_STREAM)),
    Stream.ensuring(Scope.close(scope, Exit.void)),
    Stream.encodeText,
    Stream.toReadableStream
  );
  return new Response(body, {
    headers: {
      ...PLAIN,
      "cache-control": "private, no-store, no-transform",
      "content-type": "text/event-stream",
      // For nginx, which holds an answer back until it has some of it.
      "x-accel-buffering": "no",
    },
  });
};

const read = Effect.fn("strait.browserRoute.read")(function* (
  config: RouteConfig,
  request: Request
) {
  const { searchParams } = new URL(request.url);
  const slug = searchParams.get(Query.slug);
  const id = searchParams.get(Query.run);
  const name = searchParams.get(Query.text);
  if (slug === null || id === null) {
    return yield* badRequest("A read names a slug and a run.");
  }
  const { run, target } = yield* readable(config, request, slug, id);
  const scope = yield* Scope.make();
  const open: Effect.Effect<
    Stream.Stream<RunWire | TextWire, Refused | StraitError> | undefined,
    Refused,
    HttpClient.HttpClient | Scope.Scope
  > =
    name === null
      ? followRun(config, target, run)
      : followText(config, target, run, name);
  const items = yield* open.pipe(
    Scope.provide(scope),
    Effect.provideService(HttpClient.HttpClient, config.http),
    Effect.onExit((exit) =>
      Exit.isSuccess(exit) && exit.value !== undefined
        ? Effect.void
        : Scope.close(scope, Exit.void)
    )
  );
  return items === undefined
    ? new Response(null, { status: 204, headers: PLAIN })
    : eventStream(items, scope);
});

/** Answers one request. It never fails: a bug of the route is logged, and answered as an error with no reason. */
export const handle = (
  config: RouteConfig,
  request: Request
): Effect.Effect<Response> =>
  Effect.gen(function* () {
    yield* checkOrigin(config, request);
    switch (request.method) {
      case "GET":
        return yield* read(config, request);
      case "POST":
        return yield* trigger(config, request);
      default:
        return yield* refuse(
          405,
          "method_not_allowed",
          "The route takes GET and POST.",
          { allow: "GET, POST" }
        );
    }
  }).pipe(
    Effect.catchTag(
      "BrowserRouteRefused",
      ({ code, headers, message, status }) =>
        json(status, { error: { code, message } }, headers)
    ),
    Effect.catchCause((cause) => {
      report(config, "failed", Cause.squash(cause));
      return json(500, {
        error: { code: "internal_error", message: "The request failed." },
      });
    })
  );
