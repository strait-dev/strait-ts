import { describe, expect, test } from "bun:test";
import { computeWebhookSignatureWithTimestamp } from "../src/node/webhooks";
import type { ServeJob, ServeRequest } from "../src/serve";
import { createServeHandler } from "../src/serve";

const SECRET = "test-signing-secret";
const X_JOB_SLUG_RE = /X-Job-Slug/u;

const currentTimestamp = (): string => Math.floor(Date.now() / 1000).toString();

type RequestExtras = {
  method?: string | undefined;
  signature?: string | undefined;
  sigHeader?: string | undefined;
  timestamp?: string | undefined;
  runId?: string | undefined;
  jobId?: string | undefined;
  jobSlug?: string | undefined;
  attempt?: string | undefined;
  runToken?: string | undefined;
};

const makeRequest = (
  payload: unknown,
  options?: RequestExtras
): ServeRequest => {
  const raw = payload === undefined ? "" : JSON.stringify(payload);
  return {
    method: options?.method ?? "POST",
    url: "/api/strait",
    headers: {
      "content-type": "application/json",
      "x-run-id": options?.runId ?? "r1",
      ...(options?.jobId ? { "x-job-id": options.jobId } : {}),
      ...(options?.jobSlug ? { "x-job-slug": options.jobSlug } : {}),
      ...(options?.attempt ? { "x-attempt": options.attempt } : {}),
      ...(options?.runToken ? { "x-run-token": options.runToken } : {}),
      ...(options?.signature
        ? { [options.sigHeader ?? "x-strait-signature"]: options.signature }
        : {}),
      ...(options?.timestamp
        ? { "x-strait-timestamp": options.timestamp }
        : {}),
    },
    body: raw,
  };
};

const signedRequest = (
  payload: unknown,
  options: { jobSlug?: string | undefined; runId?: string | undefined } = {},
  secret = SECRET,
  timestamp = currentTimestamp()
): ServeRequest => {
  const raw = payload === undefined ? "" : JSON.stringify(payload);
  const sig = computeWebhookSignatureWithTimestamp(timestamp, raw, secret);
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
  run: async (payload) => ({ echoed: payload }),
};

describe("createServeHandler", () => {
  test("returns 405 for non-POST requests", async () => {
    const handler = createServeHandler({
      jobs: [echoJob],
      signingSecret: false,
    });
    const res = await handler(makeRequest({}, { method: "GET" }));
    expect(res.status).toBe(405);
  });

  test("returns 401 when signature missing and signingSecret set", async () => {
    const handler = createServeHandler({
      jobs: [echoJob],
      signingSecret: SECRET,
    });
    const res = await handler(makeRequest({}));
    expect(res.status).toBe(401);
    expect(JSON.parse(res.body)).toMatchObject({
      _tag: "SignatureError",
      reason: "missing",
    });
  });

  test("returns 401 when signature is invalid", async () => {
    const handler = createServeHandler({
      jobs: [echoJob],
      signingSecret: SECRET,
    });
    const req = makeRequest(
      {},
      { signature: "bad-signature", timestamp: currentTimestamp() }
    );
    const res = await handler(req);
    expect(res.status).toBe(401);
  });

  test("returns 401 with SignatureError when timestamp header missing", async () => {
    const handler = createServeHandler({
      jobs: [echoJob],
      signingSecret: SECRET,
    });
    const req = makeRequest({}, { signature: "anything" });
    const res = await handler(req);
    expect(res.status).toBe(401);
    expect(JSON.parse(res.body)).toMatchObject({
      _tag: "SignatureError",
      reason: "missing",
    });
  });

  test("returns 401 with ReplayWindowError when timestamp is stale", async () => {
    const stale = (Math.floor(Date.now() / 1000) - 600).toString();
    const raw = JSON.stringify({});
    const sig = computeWebhookSignatureWithTimestamp(stale, raw, SECRET);
    const handler = createServeHandler({
      jobs: [echoJob],
      signingSecret: SECRET,
    });
    const res = await handler({
      method: "POST",
      url: "/api/strait",
      headers: {
        "content-type": "application/json",
        "x-run-id": "r1",
        "x-strait-signature": sig,
        "x-strait-timestamp": stale,
      },
      body: raw,
    });
    expect(res.status).toBe(401);
    expect(JSON.parse(res.body)).toMatchObject({ _tag: "ReplayWindowError" });
  });

  test("custom replayWindowSecs is honoured", async () => {
    const stale = (Math.floor(Date.now() / 1000) - 30).toString();
    const raw = JSON.stringify({});
    const sig = computeWebhookSignatureWithTimestamp(stale, raw, SECRET);
    const handler = createServeHandler({
      jobs: [echoJob],
      signingSecret: SECRET,
      replayWindowSecs: 10,
    });
    const res = await handler({
      method: "POST",
      url: "/api/strait",
      headers: {
        "content-type": "application/json",
        "x-run-id": "r1",
        "x-strait-signature": sig,
        "x-strait-timestamp": stale,
      },
      body: raw,
    });
    expect(res.status).toBe(401);
    expect(JSON.parse(res.body)._tag).toBe("ReplayWindowError");
  });

  test("accepts valid HMAC signature", async () => {
    const handler = createServeHandler({
      jobs: [echoJob],
      signingSecret: SECRET,
    });
    const req = signedRequest({ x: 1 });
    const res = await handler(req);
    expect(res.status).toBe(200);
  });

  test("accepts X-Strait-Signature in the server's `v1=<hex>` form", async () => {
    const timestamp = currentTimestamp();
    const raw = JSON.stringify({});
    const sig = computeWebhookSignatureWithTimestamp(timestamp, raw, SECRET);
    const handler = createServeHandler({
      jobs: [echoJob],
      signingSecret: SECRET,
    });
    const res = await handler({
      method: "POST",
      url: "/api/strait",
      headers: {
        "content-type": "application/json",
        "x-run-id": "r1",
        "x-strait-signature": `v1=${sig}`,
        "x-strait-timestamp": timestamp,
      },
      body: raw,
    });
    expect(res.status).toBe(200);
  });

  test("accepts X-Strait-Signature in the comma-separated `t=,d=,v1=` form", async () => {
    const timestamp = currentTimestamp();
    const raw = JSON.stringify({});
    const sig = computeWebhookSignatureWithTimestamp(timestamp, raw, SECRET);
    const handler = createServeHandler({
      jobs: [echoJob],
      signingSecret: SECRET,
    });
    const res = await handler({
      method: "POST",
      url: "/api/strait",
      headers: {
        "content-type": "application/json",
        "x-run-id": "r1",
        "x-strait-signature": `t=${timestamp},d=delivery-id,v1=${sig}`,
        "x-strait-timestamp": timestamp,
      },
      body: raw,
    });
    expect(res.status).toBe(200);
  });

  test("returns 400 for invalid JSON body", async () => {
    const handler = createServeHandler({
      jobs: [echoJob],
      signingSecret: false,
    });
    const res = await handler({
      method: "POST",
      url: "/api/strait",
      headers: { "x-run-id": "r1" },
      body: "not json{{{",
    });
    expect(res.status).toBe(400);
  });

  test("returns 400 when X-Run-ID header missing", async () => {
    const handler = createServeHandler({
      jobs: [echoJob],
      signingSecret: false,
    });
    const res = await handler({
      method: "POST",
      url: "/api/strait",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(400);
  });

  test("returns 404 for unknown job slug", async () => {
    const handler = createServeHandler({
      jobs: [echoJob],
      signingSecret: false,
    });
    const res = await handler(makeRequest({}, { jobSlug: "nonexistent" }));
    expect(res.status).toBe(404);
  });

  test("returns 400 when multiple jobs registered and no X-Job-Slug header", async () => {
    const secondJob: ServeJob = { slug: "other", run: () => ({}) };
    const handler = createServeHandler({
      jobs: [echoJob, secondJob],
      signingSecret: false,
    });
    const res = await handler(makeRequest({}));
    expect(res.status).toBe(400);
    expect(JSON.parse(res.body).error).toMatch(X_JOB_SLUG_RE);
  });

  test("single-job-per-endpoint: routes without X-Job-Slug when only one job", async () => {
    const handler = createServeHandler({
      jobs: [echoJob],
      signingSecret: false,
    });
    const res = await handler(makeRequest({ hello: "world" }));
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body).output).toEqual({
      echoed: { hello: "world" },
    });
  });

  test("returns 404 when job has no run handler", async () => {
    const handler = createServeHandler({
      jobs: [{ slug: "no-run" }],
      signingSecret: false,
    });
    const res = await handler(makeRequest({}, { jobSlug: "no-run" }));
    expect(res.status).toBe(404);
  });

  test("returns 200 with output on successful execution", async () => {
    const handler = createServeHandler({
      jobs: [echoJob],
      signingSecret: false,
    });
    const res = await handler(
      makeRequest({ hello: "world" }, { jobSlug: "echo" })
    );
    expect(res.status).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.success).toBe(true);
    expect(body.output).toEqual({ echoed: { hello: "world" } });
  });

  test("returns 500 when job.run throws", async () => {
    const failJob: ServeJob = {
      slug: "fail",
      run: () => {
        throw new Error("kaboom");
      },
    };
    const handler = createServeHandler({
      jobs: [failJob],
      signingSecret: false,
    });
    const res = await handler(makeRequest({}, { jobSlug: "fail" }));
    expect(res.status).toBe(500);
    expect(JSON.parse(res.body).error).toBe("Internal job execution error");
  });

  test("calls onStart before run", async () => {
    const order: string[] = [];
    const job: ServeJob = {
      slug: "ordered",
      run: () => {
        order.push("run");
        return {};
      },
      onStart: () => {
        order.push("onStart");
      },
    };
    const handler = createServeHandler({ jobs: [job], signingSecret: false });
    await handler(makeRequest({}, { jobSlug: "ordered" }));
    expect(order).toEqual(["onStart", "run"]);
  });

  test("calls onSuccess after successful run", async () => {
    let captured: unknown;
    const job: ServeJob = {
      slug: "success",
      run: () => ({ result: 42 }),
      onSuccess: (ctx) => {
        captured = ctx.output;
      },
    };
    const handler = createServeHandler({ jobs: [job], signingSecret: false });
    await handler(makeRequest({}, { jobSlug: "success" }));
    expect(captured).toEqual({ result: 42 });
  });

  test("calls onFailure when run throws", async () => {
    let captured: unknown;
    const job: ServeJob = {
      slug: "failing",
      run: () => {
        throw new Error("oops");
      },
      onFailure: (ctx) => {
        captured = ctx.error;
      },
    };
    const handler = createServeHandler({ jobs: [job], signingSecret: false });
    await handler(makeRequest({}, { jobSlug: "failing" }));
    expect(captured).toBeInstanceOf(Error);
  });

  test("calls onError callback on failure", async () => {
    let captured: unknown;
    const job: ServeJob = {
      slug: "err",
      run: () => {
        throw new Error("boom");
      },
    };
    const handler = createServeHandler({
      jobs: [job],
      signingSecret: false,
      onError: (e) => {
        captured = e;
      },
    });
    await handler(makeRequest({}, { jobSlug: "err" }));
    expect(captured).toBeInstanceOf(Error);
  });

  test("onError receives ErrorContext with phase + meta", async () => {
    const ctxes: Array<{ error: unknown; ctx: unknown }> = [];
    const job: ServeJob = {
      slug: "err-ctx",
      run: () => {
        throw new Error("kaboom");
      },
    };
    const handler = createServeHandler({
      jobs: [job],
      signingSecret: false,
      onError: (caughtError, errorCtx) => {
        ctxes.push({ error: caughtError, ctx: errorCtx });
      },
    });
    await handler(
      makeRequest({}, { jobSlug: "err-ctx", runId: "run_ctx", attempt: "2" })
    );
    expect(ctxes.length).toBe(1);
    const { error, ctx } = ctxes[0] ?? { error: undefined, ctx: undefined };
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe("kaboom");
    expect(ctx).toEqual({
      source: "serve",
      phase: "execution",
      runId: "run_ctx",
      jobSlug: "err-ctx",
      attempt: 2,
    });
  });

  test("works without signingSecret (no HMAC check)", async () => {
    const handler = createServeHandler({
      jobs: [echoJob],
      signingSecret: false,
    });
    const res = await handler(makeRequest({ ok: true }));
    expect(res.status).toBe(200);
  });

  test("X-Attempt header parsed into RunContext attempt", async () => {
    let observed: number | undefined;
    const job: ServeJob = {
      slug: "attempt-check",
      run: (_p, ctx) => {
        observed = ctx.attempt;
        return {};
      },
    };
    const handler = createServeHandler({ jobs: [job], signingSecret: false });
    await handler(makeRequest({}, { jobSlug: "attempt-check", attempt: "3" }));
    expect(observed).toBe(3);
  });
});
