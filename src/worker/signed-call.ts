/**
 * The signature of a workflow call. A worker with a worker signing secret runs only the workflow calls that Strait
 * signed with it: `signed_call` holds the encoded call, and the worker runs what those bytes say and nothing beside
 * them. The rules and their order are those of "Signed workflow calls" in `contracts/protocol/worker/v1/README.md`.
 * The signature of a job is another one, with another secret (`signature.ts`).
 *
 * @module
 */
import { fromBinary } from "@bufbuild/protobuf";
import { Clock, Effect, Redacted, Result, Schema } from "effect";

import { CLAIM_MEMORY_MS, Claims } from "../claims";
import { isFreshTimestamp, signatureMatches } from "../verify/index";
import type { TaskAssignment } from "./_generated/worker/v1/worker_pb";
import {
  RunKind,
  TaskAssignmentSchema,
} from "./_generated/worker/v1/worker_pb";

const SECRET =
  "STRAIT_WORKER_SIGNING_SECRET, or the workerSigningSecret option,";

/** What each refusal says. The names are those of the protocol. */
const REFUSALS = {
  unsigned: `The workflow call has no signature, and this worker takes only signed ones. Fix: make the signing secret of workers in Strait for the environment of the API key of this worker, and use Strait server 2.1.0 or later. A worker without ${SECRET} does not check workflow calls`,
  invalid_signature: `The signature of the workflow call does not match. Fix: set ${SECRET} to the whole signing secret of workers that Strait showed, for the environment of the API key of this worker; while it rotates, the new one or both. It is not the secret of jobs`,
  stale_signature:
    "The workflow call was signed more than 300 seconds from the clock of this host. Fix: sync the clock of this host (NTP)",
  invalid_call:
    "The signed bytes are not the workflow call of this run. Fix: update @strait/ts and the Strait server",
  duplicate_call:
    "The worker already took this workflow call, and runs it only once. Strait starts the next attempt with a new call",
} as const;

/** Why a worker refused a workflow call. */
export type SignedCallReason = keyof typeof REFUSALS;

/** A workflow call the worker does not run. Its message starts with the reason, as the protocol asks. */
export class SignedCallRefusal extends Schema.TaggedError<
  SignedCallRefusal,
  { readonly brand: unique symbol }
>()("SignedCallRefusal", {
  /** The code of its log entry. */
  code: Schema.String,
  message: Schema.String,
}) {
  static of(reason: SignedCallReason): SignedCallRefusal {
    return new SignedCallRefusal({
      code: `strait.${reason}`,
      message: `${reason}: ${REFUSALS[reason]}`,
    });
  }
}

/** Any sign of a workflow call is enough, so that none gets past the check as the call of a job. */
const isWorkflowCall = (assignment: TaskAssignment): boolean =>
  assignment.runKind === RunKind.WORKFLOW ||
  assignment.workflowCall !== undefined ||
  assignment.signedCall !== undefined;

/** The call in the signed bytes, when it is a workflow call of the run that was signed. */
const callIn = (
  body: Uint8Array,
  runId: string
): Result.Result<TaskAssignment, SignedCallRefusal> =>
  Result.try({
    try: () => fromBinary(TaskAssignmentSchema, body),
    catch: () => SignedCallRefusal.of("invalid_call"),
  }).pipe(
    Result.filterOrFail(
      (call) =>
        call.runKind === RunKind.WORKFLOW &&
        call.workflowCall !== undefined &&
        call.runId === runId,
      () => SignedCallRefusal.of("invalid_call")
    )
  );

/**
 * How long a call is remembered. A signature is good until its second has passed, so 10 minutes to the millisecond
 * would let a call that was signed 300 s ahead come again in the last one.
 */
const MEMORY_MS = CLAIM_MEMORY_MS + 1000;

/**
 * Gives the check of one worker: from an assignment as it came to the one to run, or to its refusal. With no secret,
 * and for a job, that is the assignment itself.
 */
export const signedCalls = (secrets: readonly Redacted.Redacted<string>[]) => {
  // Only calls that Strait signed get in, so their number needs no limit: to forget one early would let it run again.
  const claims = new Claims(Number.POSITIVE_INFINITY, MEMORY_MS);
  return Effect.fn("strait.worker.signedCall")(function* (
    assignment: TaskAssignment
  ) {
    if (secrets.length === 0 || !isWorkflowCall(assignment)) {
      return assignment;
    }
    const { runId, signedCall } = assignment;
    if (signedCall === undefined) {
      return yield* SignedCallRefusal.of("unsigned");
    }
    const { body, previousSignature, signature, timestamp } = signedCall;
    const matches = yield* signatureMatches({
      secrets: secrets.map(Redacted.value),
      timestamp,
      runId,
      body,
      signatures: [signature, previousSignature],
    });
    if (!matches) {
      return yield* SignedCallRefusal.of("invalid_signature");
    }
    const now = yield* Clock.currentTimeMillis;
    if (!isFreshTimestamp(timestamp, Math.floor(now / 1000))) {
      return yield* SignedCallRefusal.of("stale_signature");
    }
    const call = yield* Effect.fromResult(callIn(body, runId));
    const claim = `${call.runId}:${call.claimGeneration}`;
    if (claims.seen(claim, now)) {
      return yield* SignedCallRefusal.of("duplicate_call");
    }
    claims.remember(claim, now);
    return call;
  });
};
