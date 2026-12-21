/**
 * The check of an assignment's signature. The gateway signs a worker assignment like an HTTP job
 * call, so the check is the Verifier's (`src/verify`): `v1=<lowercase hex of HMAC-SHA256(secret,
 * timestamp + "." + run_id + "." + body)>`, where the body is the inline payload, or the JSON
 * document `{"key","size","sha256"}` of a payload reference, byte for byte as the gateway writes it.
 *
 * @module
 */
import { Effect, Redacted, Schema } from "effect";

import { verifySignature } from "../verify/index";
import type {
  TaskAssignment,
  ValueRef,
} from "./_generated/worker/v1/worker_pb";

const ENCODER = new TextEncoder();

/** Lower-case hex of bytes. */
export const toHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

// Go's encoding/json escapes these, and the gateway signs what Go writes.
const GO_ESCAPES: Readonly<Record<string, string>> = {
  "<": "\\u003c",
  ">": "\\u003e",
  "&": "\\u0026",
  "\u2028": "\\u2028",
  "\u2029": "\\u2029",
};

const encodeString = Schema.encodeEffect(Schema.fromJsonString(Schema.String));

/** The JSON document of a value reference, byte for byte as the gateway signs it. */
export const refDocument = Effect.fn("refDocument")(function* (ref: ValueRef) {
  const key = yield* encodeString(ref.uri).pipe(Effect.orDie);
  return `{"key":${key},"size":${ref.sizeBytes.toString()},"sha256":"${toHex(ref.sha256)}"}`.replace(
    /[<>&\u2028\u2029]/gu,
    (char) => GO_ESCAPES[char] ?? char
  );
});

/**
 * Checks the signature of an assignment against one or more secrets (rotation: any match passes),
 * with the Verifier. With no secret it accepts every assignment. A refusal is the Verifier's
 * `SignatureRefusal`, with its reason, stable code and fix.
 */
export const verifyAssignment = Effect.fn("verifyAssignment")(function* (
  assignment: TaskAssignment,
  secrets: readonly Redacted.Redacted<string>[],
  nowSeconds: number
) {
  if (secrets.length === 0) {
    return;
  }
  const body = assignment.payloadRef
    ? ENCODER.encode(yield* refDocument(assignment.payloadRef))
    : assignment.payloadJson;
  yield* verifySignature({
    secrets: secrets.map(Redacted.value),
    timestamp: assignment.hmacTimestamp,
    runId: assignment.runId,
    body,
    signatures: [assignment.hmacSignature],
    now: nowSeconds,
  });
});
