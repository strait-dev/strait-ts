/**
 * The Verifier: checks the signature Strait puts on every call it makes to an HTTP endpoint.
 *
 * `X-Strait-Signature` is `v1=` and the lowercase hex of HMAC-SHA256 over the timestamp, the run id
 * (for a call about a run), and the exact body bytes, joined by dots. The timestamp may lie at most
 * {@link SIGNATURE_TOLERANCE_SECONDS} from the verifier's clock, either way. The MAC runs on WebCrypto
 * through `effect/crypto`, so the same code runs on Node, Bun, Deno, Cloudflare Workers and Vercel Edge.
 * There is no nonce store: a replay inside the window verifies again, and the handler deduplicates on
 * the idempotency key.
 *
 * @module
 */
import { Clock, Effect, Layer, Schema } from "effect";
import { Mac, SecureRandom } from "effect/crypto";

/**
 * How far the signed timestamp may lie from the verifier's clock, in seconds, either way.
 *
 * @example
 * ```ts
 * import { SIGNATURE_TOLERANCE_SECONDS } from "@strait/ts/serve";
 *
 * const fresh = Math.abs(Date.now() / 1000 - timestamp) <= SIGNATURE_TOLERANCE_SECONDS;
 * ```
 */
export const SIGNATURE_TOLERANCE_SECONDS = 300;

/** The header that carries the signature. */
export const SIGNATURE_HEADER = "x-strait-signature";
/** The header that carries a second signature, made with the previous secret during a rotation. */
export const SIGNATURE_PREVIOUS_HEADER = "x-strait-signature-previous";
/** The same second signature, under the name that the webhooks of the server give it. */
export const SIGNATURE_OLD_HEADER = "x-strait-signature-old";
/** The header that carries the unix-seconds timestamp the signature covers. */
export const TIMESTAMP_HEADER = "x-strait-timestamp";
/** The header that carries the public run id the signature covers. */
export const RUN_ID_HEADER = "x-run-id";

const SIGNATURE_PREFIX = "v1=";
const SIGNATURE_HEX = /^[0-9a-f]{64}$/u;
const BASE_10_INTEGER = /^[+-]?[0-9]+$/u;
const INT64_MAX = 9_223_372_036_854_775_807n;
const INT64_MIN = -9_223_372_036_854_775_808n;

/**
 * Why a signature was refused. The names are those of the server's `signing-vectors.json`.
 *
 * @example
 * ```ts
 * import type { SignatureRefusalReason } from "@strait/ts/serve";
 *
 * const clockSkew = (reason: SignatureRefusalReason) => reason === "stale";
 * ```
 */
export type SignatureRefusalReason =
  | "missing_secret"
  | "missing_header"
  | "malformed_header"
  | "stale"
  | "bad_signature";

const fixes: Record<
  SignatureRefusalReason,
  { readonly code: string; readonly message: string }
> = {
  missing_secret: {
    code: "strait.missing_secret",
    message:
      "No endpoint signing secret is set. Pass `signingSecret` to serve(), or set STRAIT_SIGNING_SECRET to the signing secret of the endpoint, the one that register gives to Strait.",
  },
  missing_header: {
    code: "strait.missing_signature",
    message:
      "The request has no X-Strait-Signature or X-Strait-Timestamp header. Only Strait can call this endpoint; check that the request comes from Strait and that no proxy strips these headers.",
  },
  malformed_header: {
    code: "strait.malformed_signature",
    message:
      "X-Strait-Signature must be `v1=` and 64 lowercase hex digits, and X-Strait-Timestamp a base-10 integer. Check that no proxy rewrites these headers.",
  },
  stale: {
    code: "strait.stale_signature",
    message: `X-Strait-Timestamp is more than ${SIGNATURE_TOLERANCE_SECONDS} seconds from this host's clock. Sync the clock of this host (NTP); a request held back that long is refused.`,
  },
  bad_signature: {
    code: "strait.bad_signature",
    message:
      "The signature does not match. Check that the signing secret is the one that register gave to Strait for this endpoint (during a rotation pass both secrets), and that the body reaches the handler as raw bytes, not parsed and serialized again.",
  },
};

/**
 * A request whose signature did not verify. `reason` says why, `code` is stable, and `message` says
 * how to fix it. It never holds the secret, the body or a header value.
 *
 * @example
 * ```ts
 * import { SignatureRefusal } from "@strait/ts/serve";
 *
 * const refusal = SignatureRefusal.of("stale");
 * console.log(refusal.code); // "strait.stale_signature"
 * ```
 */
export class SignatureRefusal extends Schema.TaggedError<
  SignatureRefusal,
  { readonly brand: unique symbol }
>()("SignatureRefusal", {
  reason: Schema.Literals([
    "missing_secret",
    "missing_header",
    "malformed_header",
    "stale",
    "bad_signature",
  ]),
  code: Schema.String,
  message: Schema.String,
}) {
  /** Builds the refusal for `reason`, with its stable code and fix. */
  static of(reason: SignatureRefusalReason): SignatureRefusal {
    return new SignatureRefusal({ reason, ...fixes[reason] });
  }
}

/**
 * The facts of a request whose signature verified.
 *
 * @example
 * ```ts
 * import { verifyRequest, type Verified } from "@strait/ts/serve";
 *
 * const verified: Verified = await verifyRequest(request, process.env.STRAIT_SIGNING_SECRET ?? "");
 * console.log(verified.runId, verified.timestamp);
 * ```
 */
export type Verified = {
  /** The run id the signature covers, or `undefined` for a request that is not about a run. */
  readonly runId: string | undefined;
  /** The signed unix-seconds timestamp. */
  readonly timestamp: number;
};

/** What {@link verifySignature} checks. Every string is signed as its UTF-8 bytes. */
export type SignatureInput = {
  /** The endpoint signing secrets that are accepted: one, or the new and the old one during a rotation. */
  readonly secrets: readonly string[];
  /** `X-Strait-Timestamp`. */
  readonly timestamp: string | undefined;
  /** `X-Run-Id`, for a call about a run; the signature then covers it. */
  readonly runId?: string | undefined;
  /** The exact body bytes. */
  readonly body: Uint8Array;
  /** `X-Strait-Signature`, then `X-Strait-Signature-Previous` or `X-Strait-Signature-Old` when the sender rotates. */
  readonly signatures: readonly (string | undefined)[];
  /** The verifier's clock in unix seconds; the `Clock` when left out. */
  readonly now?: number | undefined;
};

const encoder = new TextEncoder();

const parseSignature = (header: string): Uint8Array | undefined => {
  if (!header.startsWith(SIGNATURE_PREFIX)) {
    return;
  }
  const hex = header.slice(SIGNATURE_PREFIX.length);
  if (!SIGNATURE_HEX.test(hex)) {
    return;
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
};

const parseTimestamp = (timestamp: string): bigint | undefined => {
  if (!BASE_10_INTEGER.test(timestamp)) {
    return;
  }
  const value = BigInt(timestamp);
  return value > INT64_MAX || value < INT64_MIN ? undefined : value;
};

const signedBytes = (
  timestamp: string,
  runId: string | undefined,
  body: Uint8Array
): Uint8Array => {
  const prefix = encoder.encode(
    runId === undefined ? `${timestamp}.` : `${timestamp}.${runId}.`
  );
  const data = new Uint8Array(prefix.length + body.length);
  data.set(prefix, 0);
  data.set(body, prefix.length);
  return data;
};

const tagsOf = (signatures: readonly string[]): readonly Uint8Array[] =>
  signatures
    .map(parseSignature)
    .filter((tag): tag is Uint8Array => tag !== undefined);

const isFresh = (signedAt: bigint, nowSeconds: number): boolean => {
  const off = signedAt - BigInt(nowSeconds);
  const tolerance = BigInt(SIGNATURE_TOLERANCE_SECONDS);
  return off <= tolerance && off >= -tolerance;
};

/** Whether one of the tags is the MAC of `data` with one of the secrets. */
const anyMatches = Effect.fnUntraced(
  function* (
    secrets: readonly string[],
    tags: readonly Uint8Array[],
    data: Uint8Array
  ) {
    const mac = yield* Mac.Mac;
    for (const secret of secrets) {
      const key = yield* Mac.key(Mac.hmacSha256, encoder.encode(secret));
      for (const tag of tags) {
        if (yield* mac.verify(key, tag, data)) {
          return true;
        }
      }
    }
    return false;
  },
  // A key or MAC the runtime cannot build is a signature that does not verify.
  Effect.catchTag("CryptoError", () => Effect.succeed(false))
);

/** The WebCrypto `Mac` the Verifier needs, on every runtime. */
export const VerifierLive = Mac.layerWebCrypto.pipe(
  Layer.provide(SecureRandom.layerWebCrypto)
);

/**
 * Checks a signature in the order of the server's verifier: a secret, both headers, the header shape,
 * the timestamp shape, the time window, then the MAC with every secret and every signature header. A
 * wrong secret and a changed body, timestamp or run id all fail with `bad_signature`. The compare is
 * WebCrypto's `verify`, which takes the same time whatever bytes match.
 */
export const verifySignature = Effect.fn("strait.verifySignature")(function* (
  input: SignatureInput
) {
  const secrets = input.secrets.filter((secret) => secret.trim() !== "");
  if (secrets.length === 0) {
    return yield* SignatureRefusal.of("missing_secret");
  }
  const headers = input.signatures.filter(
    (header): header is string => header !== undefined && header !== ""
  );
  if (
    headers.length === 0 ||
    input.timestamp === undefined ||
    input.timestamp === ""
  ) {
    return yield* SignatureRefusal.of("missing_header");
  }
  const tags = tagsOf(headers);
  if (tags.length === 0) {
    return yield* SignatureRefusal.of("malformed_header");
  }
  const signedAt = parseTimestamp(input.timestamp);
  if (signedAt === undefined) {
    return yield* SignatureRefusal.of("malformed_header");
  }
  const now = input.now ?? Math.floor((yield* Clock.currentTimeMillis) / 1000);
  if (!isFresh(signedAt, now)) {
    return yield* SignatureRefusal.of("stale");
  }

  const data = signedBytes(input.timestamp, input.runId, input.body);
  if (yield* anyMatches(secrets, tags, data)) {
    return {
      runId: input.runId,
      timestamp: Number(signedAt),
    } satisfies Verified;
  }
  return yield* SignatureRefusal.of("bad_signature");
});

/**
 * Whether one of the signatures is that of one of the secrets, and nothing else: not whether the timestamp is a fresh
 * one ({@link isFreshTimestamp}). For a call whose protocol checks the signature before all else.
 *
 * @internal
 */
export const signatureMatches = (input: {
  readonly secrets: readonly string[];
  readonly timestamp: string;
  readonly runId: string;
  readonly body: Uint8Array;
  readonly signatures: readonly string[];
}) =>
  anyMatches(
    input.secrets,
    tagsOf(input.signatures),
    signedBytes(input.timestamp, input.runId, input.body)
  );

/** Whether a timestamp is one, and within {@link SIGNATURE_TOLERANCE_SECONDS} of `now`, in unix seconds. @internal */
export const isFreshTimestamp = (timestamp: string, now: number): boolean => {
  const signedAt = parseTimestamp(timestamp);
  return signedAt !== undefined && isFresh(signedAt, now);
};

/** A request as the Verifier reads it: its headers and its exact body bytes. */
export type SignedRequest = {
  readonly headers: Headers;
  readonly body: Uint8Array;
};

/**
 * Verifies a request Strait signed, reading `X-Strait-Timestamp`, `X-Strait-Signature`,
 * `X-Strait-Signature-Previous`, `X-Strait-Signature-Old` and `X-Run-Id` from its headers. A request with `X-Run-Id`
 * is verified as a call about that run.
 */
export const verifyRequest = (
  request: SignedRequest,
  secrets: readonly string[],
  options?: { readonly now?: number | undefined }
) => {
  const runId = request.headers.get(RUN_ID_HEADER) ?? undefined;
  return verifySignature({
    secrets,
    timestamp: request.headers.get(TIMESTAMP_HEADER) ?? undefined,
    runId: runId === "" ? undefined : runId,
    body: request.body,
    signatures: [
      request.headers.get(SIGNATURE_HEADER) ?? undefined,
      request.headers.get(SIGNATURE_PREVIOUS_HEADER) ?? undefined,
      request.headers.get(SIGNATURE_OLD_HEADER) ?? undefined,
    ],
    now: options?.now,
  });
};
