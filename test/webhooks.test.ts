import { describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";

import {
  computeWebhookSignature,
  verifyWebhookSignature,
} from "../src/node/webhooks";

const SECRET = "whsec_test_secret_123";
const PAYLOAD = '{"event":"run.completed","run_id":"run_abc"}';

describe("webhook signature verification", () => {
  test("computeWebhookSignature returns hex HMAC-SHA256 by default", () => {
    const sig = computeWebhookSignature(PAYLOAD, SECRET);
    const expected = createHmac("sha256", SECRET).update(PAYLOAD).digest("hex");
    expect(sig).toBe(expected);
  });

  test("computeWebhookSignature supports base64 encoding", () => {
    const sig = computeWebhookSignature(PAYLOAD, SECRET, {
      encoding: "base64",
    });
    const expected = createHmac("sha256", SECRET)
      .update(PAYLOAD)
      .digest("base64");
    expect(sig).toBe(expected);
  });

  test("verifyWebhookSignature returns true for valid signature", () => {
    const sig = computeWebhookSignature(PAYLOAD, SECRET);
    expect(verifyWebhookSignature(PAYLOAD, sig, SECRET)).toBe(true);
  });

  test("verifyWebhookSignature returns false for tampered signature", () => {
    const sig = computeWebhookSignature(PAYLOAD, SECRET);
    const tampered = `${sig.slice(0, -2)}ff`;
    expect(verifyWebhookSignature(PAYLOAD, tampered, SECRET)).toBe(false);
  });

  test("verifyWebhookSignature returns false for wrong secret", () => {
    const sig = computeWebhookSignature(PAYLOAD, SECRET);
    expect(verifyWebhookSignature(PAYLOAD, sig, "wrong-secret")).toBe(false);
  });

  test("verifyWebhookSignature returns false for different length signatures", () => {
    expect(verifyWebhookSignature(PAYLOAD, "short", SECRET)).toBe(false);
  });

  test("verifyWebhookSignature works with Buffer payload", () => {
    const bufPayload = Buffer.from(PAYLOAD, "utf-8");
    const sig = computeWebhookSignature(bufPayload, SECRET);
    expect(verifyWebhookSignature(bufPayload, sig, SECRET)).toBe(true);
  });

  test("computeWebhookSignature is deterministic", () => {
    const sig1 = computeWebhookSignature(PAYLOAD, SECRET);
    const sig2 = computeWebhookSignature(PAYLOAD, SECRET);
    expect(sig1).toBe(sig2);
  });
});
