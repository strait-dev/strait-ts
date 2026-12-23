import { describe, expect, test } from "bun:test";
import type { ServeJob } from "../../src/serve";
import { serve } from "../../src/serve";
import type { CallContext } from "../../src/serve/job-call";
import { DeclaredErrorTypeId } from "../../src/serve/protocol";
import {
  endlessRequest,
  IDEMPOTENCY_KEY,
  JOB_ID,
  RUN_TOKEN,
  recordingJob,
  SECRET,
  signedRequest,
} from "./harness";

const DUPLICATE_SLUG = /two jobs with the slug "dup"/u;

type DeclaredBody = {
  readonly type: string;
  readonly message?: string;
  readonly retry?: boolean;
  readonly retryAfterMs?: number;
  readonly data?: unknown;
};

/** An error a job throws to declare its type and retry choice, as `defineError` classes do. */
const declared = (body: DeclaredBody) =>
  Object.assign(new Error(body.message ?? body.type), {
    [DeclaredErrorTypeId]: body,
  });

const send = async (
  handler: (request: Request) => Promise<Response>,
  request: Request | Promise<Request>
) => {
  const response = await handler(await request);
  return { response, text: await response.text() };
};

describe("the job call (apps/strait/internal/dispatch/http_target.go)", () => {
  test("the answer is the job's raw output, never wrapped", async () => {
    for (const output of [{ a: 1 }, [1, 2], "text", 42, true, null]) {
      const { job } = recordingJob("j", () => output);
      // biome-ignore lint/performance/noAwaitInLoops: sequential by design
      const { response, text } = await send(
        serve({ jobs: [job], signingSecret: SECRET }),
        signedRequest({ job: "j" })
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("application/json");
      expect(JSON.parse(text)).toEqual(output);
    }
  });

  test("an output of undefined answers 200 with no body, so the run has no output", async () => {
    const { job } = recordingJob("j", () => undefined);
    const { response, text } = await send(
      serve({ jobs: [job], signingSecret: SECRET }),
      signedRequest({ job: "j" })
    );
    expect(response.status).toBe(200);
    expect(text).toBe("");
  });

  test("an output that is not JSON is a declared error that is not retried", async () => {
    const { job } = recordingJob("j", () => ({ big: 1n }));
    const { response, text } = await send(
      serve({ jobs: [job], signingSecret: SECRET }),
      signedRequest({ job: "j" })
    );
    expect(response.status).toBe(422);
    expect(response.headers.get("content-type")).toBe(
      "application/vnd.strait.error+json"
    );
    expect(JSON.parse(text)).toMatchObject({
      type: "strait.not_json",
      retry: false,
    });
  });

  test("the job gets every fact of the call from its headers", async () => {
    const { job, calls } = recordingJob("j", () => null);
    const deadline = new Date(Date.now() + 60_000);
    await send(
      serve({ jobs: [job], signingSecret: SECRET }),
      signedRequest({
        job: "j",
        jobId: JOB_ID,
        deadline,
        headers: {
          "x-attempt": "3",
          "x-secret-stripe_key": "sk_test_1",
          "x-previous-error": "boom",
          "x-last-checkpoint": '{"page":4}',
          "x-checkpoint-at": "2026-12-21T10:00:00Z",
        },
      })
    );
    const ctx = calls[0]?.ctx as CallContext;
    expect<string>(ctx.runId).toBe("run_01J9Z3V6Q7RUN");
    expect(ctx.attempt).toBe(3);
    expect(ctx.idempotencyKey).toBe(IDEMPOTENCY_KEY);
    expect(ctx.deadline?.toISOString()).toBe(deadline.toISOString());
    expect(ctx.secrets).toEqual({ stripe_key: "sk_test_1" });
    expect(ctx.previousError).toBe("boom");
    expect(ctx.lastCheckpoint).toEqual({ page: 4 });
    expect(ctx.lastCheckpointAt).toBe("2026-12-21T10:00:00Z");
    expect(ctx.trace?.traceparent).toBe(
      "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01"
    );
    expect(ctx.signal.aborted).toBe(false);
  });

  test("a declared error is answered as application/vnd.strait.error+json with Retry-After", async () => {
    const { job } = recordingJob("j", () => {
      throw declared({
        type: "rate_limited",
        message: "slow down",
        retryAfterMs: 2500,
        data: { bucket: "a" },
      });
    });
    const { response, text } = await send(
      serve({ jobs: [job], signingSecret: SECRET }),
      signedRequest({ job: "j" })
    );
    expect(response.status).toBe(503);
    expect(response.headers.get("content-type")).toBe(
      "application/vnd.strait.error+json"
    );
    expect(response.headers.get("retry-after")).toBe("3");
    expect(JSON.parse(text)).toEqual({
      type: "rate_limited",
      message: "slow down",
      retry_after_ms: 2500,
      data: { bucket: "a" },
    });
  });

  test("a declared error that is not retried says retry: false", async () => {
    const { job } = recordingJob("j", async () => {
      await Promise.resolve();
      throw declared({
        type: "card_declined",
        retry: false,
        data: { code: "fraud" },
      });
    });
    const { response, text } = await send(
      serve({ jobs: [job], signingSecret: SECRET }),
      signedRequest({ job: "j" })
    );
    expect(response.status).toBe(422);
    expect(JSON.parse(text)).toEqual({
      type: "card_declined",
      retry: false,
      data: { code: "fraud" },
    });
  });

  test("a declared error with a type Strait refuses is answered as an undeclared failure", async () => {
    const { job } = recordingJob("j", () => {
      throw declared({ type: "9 not a type" });
    });
    const { response, text } = await send(
      serve({ jobs: [job], signingSecret: SECRET }),
      signedRequest({ job: "j" })
    );
    expect(response.status).toBe(500);
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(JSON.parse(text).error.code).toBe("strait.job_failed");
  });

  test("an undeclared error answers 500 with its message, so Strait retries by its policy", async () => {
    const { job } = recordingJob("j", () => {
      throw new TypeError("db down");
    });
    const { response, text } = await send(
      serve({ jobs: [job], signingSecret: SECRET }),
      signedRequest({ job: "j" })
    );
    expect(response.status).toBe(500);
    expect(JSON.parse(text)).toEqual({
      error: { code: "strait.job_failed", message: "TypeError: db down" },
    });
  });

  test("an error whose message holds the signing secret or the run token is answered without them", async () => {
    const { job } = recordingJob("j", () => {
      throw new Error(`bad key ${SECRET} for ${RUN_TOKEN}`);
    });
    const { text } = await send(
      serve({ jobs: [job], signingSecret: SECRET }),
      signedRequest({ job: "j" })
    );
    expect(JSON.parse(text).error.message).toBe(
      "Error: bad key [secret] for [secret]"
    );
  });

  test("a payload that fails the input schema is a declared error with the field paths and no values", async () => {
    const calls: unknown[] = [];
    const job: ServeJob<{ readonly to: string }, string> = {
      slug: "j",
      input: {
        "~standard": {
          version: 1,
          vendor: "test",
          validate: (value) =>
            typeof (value as { to?: unknown }).to === "string"
              ? { value: value as { to: string } }
              : {
                  issues: [
                    { message: "Expected a string, got 7", path: ["to"] },
                  ],
                },
        },
      },
      run: (input) => {
        calls.push(input);
        return input.to;
      },
    };
    const { response, text } = await send(
      serve({ jobs: [job], signingSecret: SECRET }),
      signedRequest({ job: "j", body: '{"to":7}' })
    );
    expect(response.status).toBe(422);
    expect(JSON.parse(text)).toMatchObject({
      type: "strait.invalid_input",
      retry: false,
      data: { paths: ["to"] },
    });
    expect(text).not.toContain("got 7");
    expect(calls.length).toBe(0);
  });

  test("a payload that is not JSON is refused before the job runs", async () => {
    const { job, calls } = recordingJob("j", () => null);
    const { response, text } = await send(
      serve({ jobs: [job], signingSecret: SECRET }),
      signedRequest({ job: "j", body: "{nope" })
    );
    expect(response.status).toBe(422);
    expect(JSON.parse(text).type).toBe("strait.invalid_input");
    expect(calls.length).toBe(0);
  });

  test("a call without Strait-Idempotency-Key is refused: every v2 call carries one", async () => {
    const { job, calls } = recordingJob("j", () => null);
    const { response } = await send(
      serve({ jobs: [job], signingSecret: SECRET }),
      signedRequest({ job: "j", idempotencyKey: undefined })
    );
    expect(response.status).toBe(400);
    expect(calls.length).toBe(0);
  });

  test("a call without X-Run-Id gets 401: the signature of a job call covers the run id", async () => {
    const { job, calls } = recordingJob("j", () => null);
    const request = await signedRequest({ job: "j" });
    request.headers.delete("x-run-id");
    const { response, text } = await send(
      serve({ jobs: [job], signingSecret: SECRET }),
      request
    );
    expect(response.status).toBe(401);
    expect(JSON.parse(text).error.code).toBe("strait.missing_run_id");
    expect(calls.length).toBe(0);
  });

  test("a method other than POST gets 405", async () => {
    const { job } = recordingJob("j", () => null);
    const response = await serve({ jobs: [job], signingSecret: SECRET })(
      new Request("https://x.test/api", { method: "GET" })
    );
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("POST");
  });

  test("a body over the call limit gets 413 without reading it all", async () => {
    const { job, calls } = recordingJob("j", () => null);
    const { response } = await send(
      serve({ jobs: [job], signingSecret: SECRET }),
      signedRequest({ job: "j", body: `"${"x".repeat(4 * 1024 * 1024)}"` })
    );
    expect(response.status).toBe(413);
    expect(calls.length).toBe(0);
  });

  test("a body without a length is not read past the call limit", async () => {
    const { request, sent } = endlessRequest();
    const response = await serve({ jobs: [], signingSecret: SECRET })(request);
    expect(response.status).toBe(413);
    expect(sent()).toBeLessThan(6 * 1024 * 1024);
  });
});

describe("routing (?strait_job=<slug>, then X-Job-Id)", () => {
  const two = () => {
    const a = recordingJob("job-a", () => "a");
    const b = recordingJob("job-b", () => "b");
    return {
      a,
      b,
      handler: serve({
        jobs: [a.job, { ...b.job, id: JOB_ID }],
        signingSecret: SECRET,
      }),
    };
  };

  test("?strait_job=<slug> in the endpoint URL picks the job", async () => {
    const { handler } = two();
    expect(
      JSON.parse((await send(handler, signedRequest({ job: "job-a" }))).text)
    ).toBe("a");
    expect(
      JSON.parse((await send(handler, signedRequest({ job: "job-b" }))).text)
    ).toBe("b");
  });

  test("X-Job-Id picks the job a registration mapped, when the URL names none", async () => {
    const { handler } = two();
    expect(
      JSON.parse((await send(handler, signedRequest({ jobId: JOB_ID }))).text)
    ).toBe("b");
  });

  test("the slug wins over X-Job-Id", async () => {
    const { handler } = two();
    expect(
      JSON.parse(
        (await send(handler, signedRequest({ job: "job-a", jobId: JOB_ID })))
          .text
      )
    ).toBe("a");
  });

  test("an endpoint that serves one job runs it without a name", async () => {
    const { job } = recordingJob("only", () => "only");
    expect(
      JSON.parse(
        (
          await send(
            serve({ jobs: [job], signingSecret: SECRET }),
            signedRequest({ jobId: "job_other" })
          )
        ).text
      )
    ).toBe("only");
  });

  test("an unknown slug, or no name with several jobs, gets 404 with the jobs served and the fix", async () => {
    const { handler, a, b } = two();
    for (const request of [
      signedRequest({ job: "nope" }),
      signedRequest({ jobId: "job_unknown" }),
      signedRequest({}),
    ]) {
      // biome-ignore lint/performance/noAwaitInLoops: sequential by design
      const { response, text } = await send(handler, request);
      expect(response.status).toBe(404);
      const { error } = JSON.parse(text);
      expect(error.code).toBe("strait.unknown_job");
      expect(error.message).toContain("job-a, job-b");
    }
    expect(a.calls.length + b.calls.length).toBe(0);
  });

  test("two jobs with one slug stop serve() from starting", () => {
    const { job } = recordingJob("dup", () => null);
    expect(() => serve({ jobs: [job, job], signingSecret: SECRET })).toThrow(
      DUPLICATE_SLUG
    );
  });
});

describe("the workflow call seam", () => {
  const workflowCall = (options: Parameters<typeof signedRequest>[0] = {}) =>
    signedRequest({
      contentType: "application/vnd.strait.workflow-call+json",
      body: '{"protocol":"1.0"}',
      ...options,
    });

  test("a signed workflow call is refused as unknown_workflow until serve() serves workflows; no job runs", async () => {
    const { job, calls } = recordingJob("j", () => null);
    const { response, text } = await send(
      serve({ jobs: [job], signingSecret: SECRET }),
      workflowCall()
    );
    expect(response.status).toBe(404);
    expect(response.headers.get("strait-refusal")).toBe("unknown_workflow");
    expect(response.headers.get("strait-protocol")).toBe("1.0");
    expect(JSON.parse(text)).toMatchObject({
      protocol: "1.0",
      refusal: "unknown_workflow",
    });
    expect(calls.length).toBe(0);
  });

  test("an unsigned workflow call is invalid_signature, a stale one stale_signature", async () => {
    const handler = serve({ jobs: [], signingSecret: SECRET });
    const unsigned = await send(handler, workflowCall({ signature: null }));
    expect(unsigned.response.status).toBe(401);
    expect(unsigned.response.headers.get("strait-refusal")).toBe(
      "invalid_signature"
    );
    const stale = await send(
      handler,
      workflowCall({ signedAt: Math.floor(Date.now() / 1000) - 3600 })
    );
    expect(stale.response.status).toBe(401);
    expect(stale.response.headers.get("strait-refusal")).toBe(
      "stale_signature"
    );
  });
});
