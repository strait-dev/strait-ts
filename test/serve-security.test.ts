import { describe, expect, test } from "bun:test";

import { computeWebhookSignatureWithTimestamp } from "../src/node/webhooks";
import type { ServeJob, ServeRequest } from "../src/serve";
import { createServeHandler } from "../src/serve";
import { DEFAULT_MAX_BODY_BYTES } from "../src/serve/internal/read-body";

const SECRET = "FAKE_TEST_SECRET_security";
const SIGNING_SECRET_REQUIRED_RE = /signingSecret is required/u;
const RUN_TOKEN_RE = /Run-Token/iu;

const currentTimestamp = (): string => Math.floor(Date.now() / 1000).toString();

const signedRequest = (
  payload: unknown,
  options: { jobSlug?: string | undefined; runId?: string | undefined } = {}
): ServeRequest => {
  const raw = payload === undefined ? "" : JSON.stringify(payload);
  const timestamp = currentTimestamp();
  const sig = computeWebhookSignatureWithTimestamp(timestamp, raw, SECRET);
  return {
    method: "POST",
    url: "/api/strait",
    headers: {
      "content-type": "application/json",
      "x-run-id": options.runId ?? "r1",
      ...(options.jobSlug ? { "x-job-slug": options.jobSlug } : {}),
      "x-strait-signature": sig,
      "x-strait-timestamp": timestamp,
    },
    body: raw,
  };
};

const echoJob: ServeJob = {
  slug: "echo",
  run: (payload) => ({ echoed: payload }),
};

describe("createServeHandler security hardening", () => {
  test("H-1: throws when signingSecret is omitted entirely", () => {
    expect(() => createServeHandler({ jobs: [echoJob] } as never)).toThrow(
      SIGNING_SECRET_REQUIRED_RE
    );
  });

  test("H-1: throws when signingSecret is empty string", () => {
    expect(() =>
      createServeHandler({ jobs: [echoJob], signingSecret: "" })
    ).toThrow(SIGNING_SECRET_REQUIRED_RE);
  });

  test("H-1: accepts signingSecret: false as explicit opt-out", () => {
    expect(() =>
      createServeHandler({ jobs: [echoJob], signingSecret: false })
    ).not.toThrow();
  });

  test("H-3: schema parse result is forwarded to run", async () => {
    let observed: unknown;
    const stripJob: ServeJob = {
      slug: "strip",
      schema: {
        parse: (input: unknown) => {
          const obj = input as Record<string, unknown>;
          return { kept: obj.kept };
        },
      } as never,
      run: (payload) => {
        observed = payload;
        return { ok: true };
      },
    };
    const handler = createServeHandler({
      jobs: [stripJob],
      signingSecret: false,
    });
    const res = await handler({
      method: "POST",
      url: "/api/strait",
      headers: { "content-type": "application/json", "x-run-id": "r1" },
      body: JSON.stringify({ kept: "yes", dropped: "no" }),
    });
    expect(res.status).toBe(200);
    expect(observed).toEqual({ kept: "yes" });
  });

  test("M-4: validation failure does not echo received values", async () => {
    const strictJob: ServeJob = {
      slug: "strict",
      schema: {
        parse: () => {
          const err = new Error("bad");
          (err as { issues?: unknown | undefined }).issues = [
            { path: ["secret_field"] },
          ];
          throw err;
        },
      } as never,
      run: () => ({}),
    };
    const handler = createServeHandler({
      jobs: [strictJob],
      signingSecret: false,
    });
    const res = await handler({
      method: "POST",
      url: "/api/strait",
      headers: { "content-type": "application/json", "x-run-id": "r1" },
      body: JSON.stringify({ secret_field: "PII-leaked-value-XYZ" }),
    });
    expect(res.status).toBe(400);
    expect(res.body).not.toContain("PII-leaked-value-XYZ");
    const json = JSON.parse(res.body);
    expect(json.details.fields).toContain("secret_field");
  });

  test("M-5: thrown run errors do not leak error.message to client", async () => {
    let captured: unknown;
    const handler = createServeHandler({
      jobs: [
        {
          slug: "boom",
          run: () => {
            throw new Error("SECRET_DETAIL_42");
          },
        },
      ],
      signingSecret: false,
      onError: (e) => {
        captured = e;
      },
    });
    const res = await handler({
      method: "POST",
      url: "/api/strait",
      headers: { "content-type": "application/json", "x-run-id": "r1" },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(500);
    expect(res.body).not.toContain("SECRET_DETAIL_42");
    expect(JSON.parse(res.body).error).toBe("Internal job execution error");
    expect(captured).toBeInstanceOf(Error);
    expect((captured as Error).message).toBe("SECRET_DETAIL_42");
  });

  test("M-2: malformed v1= signature is rejected", async () => {
    const handler = createServeHandler({
      jobs: [echoJob],
      signingSecret: SECRET,
    });
    const timestamp = currentTimestamp();
    const res = await handler({
      method: "POST",
      url: "/api/strait",
      headers: {
        "content-type": "application/json",
        "x-run-id": "r1",
        "x-strait-signature": "garbage-not-hex-at-all",
        "x-strait-timestamp": timestamp,
      },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(401);
  });

  test("M-2: overlong signature header rejected", async () => {
    const handler = createServeHandler({
      jobs: [echoJob],
      signingSecret: SECRET,
    });
    const timestamp = currentTimestamp();
    const huge = `v1=${"a".repeat(2000)}`;
    const res = await handler({
      method: "POST",
      url: "/api/strait",
      headers: {
        "content-type": "application/json",
        "x-run-id": "r1",
        "x-strait-signature": huge,
        "x-strait-timestamp": timestamp,
      },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(401);
  });

  test("M-9: malformed X-Run-Token is rejected with 400", async () => {
    const handler = createServeHandler({
      jobs: [echoJob],
      signingSecret: false,
    });
    const res = await handler({
      method: "POST",
      url: "/api/strait",
      headers: {
        "content-type": "application/json",
        "x-run-id": "r1",
        "x-run-token": "not a jwt at all 💥",
      },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(400);
    expect(JSON.parse(res.body).error).toMatch(RUN_TOKEN_RE);
  });

  test("M-9: well-formed JWT-shaped X-Run-Token is accepted", async () => {
    const handler = createServeHandler({
      jobs: [echoJob],
      signingSecret: false,
    });
    const res = await handler({
      method: "POST",
      url: "/api/strait",
      headers: {
        "content-type": "application/json",
        "x-run-id": "r1",
        "x-run-token": "aGVhZGVy.cGF5bG9hZA.c2ln",
      },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(200);
  });

  test("M-11: unknown job slug is not reflected in the response body", async () => {
    const handler = createServeHandler({
      jobs: [echoJob],
      signingSecret: false,
    });
    const probe = "<script>alert(1)</script>";
    const res = await handler({
      method: "POST",
      url: "/api/strait",
      headers: {
        "content-type": "application/json",
        "x-run-id": "r1",
        "x-job-slug": probe,
      },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(404);
    expect(res.body).not.toContain(probe);
    expect(JSON.parse(res.body).error).toBe("Unknown job slug");
  });

  test("L-4: out-of-range X-Attempt header is coerced to 1", async () => {
    let observedAttempt: number | undefined;
    const handler = createServeHandler({
      jobs: [
        {
          slug: "obs",
          run: (_p, ctx) => {
            observedAttempt = ctx.attempt;
            return {};
          },
        },
      ],
      signingSecret: false,
    });
    await handler({
      method: "POST",
      url: "/api/strait",
      headers: {
        "content-type": "application/json",
        "x-run-id": "r1",
        "x-attempt": "99999999",
      },
      body: JSON.stringify({}),
    });
    expect(observedAttempt).toBe(1);
  });

  test("signed happy-path still works with the hardened handler", async () => {
    const handler = createServeHandler({
      jobs: [echoJob],
      signingSecret: SECRET,
    });
    const res = await handler(signedRequest({ x: 1 }));
    expect(res.status).toBe(200);
  });

  // Sanity: confirm the body-cap constant is reasonable for the docs claim.
  test("default body cap is 1 MiB", () => {
    expect(DEFAULT_MAX_BODY_BYTES).toBe(1_048_576);
  });
});
