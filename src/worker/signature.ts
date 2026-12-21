/**
 * The check of an assignment's signature. The gateway signs a worker assignment like an HTTP job
 * call: `v1=<lowercase hex of HMAC-SHA256(secret, timestamp + "." + run_id + "." + body)>`, where the
 * body is the inline payload, or the JSON document `{"key","size","sha256"}` of a payload reference.
 *
 * @module
 */
import { Effect, Redacted, Schema } from "effect";
import { Mac } from "effect/crypto";

import type {
  TaskAssignment,
  ValueRef,
} from "./_generated/worker/v1/worker_pb";

/** The window a signed timestamp may be off by, in seconds, both ways. */
export const SIGNATURE_TOLERANCE_SECONDS = 300;

const SIGNATURE_PATTERN = /^v1=(?<hex>[0-9a-f]{64})$/u;
const TIMESTAMP_PATTERN = /^[0-9]{1,12}$/u;
const ENCODER = new TextEncoder();

/** Why an assignment's signature was refused. The call fails and never reaches the handler. */
export class SignatureRefused extends Schema.TaggedError<
  SignatureRefused,
  { readonly brand: unique symbol }
>()("SignatureRefused", {
  reason: Schema.Literals(["missing", "malformed", "expired", "mismatch"]),
}) {}

/** Lower-case hex of bytes. */
export const toHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

const fromHex = (hex: string): Uint8Array =>
  Uint8Array.from(hex.match(/../gu) ?? [], (pair) => Number.parseInt(pair, 16));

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

const concat = (head: Uint8Array, tail: Uint8Array): Uint8Array => {
  const out = new Uint8Array(head.length + tail.length);
  out.set(head, 0);
  out.set(tail, head.length);
  return out;
};

/**
 * Checks the signature of an assignment against one or more secrets (rotation: any match passes).
 * With no secret it accepts every assignment.
 */
export const verifyAssignment = Effect.fn("verifyAssignment")(function* (
  assignment: TaskAssignment,
  secrets: readonly Redacted.Redacted<string>[],
  nowSeconds: number
) {
  if (secrets.length === 0) {
    return;
  }
  if (assignment.hmacSignature === "" || assignment.hmacTimestamp === "") {
    return yield* SignatureRefused.make({ reason: "missing" });
  }
  const signature = SIGNATURE_PATTERN.exec(assignment.hmacSignature)?.[1];
  if (
    signature === undefined ||
    !TIMESTAMP_PATTERN.test(assignment.hmacTimestamp)
  ) {
    return yield* SignatureRefused.make({ reason: "malformed" });
  }
  const timestamp = Number(assignment.hmacTimestamp);
  if (Math.abs(nowSeconds - timestamp) > SIGNATURE_TOLERANCE_SECONDS) {
    return yield* SignatureRefused.make({ reason: "expired" });
  }
  const body = assignment.payloadRef
    ? ENCODER.encode(yield* refDocument(assignment.payloadRef))
    : assignment.payloadJson;
  const data = concat(
    ENCODER.encode(`${assignment.hmacTimestamp}.${assignment.runId}.`),
    body
  );
  const expected = fromHex(signature);
  const mac = yield* Mac.Mac;
  for (const secret of secrets) {
    const key = yield* Mac.key(
      Mac.hmacSha256,
      ENCODER.encode(Redacted.value(secret))
    ).pipe(Effect.orDie);
    const tag = yield* mac.sign(key, data).pipe(Effect.orDie);
    if (Mac.timingSafeEqual(tag, expected)) {
      return;
    }
  }
  return yield* SignatureRefused.make({ reason: "mismatch" });
});
