import { describe, expect, test } from "bun:test";
import { computeWebhookSignatureWithTimestamp } from "../src/node/webhooks";
import {
  createServeHandler,
  type ServeJob,
  type ServeRequest,
} from "../src/serve";

const SECRET = "test-signing-secret";

const currentTimestamp = (): string => Math.floor(Date.now() / 1000).toString();

const makeRequest = (
  body: Record<string, unknown>,
  options?: {
    method?: string;
    signature?: string;
    sigHeader?: string;
    timestamp?: string;
  }
): ServeRequest => {
  const raw = JSON.stringify(body);
  return {
    method: options?.method ?? "POST",
    url: "/api/strait",
    headers: {
      "content-type": "application/json",
      ...(options?.signature
        ? { [options?.sigHeader ?? "x-strait-signature"]: options.signature }
        : {}),
      ...(options?.timestamp
        ? { "x-strait-timestamp": options.timestamp }
        : {}),
    },
    body: raw,
  };
};

const signedRequest = (
  body: Record<string, unknown>,
  secret = SECRET,
  timestamp = currentTimestamp()
): ServeRequest => {
  const raw = JSON.stringify(body);
  const sig = computeWebhookSignatureWithTimestamp(timestamp, raw, secret);
  return {
    method: "POST",
    url: "/api/strait",
    headers: {
      "content-type": "application/json",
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
    const handler = createServeHandler({ jobs: [echoJob] });
    const res = await handler(makeRequest({}, { method: "GET" }));
    expect(res.status).toBe(405);
  });

  test("returns 401 when signature missing and signingSecret set", async () => {
    const handler = createServeHandler({
      jobs: [echoJob],
      signingSecret: SECRET,
    });
    const res = await handler(
      makeRequest({ job_slug: "echo", run_id: "r1", payload: {} })
    );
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
      { job_slug: "echo", run_id: "r1", payload: {} },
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
    const req = makeRequest(
      { job_slug: "echo", run_id: "r1", payload: {} },
      { signature: "anything" }
    );
    const res = await handler(req);
    expect(res.status).toBe(401);
    expect(JSON.parse(res.body)).toMatchObject({
      _tag: "SignatureError",
      reason: "missing",
    });
  });

  test("returns 401 with ReplayWindowError when timestamp is stale", async () => {
    const stale = (Math.floor(Date.now() / 1000) - 600).toString();
    const raw = JSON.stringify({
      job_slug: "echo",
      run_id: "r1",
      payload: {},
    });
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
    const raw = JSON.stringify({
      job_slug: "echo",
      run_id: "r1",
      payload: {},
    });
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
    const req = signedRequest({
      job_slug: "echo",
      run_id: "r1",
      payload: { x: 1 },
    });
    const res = await handler(req);
    expect(res.status).toBe(200);
  });

  test("accepts X-Strait-Signature in the server's `v1=<hex>` form", async () => {
    const timestamp = currentTimestamp();
    const raw = JSON.stringify({ job_slug: "echo", run_id: "r1", payload: {} });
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
        "x-strait-signature": `v1=${sig}`,
        "x-strait-timestamp": timestamp,
      },
      body: raw,
    });
    expect(res.status).toBe(200);
  });

  test("accepts X-Strait-Signature in the comma-separated `t=,d=,v1=` form", async () => {
    const timestamp = currentTimestamp();
    const raw = JSON.stringify({ job_slug: "echo", run_id: "r1", payload: {} });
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
        "x-strait-signature": `t=${timestamp},d=delivery-id,v1=${sig}`,
        "x-strait-timestamp": timestamp,
      },
      body: raw,
    });
    expect(res.status).toBe(200);
  });

  test("returns 400 for invalid JSON body", async () => {
    const handler = createServeHandler({ jobs: [echoJob] });
    const res = await handler({
      method: "POST",
      url: "/api/strait",
      headers: {},
      body: "not json{{{",
    });
    expect(res.status).toBe(400);
  });

  test("returns 400 when job_slug or run_id missing", async () => {
    const handler = createServeHandler({ jobs: [echoJob] });
    const res = await handler(makeRequest({ payload: {} }));
    expect(res.status).toBe(400);
  });

  test("returns 404 for unknown job slug", async () => {
    const handler = createServeHandler({ jobs: [echoJob] });
    const res = await handler(
      makeRequest({ job_slug: "nonexistent", run_id: "r1", payload: {} })
    );
    expect(res.status).toBe(404);
  });

  test("returns 404 when job has no run handler", async () => {
    const handler = createServeHandler({ jobs: [{ slug: "no-run" }] });
    const res = await handler(
      makeRequest({ job_slug: "no-run", run_id: "r1", payload: {} })
    );
    expect(res.status).toBe(404);
  });

  test("returns 200 with output on successful execution", async () => {
    const handler = createServeHandler({ jobs: [echoJob] });
    const res = await handler(
      makeRequest({
        job_slug: "echo",
        run_id: "r1",
        payload: { hello: "world" },
      })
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
    const handler = createServeHandler({ jobs: [failJob] });
    const res = await handler(
      makeRequest({ job_slug: "fail", run_id: "r1", payload: {} })
    );
    expect(res.status).toBe(500);
    expect(JSON.parse(res.body).message).toBe("kaboom");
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
    const handler = createServeHandler({ jobs: [job] });
    await handler(
      makeRequest({ job_slug: "ordered", run_id: "r1", payload: {} })
    );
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
    const handler = createServeHandler({ jobs: [job] });
    await handler(
      makeRequest({ job_slug: "success", run_id: "r1", payload: {} })
    );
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
    const handler = createServeHandler({ jobs: [job] });
    await handler(
      makeRequest({ job_slug: "failing", run_id: "r1", payload: {} })
    );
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
      onError: (e) => {
        captured = e;
      },
    });
    await handler(makeRequest({ job_slug: "err", run_id: "r1", payload: {} }));
    expect(captured).toBeInstanceOf(Error);
  });

  test("works without signingSecret (no HMAC check)", async () => {
    const handler = createServeHandler({ jobs: [echoJob] });
    const res = await handler(
      makeRequest({ job_slug: "echo", run_id: "r1", payload: { ok: true } })
    );
    expect(res.status).toBe(200);
  });
});
