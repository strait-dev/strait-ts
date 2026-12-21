/**
 * The HTTP intake: the workflow call of `serve()`. It checks a call in the order of the protocol (section 2) before
 * any customer code runs: the signature and its time window, the body against the signed headers, the protocol
 * version, the body, a call that came before, the workflow and the code version. Then it runs the call against the
 * Strait API with the run token of the call and answers with the outcome.
 *
 * @module
 */
import { Clock, Effect, Redacted, Result, Schema } from "effect";
import type { Digest } from "effect/crypto";
import type {
  RefusalFields,
  WorkflowCallHandler,
  WorkflowCallRequest,
  WorkflowRefusal,
} from "../../serve/workflow-call";
import { refusalResponse, verifyWorkflowCall } from "../../serve/workflow-call";
import { httpRunLink } from "../adapters/http-link";
import type { WorkflowCode } from "../core/call";
import { executeCall } from "../core/call";
import { Limits, PROTOCOL_VERSION } from "../protocol/limits";
import { Call, Outcome } from "../protocol/wire";

/** What the intake serves. @internal */
export interface HttpIntakeOptions {
  /** The Strait API, for the saves, the pages of the journal and the values. */
  readonly apiUrl: string;
  /**
   * The code version this endpoint runs, worked out once (it may be the hash of the definitions). Left out, it runs
   * every version Strait calls.
   */
  readonly codeVersion: Effect.Effect<string, never, Digest.Digest> | undefined;
  /** The code of each workflow, by name. */
  readonly workflows: ReadonlyMap<string, WorkflowCode>;
}

/** The content type of an outcome. */
export const OUTCOME_CONTENT_TYPE =
  "application/vnd.strait.workflow-outcome+json";

/** The fields of a call that are checked before the rest: they say which run it is and which version it speaks. */
const Head = Schema.fromJsonString(
  Schema.Struct({
    protocol: Schema.String,
    run_id: Schema.String,
    deadline: Schema.optionalKey(Schema.String),
    idempotency_key: Schema.optionalKey(Schema.String),
  })
);
const decodeHead = Schema.decodeUnknownEffect(Head);
const decodeCall = Schema.decodeUnknownEffect(Schema.fromJsonString(Call));
const encodeOutcome = Schema.encodeEffect(Schema.fromJsonString(Outcome));

const CLAIM_MEMORY_SIZE = 10_000;
const CLAIM_MEMORY_MS = 600_000;

/**
 * The (run, claim) pairs that this endpoint accepted, so that a call captured inside the time window is refused when
 * it comes again. It holds at most `size` pairs, each for `ttl` milliseconds. A clock that goes back keeps them longer.
 */
class Claims {
  private readonly at = new Map<string, number>();
  private readonly size: number;
  private readonly ttl: number;

  constructor(size: number, ttl: number) {
    this.size = size;
    this.ttl = ttl;
  }

  seen(key: string, now: number): boolean {
    this.forget(now);
    return this.at.has(key);
  }

  remember(key: string, now: number): void {
    this.forget(now);
    if (this.at.size >= this.size) {
      const oldest = this.at.keys().next();
      if (oldest.done !== true) {
        this.at.delete(oldest.value);
      }
    }
    this.at.set(key, now);
  }

  private forget(now: number): void {
    for (const [key, at] of this.at) {
      if (now - at < this.ttl) {
        return;
      }
      this.at.delete(key);
    }
  }
}

const utf8 = new TextDecoder("utf-8", { fatal: true });

/** The text of the body, or nothing when it is not UTF-8. */
const textOf = (body: Uint8Array): Result.Result<string, string> =>
  Result.try({
    try: () => utf8.decode(body),
    catch: () => "the body is not UTF-8",
  });

/** The outcome as the answer: 200 and the outcome, its message cut to the limit. */
const answer = (outcome: Outcome): Effect.Effect<Response> =>
  encodeOutcome(
    outcome.message === undefined
      ? outcome
      : {
          ...outcome,
          message: [...outcome.message]
            .slice(0, Limits.messageCharacters)
            .join(""),
        }
  ).pipe(
    Effect.orElseSucceed(
      () =>
        `{"protocol":"${PROTOCOL_VERSION}","outcome":"stopped","message":"the outcome could not be written"}`
    ),
    Effect.map(
      (body) =>
        new Response(body, {
          status: 200,
          headers: { "content-type": OUTCOME_CONTENT_TYPE },
        })
    )
  );

const VERSION = /^(?<major>\d+)\.(?<minor>\d+)$/u;

/** Whether a protocol version is newer than the one this client speaks. Text that is no version is not newer. */
const isNewer = (version: string): boolean => {
  const given = VERSION.exec(version)?.groups;
  const own = VERSION.exec(PROTOCOL_VERSION)?.groups;
  if (given === undefined || own === undefined) {
    return false;
  }
  const major = Number(given.major) - Number(own.major);
  return major === 0 ? Number(given.minor) > Number(own.minor) : major > 0;
};

/** A header that, when Strait sent it, must be a copy of the field of the body. */
const differs = (
  headers: Headers,
  name: string,
  field: string | undefined
): boolean => {
  const header = headers.get(name);
  return header !== null && header !== "" && header !== field;
};

const refuse = (
  refusal: WorkflowRefusal,
  message?: string,
  fields?: RefusalFields
): Effect.Effect<Response> => refusalResponse(refusal, message, fields);

/**
 * The call of a request, checked in the order of the protocol up to its body: the signature, the body against the
 * signed headers, the protocol version and the body. A request that fails a check is its refusal.
 */
const readCall = Effect.fn("strait.workflow.serve.read")(function* (
  request: WorkflowCallRequest
) {
  const refused = yield* verifyWorkflowCall(request);
  if (refused !== undefined) {
    return refused;
  }
  const text = textOf(request.body);
  if (Result.isFailure(text)) {
    return yield* refuse("invalid_call", "The body of the call is not UTF-8.");
  }
  const head = yield* decodeHead(text.success).pipe(Effect.result);
  if (Result.isFailure(head)) {
    return yield* refuse("invalid_call", "The body is not a call.");
  }
  const { headers } = request;
  if (
    differs(headers, "x-run-id", head.success.run_id) ||
    differs(headers, "strait-deadline", head.success.deadline) ||
    differs(headers, "strait-idempotency-key", head.success.idempotency_key)
  ) {
    return yield* refuse("invalid_signature");
  }
  const { protocol } = head.success;
  if (protocol !== PROTOCOL_VERSION) {
    const fix = isNewer(protocol)
      ? `Update @strait/ts to a version that speaks protocol ${protocol}.`
      : `Update the Strait server, or use a version of @strait/ts that speaks protocol ${protocol}.`;
    return yield* refuse(
      "protocol_unsupported",
      `This @strait/ts speaks workflow protocol ${PROTOCOL_VERSION} only, and the call is of protocol ${protocol}. ${fix}`,
      { minimum_version: PROTOCOL_VERSION, maximum_version: PROTOCOL_VERSION }
    );
  }
  const decoded = yield* decodeCall(text.success).pipe(Effect.result);
  if (Result.isFailure(decoded)) {
    return yield* refuse(
      "invalid_call",
      `The body is not a call of protocol ${PROTOCOL_VERSION}: ${decoded.failure.message}`
    );
  }
  return decoded.success;
});

/**
 * The workflow call handler of `serve()` for these workflows.
 *
 * @internal
 */
export const httpIntake = (options: HttpIntakeOptions): WorkflowCallHandler => {
  const claims = new Claims(CLAIM_MEMORY_SIZE, CLAIM_MEMORY_MS);

  return Effect.fn("strait.workflow.serve")(function* (
    request: WorkflowCallRequest
  ) {
    const received = yield* Clock.currentTimeMillis;
    const call = yield* readCall(request);
    if (call instanceof Response) {
      return call;
    }
    const claim = `${call.run_id}\u0000${call.claim}`;
    if (claims.seen(claim, received)) {
      return yield* refuse(
        "duplicate_call",
        "This claim of the run was called before."
      );
    }
    const code = options.workflows.get(call.workflow);
    if (code === undefined) {
      return yield* refuse(
        "unknown_workflow",
        "This serve() handler does not serve the workflow of the call. Pass the workflow to serve({ workflows }) and register the code version again."
      );
    }
    const running =
      options.codeVersion === undefined
        ? undefined
        : yield* options.codeVersion;
    if (running !== undefined && call.code_version !== running) {
      return yield* refuse(
        "version_gone",
        `This handler runs the code version "${running}". Strait moves the run to a handler of its version, or holds it, as the workflow's version_gone_policy says.`,
        { code_version: running }
      );
    }
    claims.remember(claim, received);
    const services = yield* httpRunLink({
      api: options.apiUrl,
      runId: call.run_id,
      token: Redacted.make(request.headers.get("x-run-token") ?? ""),
    });
    const outcome = yield* executeCall(call, code, received).pipe(
      Effect.provide(services)
    );
    return yield* answer(outcome);
  });
};
