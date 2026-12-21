import { describe, expect, test } from "bun:test";

import type { RunContext } from "../src/authoring/job";
import { computeWebhookSignatureWithTimestamp } from "../src/node/webhooks";
import type { ServeJob, ServeRequest } from "../src/serve";
import { createServeHandler } from "../src/serve";

/**
 * Builds an unsigned POST request with arbitrary extra headers, modelling
 * what the Strait server stamps on a push delivery.
 */
const pushRequest = (
  headers: Record<string, string>,
  payload: unknown = {}
): ServeRequest => ({
  method: "POST",
  url: "/api/strait",
  headers: {
    "content-type": "application/json",
    "x-run-id": "run_1",
    ...headers,
  },
  body: JSON.stringify(payload),
});

describe("serve push context headers", () => {
  test("surfaces X-Secret-* headers as ctx.secrets", async () => {
    let captured: RunContext | undefined;
    const job: ServeJob = {
      slug: "s",
      run: (_p, ctx) => {
        captured = ctx;
        return { ok: true };
      },
    };
    const handler = createServeHandler({ jobs: [job], signingSecret: false });

    const res = await handler(
      pushRequest({
        "x-job-slug": "s",
        "x-secret-db_password": "hunter2",
        "x-secret-api_key": "sk_live_x",
      })
    );

    expect(res.status).toBe(200);
    expect(captured?.secrets).toEqual({
      db_password: "hunter2",
      api_key: "sk_live_x",
    });
  });

  test("ctx.secrets is undefined when no secret headers are sent", async () => {
    let captured: RunContext | undefined;
    const job: ServeJob = {
      slug: "s",
      run: (_p, ctx) => {
        captured = ctx;
        return { ok: true };
      },
    };
    const handler = createServeHandler({ jobs: [job], signingSecret: false });

    await handler(pushRequest({ "x-job-slug": "s" }));
    expect(captured?.secrets).toBeUndefined();
  });

  test("surfaces retry context: previousError, lastCheckpoint, lastCheckpointAt", async () => {
    let captured: RunContext | undefined;
    const job: ServeJob = {
      slug: "s",
      run: (_p, ctx) => {
        captured = ctx;
        return { ok: true };
      },
    };
    const handler = createServeHandler({ jobs: [job], signingSecret: false });

    await handler(
      pushRequest({
        "x-job-slug": "s",
        "x-attempt": "2",
        "x-previous-error": "timeout after 30s",
        "x-last-checkpoint": JSON.stringify({ step: 3, cursor: "abc" }),
        "x-checkpoint-at": "2026-06-01T12:00:00Z",
      })
    );

    expect(captured?.attempt).toBe(2);
    expect(captured?.previousError).toBe("timeout after 30s");
    expect(captured?.lastCheckpoint).toEqual({ step: 3, cursor: "abc" });
    expect(captured?.lastCheckpointAt).toBe("2026-06-01T12:00:00Z");
  });

  test("ignores a malformed X-Last-Checkpoint without failing the request", async () => {
    let captured: RunContext | undefined;
    const job: ServeJob = {
      slug: "s",
      run: (_p, ctx) => {
        captured = ctx;
        return { ok: true };
      },
    };
    const handler = createServeHandler({ jobs: [job], signingSecret: false });

    const res = await handler(
      pushRequest({ "x-job-slug": "s", "x-last-checkpoint": "not json{" })
    );

    expect(res.status).toBe(200);
    expect(captured?.lastCheckpoint).toBeUndefined();
  });

  test("surfaces inbound trace headers as ctx.trace", async () => {
    let captured: RunContext | undefined;
    const job: ServeJob = {
      slug: "s",
      run: (_p, ctx) => {
        captured = ctx;
        return { ok: true };
      },
    };
    const handler = createServeHandler({ jobs: [job], signingSecret: false });

    await handler(
      pushRequest({
        "x-job-slug": "s",
        traceparent: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
        tracestate: "rojo=00f067aa0ba902b7",
        baggage: "userId=alice",
      })
    );

    expect(captured?.trace).toEqual({
      traceparent: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
      tracestate: "rojo=00f067aa0ba902b7",
      sentryTrace: undefined,
      baggage: "userId=alice",
    });
  });

  test("surfaces ctx.trace from a traceparent-only delivery", async () => {
    let captured: RunContext | undefined;
    const job: ServeJob = {
      slug: "s",
      run: (_p, ctx) => {
        captured = ctx;
        return { ok: true };
      },
    };
    const handler = createServeHandler({ jobs: [job], signingSecret: false });

    await handler(
      pushRequest({
        "x-job-slug": "s",
        traceparent: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
      })
    );

    expect(captured?.trace).toEqual({
      traceparent: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
      tracestate: undefined,
      sentryTrace: undefined,
      baggage: undefined,
    });
  });

  test("matches X-Secret-* case-insensitively, preserving the suffix verbatim", async () => {
    let captured: RunContext | undefined;
    const job: ServeJob = {
      slug: "s",
      run: (_p, ctx) => {
        captured = ctx;
        return { ok: true };
      },
    };
    const handler = createServeHandler({ jobs: [job], signingSecret: false });

    await handler(
      pushRequest({ "x-job-slug": "s", "X-Secret-DB_PASSWORD": "hunter2" })
    );

    expect(captured?.secrets).toEqual({ DB_PASSWORD: "hunter2" });
  });

  test("treats a JSON-null X-Last-Checkpoint as no checkpoint", async () => {
    let captured: RunContext | undefined;
    const job: ServeJob = {
      slug: "s",
      run: (_p, ctx) => {
        captured = ctx;
        return { ok: true };
      },
    };
    const handler = createServeHandler({ jobs: [job], signingSecret: false });

    const res = await handler(
      pushRequest({ "x-job-slug": "s", "x-last-checkpoint": "null" })
    );

    expect(res.status).toBe(200);
    expect(captured?.lastCheckpoint).toBeUndefined();
  });

  test("accepts a correctly-signed request through a real signingSecret", async () => {
    const secret = "whsec_serve";
    const payload = { sku: "ABC" };
    const body = JSON.stringify(payload);
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const signature = computeWebhookSignatureWithTimestamp(
      timestamp,
      body,
      secret
    );

    const job: ServeJob = { slug: "s", run: () => ({ ok: true }) };
    const handler = createServeHandler({ jobs: [job], signingSecret: secret });

    const res = await handler({
      method: "POST",
      url: "/api/strait",
      headers: {
        "content-type": "application/json",
        "x-run-id": "run_signed",
        "x-job-slug": "s",
        "x-strait-signature": `v1=${signature}`,
        "x-strait-timestamp": timestamp,
      },
      body,
    });

    expect(res.status).toBe(200);
    expect(JSON.parse(res.body).output).toEqual({ ok: true });
  });
});

describe("serve routing by X-Job-ID", () => {
  const makeJob = (slug: string, jobId?: string): ServeJob => ({
    slug,
    jobId,
    run: () => ({ handled: slug }),
  });

  test("routes by X-Job-ID when multiple jobs are registered and no slug is sent", async () => {
    const handler = createServeHandler({
      jobs: [makeJob("a", "job_aaa"), makeJob("b", "job_bbb")],
      signingSecret: false,
    });

    const res = await handler(pushRequest({ "x-job-id": "job_bbb" }));
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body).output).toEqual({ handled: "b" });
  });

  test("400s when neither slug nor a known job id is sent with multiple jobs", async () => {
    const handler = createServeHandler({
      jobs: [makeJob("a", "job_aaa"), makeJob("b", "job_bbb")],
      signingSecret: false,
    });

    const res = await handler(pushRequest({ "x-job-id": "job_unknown" }));
    expect(res.status).toBe(400);
  });

  test("X-Job-Slug still takes precedence over X-Job-ID", async () => {
    const handler = createServeHandler({
      jobs: [makeJob("a", "job_aaa"), makeJob("b", "job_bbb")],
      signingSecret: false,
    });

    const res = await handler(
      pushRequest({ "x-job-slug": "a", "x-job-id": "job_bbb" })
    );
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body).output).toEqual({ handled: "a" });
  });

  test("routes by X-Job-ID via an explicit jobIds map (multi-process)", async () => {
    // Jobs have no in-process jobId (registered elsewhere); the explicit map
    // resolves the server id to a slug.
    const handler = createServeHandler({
      jobs: [makeJob("a"), makeJob("b")],
      jobIds: { job_aaa: "a", job_bbb: "b" },
      signingSecret: false,
    });

    const res = await handler(pushRequest({ "x-job-id": "job_bbb" }));
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body).output).toEqual({ handled: "b" });
  });
});
