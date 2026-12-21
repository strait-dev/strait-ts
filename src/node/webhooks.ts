import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Options for webhook signature verification.
 */
export type VerifyWebhookOptions = {
  /**
   * HMAC algorithm to use.
   *
   * @default "sha256"
   */
  readonly algorithm?: "sha256" | undefined;
  /**
   * Name of the HTTP header carrying the signature.
   *
   * @default "X-Strait-Signature"
   */
  readonly headerName?: string | undefined;
  /**
   * Encoding of the signature string.
   *
   * @default "hex"
   */
  readonly encoding?: "hex" | "base64" | undefined;
};

/**
 * Computes an HMAC signature for a webhook payload.
 *
 * @param payload - The raw request body (string or Buffer).
 * @param secret - The webhook signing secret.
 * @param options - Optional algorithm and encoding overrides.
 * @returns The computed signature string.
 *
 * @example
 * ```ts
 * const sig = computeWebhookSignature(requestBody, "whsec_abc123");
 * ```
 */
export const computeWebhookSignature = (
  payload: string | Buffer,
  secret: string,
  options?: Pick<VerifyWebhookOptions, "algorithm" | "encoding">
): string => {
  const algorithm = options?.algorithm ?? "sha256";
  if (algorithm !== "sha256") {
    throw new Error(
      `Unsupported HMAC algorithm: ${String(algorithm)}. Only "sha256" is supported.`
    );
  }
  const encoding = options?.encoding ?? "hex";
  return createHmac(algorithm, secret).update(payload).digest(encoding);
};

/**
 * Verifies a webhook signature using constant-time comparison.
 *
 * Returns `true` if the signature matches the expected HMAC of the payload.
 * Uses `crypto.timingSafeEqual` to prevent timing attacks.
 *
 * @param payload - The raw request body (string or Buffer).
 * @param signature - The signature from the webhook header.
 * @param secret - The webhook signing secret.
 * @param options - Optional algorithm, header name, and encoding overrides.
 * @returns `true` if the signature is valid.
 *
 * @example
 * ```ts
 * import { verifyWebhookSignature } from "@strait/ts/node";
 *
 * app.post("/webhooks/strait", (req, res) => {
 *   const signature = req.headers["x-strait-signature"] as string;
 *   const isValid = verifyWebhookSignature(req.body, signature, process.env.WEBHOOK_SECRET!);
 *
 *   if (!isValid) {
 *     return res.status(401).send("Invalid signature");
 *   }
 *
 *   // Process the webhook...
 *   res.status(200).send("OK");
 * });
 * ```
 */
export const verifyWebhookSignature = (
  payload: string | Buffer,
  signature: string,
  secret: string,
  options?: VerifyWebhookOptions
): boolean => {
  const encoding = options?.encoding ?? "hex";
  const expected = computeWebhookSignature(payload, secret, options);
  const expectedBuf = Buffer.from(expected, encoding);
  const signatureBuf = Buffer.from(signature, encoding);

  // The length-equality short-circuit is intentional: `timingSafeEqual`
  // throws when the inputs have different lengths, so we MUST gate it
  // on equal lengths. This does leak a one-bit length oracle to a
  // motivated attacker, but the signature length is fixed by the
  // algorithm/encoding pair (e.g. SHA-256 hex == 64 chars), so the
  // oracle reveals nothing the attacker can't compute themselves.
  if (expectedBuf.length !== signatureBuf.length) {
    return false;
  }

  return timingSafeEqual(expectedBuf, signatureBuf);
};

/**
 * Builds the canonical signing payload `${timestamp}.${body}` used by the
 * orchestration-only webhook scheme (matches the server's
 * `apps/strait/internal/worker/sign.go` format).
 */
const buildSignedPayload = (
  timestamp: string,
  payload: string | Buffer
): string => {
  const bodyString =
    typeof payload === "string" ? payload : payload.toString("utf-8");
  return `${timestamp}.${bodyString}`;
};

/**
 * Computes the HMAC signature for `${timestamp}.${body}`. The matching
 * verifier is {@link verifyWebhookSignatureWithTimestamp}.
 */
export const computeWebhookSignatureWithTimestamp = (
  timestamp: string,
  payload: string | Buffer,
  secret: string,
  options?: Pick<VerifyWebhookOptions, "algorithm" | "encoding">
): string =>
  computeWebhookSignature(
    buildSignedPayload(timestamp, payload),
    secret,
    options
  );

/**
 * Verifies an HMAC signature computed over `${timestamp}.${body}`.
 *
 * Use this instead of {@link verifyWebhookSignature} when the producer
 * includes an `X-Strait-Timestamp` header alongside the signature (the
 * orchestration-only scheme introduced in 0.3.0).
 */
export const verifyWebhookSignatureWithTimestamp = (
  timestamp: string,
  payload: string | Buffer,
  signature: string,
  secret: string,
  options?: VerifyWebhookOptions
): boolean =>
  verifyWebhookSignature(
    buildSignedPayload(timestamp, payload),
    signature,
    secret,
    options
  );

const BARE_HEX = /^[0-9a-f]+$/iu;

/**
 * Parses a Strait `X-Strait-Signature` header. Strait ships `v1=<hex>` for
 * orchestration/push webhooks and `t=<ts>,d=<delivery>,v1=<hex>` for
 * notification webhooks; older producers may ship bare hex. Returns the
 * extracted hex signature (`null` when malformed) plus the delivery id when
 * present (`d=` field).
 */
export const parseStraitSignatureHeader = (
  header: string
): {
  readonly signature: string | null;
  readonly deliveryId: string | null;
} => {
  if (!header.includes("=")) {
    const trimmed = header.trim();
    return {
      signature: BARE_HEX.test(trimmed) ? trimmed : null,
      deliveryId: null,
    };
  }
  let signature: string | null = null;
  let deliveryId: string | null = null;
  for (const part of header.split(",")) {
    const [key, ...rest] = part.split("=");
    const value = rest.join("=").trim();
    if (rest.length === 0) {
      continue;
    }
    if (key?.trim() === "v1") {
      signature = BARE_HEX.test(value) ? value : null;
    } else if (key?.trim() === "d") {
      deliveryId = value;
    }
  }
  return { signature, deliveryId };
};

/**
 * Builds the canonical notification signing payload
 * `${timestamp}.${deliveryId}.${body}` (matches the server's
 * `apps/strait/internal/crypto/hmac_signing.go` `SignWebhookRequest`). This
 * is distinct from the 2-part orchestration/push format.
 */
const buildNotificationSignedPayload = (
  timestamp: string,
  deliveryId: string,
  payload: string | Buffer
): string => {
  const bodyString =
    typeof payload === "string" ? payload : payload.toString("utf-8");
  return `${timestamp}.${deliveryId}.${bodyString}`;
};

/**
 * Computes the HMAC signature for a notification webhook over
 * `${timestamp}.${deliveryId}.${body}`. The matching verifier is
 * {@link verifyNotificationWebhook}.
 */
export const computeNotificationWebhookSignature = (
  timestamp: string,
  deliveryId: string,
  payload: string | Buffer,
  secret: string,
  options?: Pick<VerifyWebhookOptions, "algorithm" | "encoding">
): string =>
  computeWebhookSignature(
    buildNotificationSignedPayload(timestamp, deliveryId, payload),
    secret,
    options
  );

/** Input for {@link verifyNotificationWebhook}. */
export type VerifyNotificationWebhookInput = {
  /** Raw request body (string or Buffer). */
  readonly payload: string | Buffer;
  /** Raw `X-Strait-Signature` header value (`t=<ts>,d=<id>,v1=<hex>`). */
  readonly signatureHeader: string;
  /** Raw `X-Strait-Timestamp` header value. */
  readonly timestamp: string;
  /** The webhook signing secret. */
  readonly secret: string;
  /**
   * Delivery id (`X-Strait-Delivery-ID`). Optional — falls back to the `d=`
   * field parsed from `signatureHeader` when omitted.
   */
  readonly deliveryId?: string | undefined;
  readonly options?: VerifyWebhookOptions | undefined;
};

/**
 * Verifies a Strait NOTIFICATION webhook (3-part signing). Notification
 * deliveries sign `${timestamp}.${deliveryId}.${body}` and ship
 * `X-Strait-Signature: t=<ts>,d=<id>,v1=<hex>`. This is distinct from the
 * orchestration/push handler (`createServeHandler`), which uses the 2-part
 * format and routes to jobs. Returns `false` on any malformed/missing input.
 *
 * @example
 * ```ts
 * import { verifyNotificationWebhook } from "@strait/ts/node";
 *
 * app.post("/webhooks/strait", (req, res) => {
 *   const ok = verifyNotificationWebhook({
 *     payload: req.rawBody,
 *     signatureHeader: req.headers["x-strait-signature"],
 *     timestamp: req.headers["x-strait-timestamp"],
 *     deliveryId: req.headers["x-strait-delivery-id"],
 *     secret: process.env.WEBHOOK_SECRET!,
 *   });
 *   if (!ok) return res.status(401).send("Invalid signature");
 *   // ...
 * });
 * ```
 */
export const verifyNotificationWebhook = (
  input: VerifyNotificationWebhookInput
): boolean => {
  const parsed = parseStraitSignatureHeader(input.signatureHeader);
  if (!parsed.signature) {
    return false;
  }
  const deliveryId = input.deliveryId ?? parsed.deliveryId;
  if (!deliveryId) {
    return false;
  }
  return verifyWebhookSignature(
    buildNotificationSignedPayload(input.timestamp, deliveryId, input.payload),
    parsed.signature,
    input.secret,
    input.options
  );
};
