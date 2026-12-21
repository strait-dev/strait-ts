/**
 * What registration and every other call of the client rely on: retries of 429 and 503 with `Retry-After` and the
 * same idempotency key (SDK-156), a clear error for a bad key that never prints it (SDK-157), and pipelines created
 * on `/v2/pipelines`.
 */
import { describe, expect, test } from "bun:test";
import { Schema } from "effect";
import type { StraitError } from "../src/client/errors";
import { JobId, RunId } from "../src/client/ids";
import { createClient } from "../src/client/promise";
import { isStraitError } from "../src/job/context";
import { defineJob } from "../src/job/define";
import {
  createPipelineRequest,
  definePipeline,
  registerPipeline,
} from "../src/pipeline/index";
import type { Route } from "./support/fake-api";
import { apiError, BASE_URL, fakeApi, json } from "./support/fake-api";

const KEY = "strait_live_k3y_never_print_me";

const client = (
  route: Route,
  retry?: { attempts?: number; maxDelayMs?: number }
) => {
  const api = fakeApi(route);
  return {
    client: createClient({
      baseUrl: BASE_URL,
      apiKey: KEY,
      fetch: api.fetch,
      retry: retry ?? { maxDelayMs: 5 },
    }),
    seen: api.seen,
  };
};

const rejection = async (promise: Promise<unknown>): Promise<StraitError> => {
  try {
    await promise;
  } catch (error) {
    if (isStraitError(error)) {
      return error;
    }
    throw error;
  }
  throw new Error("expected the call to reject with a StraitError");
};

const thrown = (run: () => unknown): StraitError => {
  try {
    run();
  } catch (error) {
    if (isStraitError(error)) {
      return error;
    }
    throw error;
  }
  throw new Error("expected a StraitError to be thrown");
};

const trigger = {
  path: { job_id: JobId("job_1") },
  body: { payload: { orderId: "o_1" } },
};

const NOW = "2026-12-21T00:00:00Z";
const UUID = /^[0-9a-f-]{36}$/u;

const pipeline = (slug: string) => ({
  id: "pipe_1",
  name: slug,
  slug,
  project_id: "proj_1",
  enabled: true,
  version: 1,
  steps: [],
  created_at: NOW,
  updated_at: NOW,
});

const everythingSaid = (error: StraitError): string =>
  [
    error.message,
    String(error),
    JSON.stringify(error),
    error.stack ?? "",
    JSON.stringify(error.details ?? []),
  ].join("\n");

describe("retries (SDK-156)", () => {
  test("SDK-156: a 429 is retried after its Retry-After with the same idempotency key", async () => {
    const { client: strait, seen } = client(
      (_request, index) =>
        index < 2
          ? apiError(429, "rate_limited", "slow down", {
              headers: { "Retry-After": "0.05" },
            })
          : json(201, { id: "run_9", idempotency_hit: false }),
      { maxDelayMs: 1000 }
    );

    const started = performance.now();
    const triggered = await strait.jobs.trigger(trigger);
    const elapsed = performance.now() - started;

    expect(triggered.id).toBe(RunId("run_9"));
    expect(seen.length).toBe(3);
    expect(elapsed).toBeGreaterThanOrEqual(90);
    const keys = seen.map((request) => request.headers.get("Idempotency-Key"));
    expect(keys[0]).toMatch(UUID);
    expect(new Set(keys).size).toBe(1);
    expect(seen.every((request) => request.text === seen[0]?.text)).toBe(true);
  });

  test("SDK-156: the key the caller gives is the one every retry sends", async () => {
    const { client: strait, seen } = client((_request, index) =>
      index === 0
        ? apiError(503, "service_unavailable", "busy")
        : json(201, { id: "run_9", idempotency_hit: true })
    );

    await strait.jobs.trigger({
      ...trigger,
      headers: { "Idempotency-Key": "order-o_1" },
    });

    expect(
      seen.map((request) => request.headers.get("Idempotency-Key"))
    ).toEqual(["order-o_1", "order-o_1"]);
  });

  test("SDK-156: a 503 is retried for a safe call and not for a POST without an idempotency key", async () => {
    const safe = client((_request, index) =>
      index === 0
        ? apiError(503, "service_unavailable", "busy")
        : json(200, { data: [], has_more: false })
    );
    await safe.client.runs.list();
    expect(safe.seen.length).toBe(2);

    const unsafe = client(() => apiError(503, "service_unavailable", "busy"));
    const error = await rejection(
      unsafe.client.runs.cancel({ path: { run_id: RunId("run_1") } })
    );
    expect(error.code).toBe("service_unavailable");
    expect(unsafe.seen.length).toBe(1);
  });

  test("SDK-156: retries stop at the bound and give the last error of the server", async () => {
    const { client: strait, seen } = client(
      () =>
        apiError(429, "rate_limited", "slow down", {
          headers: { "Retry-After": "0" },
        }),
      { attempts: 2, maxDelayMs: 5 }
    );

    const error = await rejection(strait.jobs.trigger(trigger));

    expect(seen.length).toBe(3);
    expect(error.code).toBe("rate_limited");
    expect(error.status).toBe(429);
    expect(error.requestId).toBe("req_test_1");
    expect(error.message).toContain("retry.attempts");
  });

  test("SDK-156: a Retry-After longer than maxDelayMs is not waited for", async () => {
    const { client: strait, seen } = client(
      () =>
        apiError(429, "rate_limited", "slow down", {
          headers: { "Retry-After": "120" },
        }),
      { maxDelayMs: 1000 }
    );

    const started = performance.now();
    const error = await rejection(strait.jobs.trigger(trigger));

    expect(performance.now() - started).toBeLessThan(500);
    expect(seen.length).toBe(1);
    expect(error.retryAfterMs).toBe(120_000);
  });
});

describe("credentials (SDK-157)", () => {
  test("SDK-157: a bad key gives authentication_required with the fix and without the key", async () => {
    const { client: strait, seen } = client(() =>
      apiError(401, "authentication_required", "the API key is not valid")
    );

    const error = await rejection(strait.runs.list());

    expect(seen.length).toBe(1);
    expect(seen[0]?.headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(error.code).toBe("authentication_required");
    expect(error.status).toBe(401);
    expect(error.message).toContain("the API key is not valid");
    expect(error.message).toContain("Set a valid API key");
    expect(error.message).toContain(
      "https://docs.strait.dev/errors/authentication_required"
    );
    expect(everythingSaid(error)).not.toContain(KEY);
  });

  test("SDK-157: options that are not valid name the problem without printing the key", () => {
    const insecure = thrown(() =>
      createClient({ baseUrl: "http://api.strait.dev", apiKey: KEY })
    );
    expect(insecure.code).toBe("strait.invalid_config");
    expect(insecure.message).toContain("baseUrl");
    expect(everythingSaid(insecure)).not.toContain(KEY);

    const empty = thrown(() => createClient({ baseUrl: BASE_URL, apiKey: "" }));
    expect(empty.code).toBe("strait.invalid_config");
    expect(empty.message).toContain("apiKey");

    const negative = thrown(() =>
      createClient({ baseUrl: BASE_URL, apiKey: KEY, retry: { attempts: -1 } })
    );
    expect(negative.code).toBe("strait.invalid_config");
    expect(everythingSaid(negative)).not.toContain(KEY);
  });

  test("SDK-157: a network failure names the host and not the key", async () => {
    const strait = createClient({
      baseUrl: BASE_URL,
      apiKey: KEY,
      retry: { attempts: 0 },
      fetch: () =>
        Promise.reject(new TypeError(`connect ECONNREFUSED with ${KEY}`)),
    });

    const error = await rejection(strait.runs.list());

    expect(error.code).toBe("strait.transport");
    expect(error.message).toContain("api.strait.test");
    expect(everythingSaid(error)).not.toContain(KEY);
  });
});

describe("pipelines", () => {
  const reserve = defineJob(
    { slug: "reserve-stock", input: Schema.Unknown },
    () => "reserved"
  );
  const charge = defineJob(
    { slug: "charge-order", input: Schema.Unknown },
    () => "charged"
  );

  test("definePipeline refuses an unknown dependency, a cycle, no steps and a bad slug", () => {
    const unknown = thrown(() =>
      definePipeline({
        slug: "fulfil",
        steps: { charge: { job: charge, dependsOn: ["reserve"] } },
      })
    );
    expect(unknown.code).toBe("strait.invalid_input");
    expect(unknown.field).toBe("steps.charge.dependsOn");

    const cycle = thrown(() =>
      definePipeline({
        slug: "fulfil",
        steps: {
          a: { job: reserve, dependsOn: ["b"] },
          b: { job: charge, dependsOn: ["a"] },
        },
      })
    );
    expect(cycle.message).toContain("cycle: a -> b -> a");

    expect(
      thrown(() => definePipeline({ slug: "fulfil", steps: {} })).field
    ).toBe("steps");
    expect(
      thrown(() => definePipeline({ slug: "-bad", steps: { a: {} } })).field
    ).toBe("slug");
  });

  test("registerPipeline creates it on POST /v2/pipelines with the steps in dependency order", async () => {
    const fulfil = definePipeline({
      slug: "fulfil-order",
      description: "reserve, then charge",
      steps: {
        charge: {
          job: charge,
          dependsOn: ["reserve"],
          settings: { retry_max_attempts: 3 },
        },
        reserve: { job: reserve },
        notify: { job: JobId("job_notify"), dependsOn: ["charge"] },
      },
      settings: { max_parallel_steps: 2 },
    });
    const { client: strait, seen } = client(() =>
      json(201, pipeline("fulfil-order"))
    );

    const created = await registerPipeline(strait, fulfil, {
      "reserve-stock": JobId("job_reserve"),
      "charge-order": JobId("job_charge"),
    });

    expect(created.slug).toBe("fulfil-order");
    expect(seen.map((request) => `${request.method} ${request.path}`)).toEqual([
      "POST /v2/pipelines",
    ]);
    expect(seen[0]?.json).toEqual({
      max_parallel_steps: 2,
      slug: "fulfil-order",
      name: "fulfil-order",
      description: "reserve, then charge",
      steps: [
        { step_ref: "reserve", job_id: "job_reserve" },
        {
          retry_max_attempts: 3,
          step_ref: "charge",
          depends_on: ["reserve"],
          job_id: "job_charge",
        },
        { step_ref: "notify", depends_on: ["charge"], job_id: "job_notify" },
      ],
    });
  });

  test("a step whose job id is not known is refused before any request", () => {
    const fulfil = definePipeline({
      slug: "fulfil",
      steps: { reserve: { job: reserve } },
    });
    const error = thrown(() => createPipelineRequest(fulfil, {}));
    expect(error.code).toBe("strait.invalid_input");
    expect(error.field).toBe("steps.reserve.job");
  });
});
