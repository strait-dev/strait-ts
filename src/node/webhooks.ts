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
  readonly algorithm?: "sha256";
  /**
   * Name of the HTTP header carrying the signature.
   *
   * @default "X-Strait-Signature"
   */
  readonly headerName?: string;
  /**
   * Encoding of the signature string.
   *
   * @default "hex"
   */
  readonly encoding?: "hex" | "base64";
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
  computeWebhookSignature(buildSignedPayload(timestamp, payload), secret, options);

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
