import { describe, expect, test } from "bun:test";

import {
  computeNotificationWebhookSignature,
  parseStraitSignatureHeader,
  verifyNotificationWebhook,
} from "../src/node/webhooks";

const SECRET = "whsec_notify";
const TS = "2026-06-03T12:00:00Z";
const DELIVERY = "dlv_abc123";

const signedHeader = (
  timestamp: string,
  deliveryId: string,
  body: string,
  secret = SECRET
): string => {
  const sig = computeNotificationWebhookSignature(
    timestamp,
    deliveryId,
    body,
    secret
  );
  return `t=${timestamp},d=${deliveryId},v1=${sig}`;
};

describe("parseStraitSignatureHeader", () => {
  test("extracts v1 + delivery id from the t=,d=,v1= form", () => {
    const parsed = parseStraitSignatureHeader("t=123,d=dlv_1,v1=abcdef");
    expect(parsed.signature).toBe("abcdef");
    expect(parsed.deliveryId).toBe("dlv_1");
  });

  test("extracts v1 from the orchestration v1= form (no delivery id)", () => {
    const parsed = parseStraitSignatureHeader("v1=deadbeef");
    expect(parsed.signature).toBe("deadbeef");
    expect(parsed.deliveryId).toBeNull();
  });

  test("accepts bare hex", () => {
    const parsed = parseStraitSignatureHeader("0a1b2c");
    expect(parsed.signature).toBe("0a1b2c");
    expect(parsed.deliveryId).toBeNull();
  });

  test("rejects a non-hex v1 value", () => {
    expect(parseStraitSignatureHeader("v1=not-hex!").signature).toBeNull();
  });
});

describe("verifyNotificationWebhook", () => {
  const body = JSON.stringify({ event: "run.completed", run_id: "run_1" });

  test("verifies a valid 3-part signature (delivery id from header)", () => {
    const sig = computeNotificationWebhookSignature(TS, DELIVERY, body, SECRET);
    expect(
      verifyNotificationWebhook({
        payload: body,
        signatureHeader: `t=${TS},d=${DELIVERY},v1=${sig}`,
        timestamp: TS,
        deliveryId: DELIVERY,
        secret: SECRET,
      })
    ).toBe(true);
  });

  test("falls back to the d= field when no explicit deliveryId is passed", () => {
    expect(
      verifyNotificationWebhook({
        payload: body,
        signatureHeader: signedHeader(TS, DELIVERY, body),
        timestamp: TS,
        secret: SECRET,
      })
    ).toBe(true);
  });

  test("fails when the delivery id differs (3-part binds the id)", () => {
    expect(
      verifyNotificationWebhook({
        payload: body,
        signatureHeader: signedHeader(TS, DELIVERY, body),
        timestamp: TS,
        deliveryId: "dlv_TAMPERED",
        secret: SECRET,
      })
    ).toBe(false);
  });

  test("fails on a wrong secret", () => {
    expect(
      verifyNotificationWebhook({
        payload: body,
        signatureHeader: signedHeader(TS, DELIVERY, body),
        timestamp: TS,
        secret: "whsec_wrong",
      })
    ).toBe(false);
  });

  test("fails on a tampered body", () => {
    expect(
      verifyNotificationWebhook({
        payload: `${body} `,
        signatureHeader: signedHeader(TS, DELIVERY, body),
        timestamp: TS,
        secret: SECRET,
      })
    ).toBe(false);
  });

  test("fails when no delivery id is available anywhere", () => {
    const sig = computeNotificationWebhookSignature(TS, DELIVERY, body, SECRET);
    expect(
      verifyNotificationWebhook({
        payload: body,
        signatureHeader: `v1=${sig}`,
        timestamp: TS,
        secret: SECRET,
      })
    ).toBe(false);
  });
});
