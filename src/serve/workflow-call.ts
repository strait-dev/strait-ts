/**
 * The seam for the workflow call. A call with the content type `application/vnd.strait.workflow-call+json`
 * comes here instead of the job call. The workflow module (`src/workflow/intake/http.ts`) provides the
 * handler that runs it; a `serve()` without workflows uses {@link refuseWorkflowCall}, which verifies the
 * call and refuses it, so no customer code runs.
 *
 * Every answer here is a workflow protocol answer: an outcome, or a 4xx with the header `Strait-Refusal`
 * and a body of `protocol/workflow/v1/schemas/refusal.json`.
 *
 * @module
 */
import { Effect, Schema } from "effect";
import type { Digest, Mac } from "effect/crypto";
import type { HttpClient } from "effect/http";
import type { SignatureRefusal } from "../verify";
import { verifyRequest } from "../verify";
import { WORKFLOW_PROTOCOL } from "./protocol-version";

export { WORKFLOW_PROTOCOL } from "./protocol-version";

/** A workflow call as the seam receives it: the verified-or-not request, read once. */
export type WorkflowCallRequest = {
  readonly headers: Headers;
  readonly body: Uint8Array;
  /** The endpoint signing secrets, or `undefined` in development with no secret (verification skipped). */
  readonly secrets: readonly string[] | undefined;
};

/** The services `serve()` provides to a call: WebCrypto HMAC and SHA-256, and an HTTP client for the run API. */
export type ServeServices = Mac.Mac | Digest.Digest | HttpClient.HttpClient;

/** Runs one workflow call and answers it. It never fails: every failure is an answer. */
export type WorkflowCallHandler = (
  call: WorkflowCallRequest
) => Effect.Effect<Response, never, ServeServices>;

/** A refusal of the workflow protocol: no customer code ran. */
export type WorkflowRefusal =
  | "invalid_signature"
  | "stale_signature"
  | "invalid_call"
  | "protocol_unsupported"
  | "unknown_workflow"
  | "duplicate_call"
  | "version_gone";

const refusalStatus: Record<WorkflowRefusal, number> = {
  invalid_signature: 401,
  stale_signature: 401,
  invalid_call: 400,
  protocol_unsupported: 400,
  unknown_workflow: 404,
  duplicate_call: 409,
  version_gone: 410,
};

const RefusalBody = Schema.fromJsonString(
  Schema.Struct({
    protocol: Schema.String,
    refusal: Schema.String,
    message: Schema.optionalKey(Schema.String),
    code_version: Schema.optionalKey(Schema.String),
    minimum_version: Schema.optionalKey(Schema.String),
    maximum_version: Schema.optionalKey(Schema.String),
  })
);

/** The one field of a call the refusal reads: the code version Strait asks for. */
const CallVersion = Schema.fromJsonString(
  Schema.Struct({ code_version: Schema.optionalKey(Schema.String) })
);

const decodeCallVersion = Schema.decodeUnknownEffect(CallVersion);

/** The fields a refusal may carry besides its message: the code version of `version_gone`, and the versions of the protocol this client speaks. */
export type RefusalFields = {
  readonly code_version?: string;
  readonly minimum_version?: string;
  readonly maximum_version?: string;
};

const encodeRefusal = Schema.encodeEffect(RefusalBody);

/** The answer of a refusal, as `protocol/workflow/v1/schemas/refusal.json` gives it. */
export const refusalResponse = Effect.fn("strait.serve.refusalResponse")(
  function* (
    refusal: WorkflowRefusal,
    message?: string,
    fields: RefusalFields = {}
  ) {
    const body = yield* Effect.orDie(
      encodeRefusal({
        protocol: WORKFLOW_PROTOCOL,
        refusal,
        ...(message === undefined ? {} : { message: message.slice(0, 1024) }),
        ...fields,
      })
    );
    return new Response(body, {
      status: refusalStatus[refusal],
      headers: {
        "content-type": "application/json",
        "strait-refusal": refusal,
        "strait-protocol": WORKFLOW_PROTOCOL,
      },
    });
  }
);

const signatureRefusal = (error: SignatureRefusal): WorkflowRefusal =>
  error.reason === "stale" ? "stale_signature" : "invalid_signature";

/**
 * Verifies a workflow call the way the protocol says (section 2): a call with no run id, no secret or a
 * bad signature is `invalid_signature`, one outside the time window `stale_signature`. It gives the
 * refusal answer, or `undefined` when the call may go on.
 */
export const verifyWorkflowCall = Effect.fn("strait.serve.verifyWorkflowCall")(
  function* (call: WorkflowCallRequest) {
    if (call.secrets === undefined) {
      return;
    }
    if ((call.headers.get("x-run-id") ?? "") === "") {
      return yield* refusalResponse(
        "invalid_signature",
        "The call has no X-Run-Id header."
      );
    }
    return yield* verifyRequest(
      { headers: call.headers, body: call.body },
      call.secrets
    ).pipe(
      Effect.as(undefined),
      Effect.catchTag("SignatureRefusal", (error) =>
        refusalResponse(signatureRefusal(error), error.message)
      )
    );
  }
);

/**
 * The workflow call handler of a `serve()` that serves no workflows. A call that verifies is refused: as
 * `version_gone`, with the code version this deploy runs, when it asks for another code version; else as
 * `unknown_workflow`. No customer code runs.
 */
export const refuseWorkflowCallFor = (
  codeVersion: Effect.Effect<string, never, Digest.Digest> | undefined
): WorkflowCallHandler =>
  Effect.fn("strait.serve.refuseWorkflowCall")(function* (call) {
    const refused = yield* verifyWorkflowCall(call);
    if (refused !== undefined) {
      return refused;
    }
    const asked = yield* decodeCallVersion(
      new TextDecoder().decode(call.body)
    ).pipe(
      Effect.map((body) => body.code_version),
      Effect.orElseSucceed(() => undefined)
    );
    const running = codeVersion === undefined ? undefined : yield* codeVersion;
    if (running !== undefined && asked !== undefined && asked !== running) {
      return yield* refusalResponse(
        "version_gone",
        `This deploy runs code version ${running}, not ${asked}.`,
        { code_version: running }
      );
    }
    return yield* refusalResponse(
      "unknown_workflow",
      "This serve() handler serves no workflows. Pass the workflow to serve({ workflows }) and register the code version again."
    );
  });

/** {@link refuseWorkflowCallFor} a `serve()` with no code version. */
export const refuseWorkflowCall: WorkflowCallHandler =
  refuseWorkflowCallFor(undefined);
