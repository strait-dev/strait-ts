/**
 * Registration and what it relies on: retries of 429 and 503 with `Retry-After` and the same idempotency key
 * (SDK-156), a clear error for a bad key that never prints it (SDK-157), pipelines on `/v2/pipelines`, jobs kept in
 * step on `/v2/jobs` and workflows on `/v2/workflows/register` (SDK-150, DISP-153), the bundle file (SDK-149), the
 * code version the running code reports and `version_gone` (SDK-152), and the compatibility table (SDK-155).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BunServices } from "@effect/platform-bun";
import { Effect, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { FetchHttpClient } from "effect/http";
import { checkCompatibility } from "../scripts/check-compat";
import { makeClient } from "../src/client/client";
import type { StraitError } from "../src/client/errors";
import { JobId, RunId } from "../src/client/ids";
import { createClient } from "../src/client/promise";
import { isStraitError } from "../src/job/context";
import { defineJob } from "../src/job/define";
import { readStraitEnv, registerFromEnv, writeBundle } from "../src/node/index";
import {
  createPipelineRequest,
  definePipeline,
  registerPipeline,
} from "../src/pipeline/index";
import {
  HOST_COMMIT_VARIABLES,
  HOST_URL_VARIABLES,
} from "../src/register/definitions";
import {
  register as registerEffect,
  resolveCodeVersion as resolveCodeVersionEffect,
} from "../src/register/effect";
import {
  jobEndpointUrl,
  register,
  registerWorkflows,
  resolveCodeVersion,
  syncJobs,
} from "../src/register/index";
import { serve } from "../src/serve/index";
import { WORKFLOW_PROTOCOL } from "../src/serve/protocol-version";
import type { WorkerOptions } from "../src/worker/index";
import { createWorker } from "../src/worker/index";
import { PROTOCOL_VERSION } from "../src/worker/protocol";
import { defineWorkflow } from "../src/workflow/index";
import { SECRET, signedRequest } from "./serve/harness";
import type { Route } from "./support/fake-api";
import { apiError, BASE_URL, fakeApi, json } from "./support/fake-api";
import { goldenServer, makeFakeGateway } from "./worker/fake-gateway";

const KEY = "strait_live_k3y_never_print_me";

const client = (
  route: Route,
  retry?: { maxRetries?: number; maxDelay?: number }
) => {
  const api = fakeApi(route);
  return {
    client: createClient({
      apiUrl: BASE_URL,
      apiKey: KEY,
      fetch: api.fetch,
      retry: retry ?? { maxDelay: 5 },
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
      { maxDelay: 1000 }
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
      { maxRetries: 2, maxDelay: 5 }
    );

    const error = await rejection(strait.jobs.trigger(trigger));

    expect(seen.length).toBe(3);
    expect(error.code).toBe("rate_limited");
    expect(error.status).toBe(429);
    expect(error.requestId).toBe("req_test_1");
    expect(error.message).toContain("retry.maxRetries");
  });

  test("SDK-156: a Retry-After longer than maxDelay is not waited for", async () => {
    const { client: strait, seen } = client(
      () =>
        apiError(429, "rate_limited", "slow down", {
          headers: { "Retry-After": "120" },
        }),
      { maxDelay: 1000 }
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
      createClient({ apiUrl: "http://api.strait.dev", apiKey: KEY })
    );
    expect(insecure.code).toBe("strait.invalid_config");
    expect(insecure.message).toContain("apiUrl");
    expect(everythingSaid(insecure)).not.toContain(KEY);

    const empty = thrown(() => createClient({ apiUrl: BASE_URL, apiKey: "" }));
    expect(empty.code).toBe("strait.invalid_config");
    expect(empty.message).toContain("apiKey");

    const negative = thrown(() =>
      createClient({ apiUrl: BASE_URL, apiKey: KEY, retry: { maxRetries: -1 } })
    );
    expect(negative.code).toBe("strait.invalid_config");
    expect(everythingSaid(negative)).not.toContain(KEY);
  });

  test("SDK-157: a network failure names the host and not the key", async () => {
    const strait = createClient({
      apiUrl: BASE_URL,
      apiKey: KEY,
      retry: { maxRetries: 0 },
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

// ---------------------------------------------------------------------------------------------------------------------
// PR 7: registration and code versions (SDK-149, SDK-150, SDK-152, SDK-155, DISP-153)
// ---------------------------------------------------------------------------------------------------------------------

const HANDLER = "https://shop.example.com/api/strait";
const Email = Schema.Struct({ to: Schema.String });
const sendEmail = defineJob(
  { slug: "send-email", input: Email, description: "Sends one email" },
  async (input) => ({ sent: input.to })
);
const chargeOrder = defineJob(
  {
    slug: "charge-order",
    input: Schema.Struct({ orderId: Schema.String }),
    output: Schema.Struct({ chargedAt: Schema.DateFromString }),
  },
  async () => ({ chargedAt: new Date(0) })
);
const checkout = {
  slug: "checkout",
  input: Schema.Struct({ cartId: Schema.String }),
  versionGonePolicy: "hold",
  retry: { maxAttempts: 3, backoff: "exponential" },
} as const;

type StoredJob = Record<string, unknown> & { readonly id: string };

const JOB_PATH = /^\/v2\/jobs\/(?<id>[^/]+)$/u;

/**
 * A Strait API with state: jobs on /v2/jobs and code versions on /v2/workflows/register, behind an API key. It
 * answers as the server does: `unchanged` for a code version registered with the same workflows, and
 * `code_version_conflict` for one registered with others.
 */
const fakeStrait = () => {
  const jobs = new Map<string, StoredJob>();
  const versions = new Map<string, string>();
  const api = fakeApi((request) => {
    if (request.headers.get("authorization") !== `Bearer ${KEY}`) {
      return apiError(
        401,
        "authentication_required",
        "The API key is not valid"
      );
    }
    const body = request.json as Record<string, unknown>;
    if (request.method === "GET" && request.path === "/v2/jobs") {
      const slug = request.url.searchParams.get("slug");
      const data = [...jobs.values()].filter(
        (job) => slug === null || job.slug === slug
      );
      return json(200, { data, has_more: false });
    }
    if (request.method === "POST" && request.path === "/v2/jobs") {
      const { endpoint_signing_secret: _secret, ...fields } = body;
      const job: StoredJob = {
        project_id: "proj_1",
        enabled: true,
        max_attempts: 3,
        timeout_secs: 300,
        version: 1,
        created_at: NOW,
        updated_at: NOW,
        ...fields,
        id: `job_${jobs.size + 1}`,
      };
      jobs.set(String(job.slug), job);
      return json(201, job);
    }
    const patch = JOB_PATH.exec(request.path);
    if (request.method === "PATCH" && patch !== null) {
      const job = [...jobs.values()].find(
        (each) => each.id === patch.groups?.id
      );
      if (job === undefined) {
        return apiError(404, "not_found", "No such job");
      }
      const updated = { ...job, ...body, version: Number(job.version) + 1 };
      jobs.set(String(job.slug), updated);
      return json(200, updated);
    }
    if (
      request.method === "POST" &&
      request.path === "/v2/workflows/register"
    ) {
      const codeVersion = String(body.code_version);
      const definitions = JSON.stringify(body.workflows);
      const known = versions.get(codeVersion);
      if (known !== undefined && known !== definitions) {
        return apiError(
          409,
          "code_version_conflict",
          "This code version was registered with other workflows"
        );
      }
      versions.set(codeVersion, definitions);
      const workflows = body.workflows as readonly Record<string, unknown>[];
      return json(200, {
        protocol: "1.0",
        workflows: workflows.map((workflow) => ({
          slug: workflow.slug,
          workflow_id: `wf_${String(workflow.slug)}`,
          status: known === undefined ? "created" : "unchanged",
          current: true,
          version_gone_policy: workflow.version_gone_policy ?? "move_on",
        })),
      });
    }
    return apiError(404, "not_found", `${request.method} ${request.path}`);
  });
  return {
    ...api,
    jobs,
    client: createClient({
      apiUrl: BASE_URL,
      apiKey: KEY,
      fetch: api.fetch,
      retry: { maxDelay: 5 },
    }),
  };
};

const writes = <R extends { readonly method: string }>(seen: readonly R[]) =>
  seen.filter((request) => request.method !== "GET");

describe("job sync on /v2/jobs (SDK-150)", () => {
  test("SDK-150: syncJobs creates each job at the handler URL with ?strait_job=<slug> and the JSON Schema of its input and output", async () => {
    const strait = fakeStrait();
    const synced = await syncJobs(strait.client, {
      url: HANDLER,
      jobs: [sendEmail, chargeOrder],
      signingSecret: "whsec_endpoint_secret_of_the_handler",
    });
    expect(synced.map((job) => [job.slug, job.status])).toEqual([
      ["send-email", "created"],
      ["charge-order", "created"],
    ]);
    const created = strait.seen.filter((request) => request.method === "POST");
    expect(created[0]?.json).toMatchObject({
      slug: "send-email",
      name: "send-email",
      description: "Sends one email",
      endpoint_url: `${HANDLER}?strait_job=send-email`,
      endpoint_signing_secret: "whsec_endpoint_secret_of_the_handler",
      payload_schema: {
        type: "object",
        properties: { to: { type: "string" } },
        required: ["to"],
      },
    });
    // The result is the JSON the job answers with: the encoded side of the Effect Schema, a Date as a string.
    expect(created[1]?.json).toMatchObject({
      endpoint_url: `${HANDLER}?strait_job=charge-order`,
      result_schema: { properties: { chargedAt: { type: "string" } } },
    });
  });

  test("SDK-150: the sync is authenticated with the API key and idempotent: the same code a second time writes nothing", async () => {
    const strait = fakeStrait();
    await syncJobs(strait.client, {
      url: HANDLER,
      jobs: [sendEmail, chargeOrder],
    });
    const before = strait.seen.length;
    const again = await syncJobs(strait.client, {
      url: HANDLER,
      jobs: [chargeOrder, sendEmail],
    });
    expect(again.map((job) => job.status)).toEqual(["unchanged", "unchanged"]);
    const second = strait.seen.slice(before);
    expect(writes(second)).toEqual([]);
    for (const request of strait.seen) {
      expect(request.headers.get("authorization")).toBe(`Bearer ${KEY}`);
    }
  });

  test("SDK-150: a job whose code changed is updated with only the fields that changed", async () => {
    const strait = fakeStrait();
    await syncJobs(strait.client, { url: HANDLER, jobs: [sendEmail] });
    const moved = await syncJobs(strait.client, {
      url: "https://shop.example.com/api/v2/strait",
      jobs: [{ ...sendEmail, description: "Sends one email" }],
    });
    expect(moved[0]?.status).toBe("updated");
    const patch = strait.seen.at(-1);
    expect(patch?.method).toBe("PATCH");
    expect(patch?.path).toBe(`/v2/jobs/${moved[0]?.id}`);
    expect(patch?.json).toEqual({
      endpoint_url:
        "https://shop.example.com/api/v2/strait?strait_job=send-email",
    });
  });

  test("SDK-150: two jobs with one slug or a handler URL that is not http(s) are refused before any request", async () => {
    const strait = fakeStrait();
    const twice = await rejection(
      syncJobs(strait.client, { url: HANDLER, jobs: [sendEmail, sendEmail] })
    );
    expect(twice.code).toBe("strait.invalid_config");
    expect(twice.field).toBe("jobs");
    const ftp = await rejection(
      syncJobs(strait.client, {
        url: "ftp://shop.example.com",
        jobs: [sendEmail],
      })
    );
    expect(ftp.code).toBe("strait.invalid_config");
    expect(ftp.message).toContain("https");
    expect(strait.seen).toEqual([]);
  });

  test("SDK-150: jobEndpointUrl keeps the query of the handler URL and adds strait_job", () => {
    expect(jobEndpointUrl(`${HANDLER}?region=eu`, "send-email")).toBe(
      `${HANDLER}?region=eu&strait_job=send-email`
    );
  });
});

describe("workflows and the code version (SDK-150)", () => {
  test("SDK-150: registerWorkflows sends protocol 1.0, the code version, the handler URL, the SDK and each workflow", async () => {
    const strait = fakeStrait();
    const answer = await registerWorkflows(strait.client, {
      url: HANDLER,
      codeVersion: "sha256:aa11",
      workflows: [checkout],
    });
    expect(answer.workflows?.[0]).toMatchObject({
      slug: "checkout",
      status: "created",
    });
    const sent = strait.seen.at(-1);
    expect(sent?.path).toBe("/v2/workflows/register");
    expect(sent?.json).toMatchObject({
      protocol: "1.0",
      code_version: "sha256:aa11",
      url: HANDLER,
      sdk: { name: "@strait/ts" },
      workflows: [
        {
          slug: "checkout",
          version_gone_policy: "hold",
          retry: { max_attempts: 3, backoff: "exponential" },
          input_schema: {
            type: "object",
            properties: { cartId: { type: "string" } },
          },
        },
      ],
    });
  });

  test("SDK-150: registerWorkflows takes a workflow of defineWorkflow as serve() reads it: its name is the slug, its input schema gives input_schema", async () => {
    const strait = fakeStrait();
    const charge = defineWorkflow(
      {
        slug: "charge",
        input: Schema.Struct({ orderId: Schema.String }),
        output: Schema.Struct({ charged: Schema.Boolean }),
      },
      async () => ({ charged: true })
    );
    await registerWorkflows(strait.client, {
      url: HANDLER,
      codeVersion: "sha256:cc33",
      workflows: [charge, { slug: "refund" }],
    });
    const sent = strait.seen.at(-1)?.json as {
      readonly workflows: readonly Record<string, unknown>[];
    };
    expect(sent.workflows).toEqual([
      {
        slug: "charge",
        input_schema: expect.objectContaining({
          type: "object",
          properties: { orderId: { type: "string" } },
        }),
      },
      { slug: "refund" },
    ]);
    // Registration has no field for the output: it goes in the describe answer and the hash only.
    expect(sent.workflows[0]).not.toHaveProperty("result_schema");
  });

  test("SDK-150: the same code version with the same workflows answers unchanged; with other workflows code_version_conflict", async () => {
    const strait = fakeStrait();
    const options = {
      url: HANDLER,
      codeVersion: "sha256:bb22",
      workflows: [checkout],
    };
    await registerWorkflows(strait.client, options);
    const again = await registerWorkflows(strait.client, options);
    expect(again.workflows?.[0]?.status).toBe("unchanged");
    const conflict = await rejection(
      registerWorkflows(strait.client, {
        ...options,
        workflows: [{ slug: "refund" }],
      })
    );
    expect(conflict.code).toBe("code_version_conflict");
    expect(conflict.message).toContain("Build a new code version");
  });

  test("SDK-150: a code version or a workflow slug the protocol refuses is refused before any request", async () => {
    const strait = fakeStrait();
    const space = await rejection(
      registerWorkflows(strait.client, {
        url: HANDLER,
        codeVersion: "v 1",
        workflows: [checkout],
      })
    );
    expect(space.code).toBe("strait.invalid_config");
    expect(space.field).toBe("codeVersion");
    const slug = await rejection(
      registerWorkflows(strait.client, {
        url: HANDLER,
        codeVersion: "v1",
        workflows: [{ slug: "-bad" }],
      })
    );
    expect(slug.field).toBe("workflows");
    const given = await rejection(
      register(strait.client, {
        url: HANDLER,
        codeVersion: "v 1",
        workflows: [checkout],
      })
    );
    expect(given.field).toBe("codeVersion");
    expect(strait.seen).toEqual([]);
  });
});

describe("handler registration with an API key (DISP-153)", () => {
  test("DISP-153: a valid key registers the jobs, the workflows and the code version of a handler", async () => {
    const strait = fakeStrait();
    const result = await register(strait.client, {
      url: HANDLER,
      codeVersion: "sha256:cc33",
      jobs: [sendEmail],
      workflows: [checkout],
    });
    expect(result.jobs).toEqual([
      { slug: "send-email", id: expect.any(String), status: "created" },
    ]);
    expect(result.workflows?.workflows?.[0]?.slug).toBe("checkout");
    expect(
      strait.seen.map((request) => `${request.method} ${request.path}`)
    ).toEqual(["GET /v2/jobs", "POST /v2/jobs", "POST /v2/workflows/register"]);
  });

  test("DISP-153: an invalid key is refused with authentication_required, registers nothing and never prints the key", async () => {
    const strait = fakeStrait();
    const wrong = createClient({
      apiUrl: BASE_URL,
      apiKey: "strait_wrong_key",
      fetch: strait.fetch,
    });
    const error = await rejection(
      register(wrong, {
        url: HANDLER,
        codeVersion: "sha256:dd44",
        jobs: [sendEmail],
        workflows: [checkout],
      })
    );
    expect(error.code).toBe("authentication_required");
    expect(error.status).toBe(401);
    expect(everythingSaid(error)).not.toContain("strait_wrong_key");
    expect(writes(strait.seen)).toEqual([]);
    expect(strait.jobs.size).toBe(0);
  });

  test("DISP-153: the Effect entry registers the same way over the Effect client", async () => {
    const strait = fakeStrait();
    const program = Effect.gen(function* () {
      const effectClient = yield* makeClient({
        apiUrl: BASE_URL,
        apiKey: KEY,
      });
      return yield* registerEffect(effectClient, {
        url: HANDLER,
        codeVersion: "sha256:ee55",
        jobs: [sendEmail],
        workflows: [checkout],
      });
    });
    const result = await Effect.runPromise(
      program.pipe(
        Effect.provide([FetchHttpClient.layer, SecureRandom.layerWebCrypto]),
        Effect.provideService(
          FetchHttpClient.Fetch,
          strait.fetch as typeof globalThis.fetch
        )
      )
    );
    expect(result.jobs[0]?.status).toBe("created");
    expect(result.workflows?.workflows?.[0]?.status).toBe("created");
    expect(strait.seen.at(-1)?.path).toBe("/v2/workflows/register");
  });

  test("DISP-153: registerFromEnv reads STRAIT_API_URL, STRAIT_API_KEY and STRAIT_SIGNING_SECRET, and a reload registers nothing new", async () => {
    const strait = fakeStrait();
    const env = {
      STRAIT_API_URL: BASE_URL,
      STRAIT_API_KEY: KEY,
      STRAIT_SIGNING_SECRET: "whsec_dev_secret_of_the_handler_0123456789",
      STRAIT_WORKER_ADDR: "localhost:50051",
    };
    const options = {
      url: "http://localhost:3000/api/strait",
      jobs: [sendEmail],
      workflows: [checkout],
      env,
      fetch: strait.fetch,
    };
    const first = await registerFromEnv(options);
    expect(first.jobs[0]?.status).toBe("created");
    const registered = strait.seen.at(-1)?.json as Record<string, unknown>;
    expect(registered.code_version).toBe(
      await resolveCodeVersion({
        jobs: options.jobs,
        workflows: options.workflows,
        env,
      })
    );
    expect(registered.signing_secret).toBe(env.STRAIT_SIGNING_SECRET);
    const before = strait.seen.length;
    const reload = await registerFromEnv(options);
    expect(reload.jobs[0]?.status).toBe("unchanged");
    expect(reload.workflows?.workflows?.[0]?.status).toBe("unchanged");
    expect(
      writes(strait.seen.slice(before)).map((request) => request.path)
    ).toEqual(["/v2/workflows/register"]);
    expect(readStraitEnv(env)).toMatchObject({
      apiUrl: BASE_URL,
      apiKey: KEY,
      workerAddress: "localhost:50051",
      signingSecret: env.STRAIT_SIGNING_SECRET,
    });
  });
});

/** A signed workflow call for `codeVersion`. */
const workflowCallFor = (codeVersion: string) =>
  signedRequest({
    contentType: "application/vnd.strait.workflow-call+json",
    body: JSON.stringify({
      protocol: "1.0",
      workflow: "checkout",
      code_version: codeVersion,
    }),
  });

const SHA256_VERSION = /^sha256:[0-9a-f]{64}$/u;

const tempDirs: string[] = [];
afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
  );
});
const tempDir = async () => {
  const dir = await mkdtemp(join(tmpdir(), "strait-bundle-"));
  tempDirs.push(dir);
  return dir;
};

/** The variables the code version and the per-build URL are read from: none of them set unless a test sets it. */
const VERSION_VARIABLES = [
  "STRAIT_CODE_VERSION",
  ...HOST_COMMIT_VARIABLES,
  ...HOST_URL_VARIABLES,
];

/** Runs `run` with only `variables` of the code version set in the process, as on a host that sets them. */
const withVersionEnv = async <A>(
  variables: Readonly<Record<string, string>>,
  run: () => Promise<A>
): Promise<A> => {
  const saved = new Map(
    VERSION_VARIABLES.map((name) => [name, process.env[name]] as const)
  );
  for (const name of VERSION_VARIABLES) {
    delete process.env[name];
  }
  Object.assign(process.env, variables);
  try {
    return await run();
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
  }
};

/** The registration a worker sends when it connects. */
const workerRegistration = async (options: WorkerOptions) => {
  const gateway = makeFakeGateway();
  const worker = createWorker({
    apiKey: "sk_test_worker",
    transport: gateway.transport,
    workerId: "worker-1",
    apiUrl: "http://127.0.0.1:1",
    ...options,
  });
  try {
    const starting = worker.start();
    const stream = await gateway.nextStream();
    const registration = await stream.next("registration");
    stream.connect();
    await starting;
    return registration;
  } finally {
    await worker.stop();
  }
};

describe("the bundle file (SDK-149)", () => {
  test("SDK-149: writeBundle writes the v2 bundle document with the url and workflows, and gives the code version serve() reports", async () => {
    const cwd = await tempDir();
    const definitions = {
      jobs: [sendEmail, chargeOrder],
      workflows: [checkout],
    };
    const written = await withVersionEnv({}, () =>
      writeBundle({ cwd, url: HANDLER, ...definitions })
    );
    expect(written.path).toBe(join(cwd, ".strait/bundle.json"));
    const bytes = await readFile(written.path);
    // The version is the one of the definitions, not a hash of the file.
    expect(written.codeVersion).toBe(
      await resolveCodeVersion({ ...definitions, env: {} })
    );
    expect(written.codeVersion).not.toBe(
      `sha256:${createHash("sha256").update(bytes).digest("hex")}`
    );
    const document = JSON.parse(bytes.toString("utf8"));
    expect(Object.keys(document)).toEqual([
      "version",
      "resources",
      "url",
      "workflows",
    ]);
    expect(document.version).toBe("2");
    expect(document.url).toBe(HANDLER);
    expect(
      document.resources.jobs.map((job: { slug: string }) => job.slug)
    ).toEqual(["charge-order", "send-email"]);
    expect(document.resources.jobs[1]).toMatchObject({
      slug: "send-email",
      name: "send-email",
      endpoint_url: `${HANDLER}?strait_job=send-email`,
    });
    // The CLI fills these on import.
    for (const field of ["exported_at", "source_project_id"]) {
      expect(field in document).toBe(false);
    }
    for (const field of ["max_attempts", "timeout_secs"]) {
      expect(field in document.resources.jobs[1]).toBe(false);
    }
    expect(document.workflows).toEqual([
      expect.objectContaining({
        slug: "checkout",
        version_gone_policy: "hold",
      }),
    ]);
  });

  test("SDK-149: the same code writes the same file in any order", async () => {
    const a = await writeBundle({
      cwd: await tempDir(),
      url: HANDLER,
      jobs: [sendEmail, chargeOrder],
    });
    const b = await writeBundle({
      cwd: await tempDir(),
      url: HANDLER,
      jobs: [chargeOrder, sendEmail],
    });
    expect(await readFile(b.path, "utf8")).toBe(await readFile(a.path, "utf8"));
    expect(b.codeVersion).toBe(a.codeVersion);
  });
});

describe("the code version of the running code (SDK-152)", () => {
  test("SDK-152: with nothing set, the code version is sha256 of the canonical JSON of the definitions", async () => {
    const version = await resolveCodeVersion({
      jobs: [{ slug: "send-email" }],
      workflows: [{ slug: "checkout" }],
      env: {},
    });
    const canonical =
      '{"jobs":[{"input_schema":null,"result_schema":null,"slug":"send-email"}],"workflows":[{"slug":"checkout"}]}';
    expect(version).toBe(
      `sha256:${createHash("sha256").update(canonical).digest("hex")}`
    );
  });

  test("SDK-152: the hash is the same in any order and changes with a definition", async () => {
    const a = await resolveCodeVersion({
      jobs: [sendEmail, chargeOrder],
      workflows: [checkout],
      env: {},
    });
    const b = await resolveCodeVersion({
      jobs: [chargeOrder, sendEmail],
      workflows: [checkout],
      env: {},
    });
    expect(b).toBe(a);
    const changed = await resolveCodeVersion({
      jobs: [sendEmail, chargeOrder],
      workflows: [{ ...checkout, versionGonePolicy: "move_on" }],
      env: {},
    });
    expect(changed).not.toBe(a);
    expect(a).toMatch(SHA256_VERSION);
  });

  test("SDK-152: the option, then STRAIT_CODE_VERSION, then the host's git commit in order, then the hash", async () => {
    const jobs = [sendEmail];
    const hosts = Object.fromEntries(
      HOST_COMMIT_VARIABLES.map((name, index) => [name, `commit${index}`])
    );
    // Each host variable comes before the ones after it.
    const firsts = await Promise.all(
      HOST_COMMIT_VARIABLES.map((_, index) =>
        resolveCodeVersion({
          jobs,
          env: Object.fromEntries(
            HOST_COMMIT_VARIABLES.slice(index).map((later) => [
              later,
              hosts[later],
            ])
          ),
        })
      )
    );
    expect(firsts).toEqual(
      HOST_COMMIT_VARIABLES.map((_, index) => `commit${index}`)
    );
    expect(HOST_COMMIT_VARIABLES).toEqual([
      "VERCEL_GIT_COMMIT_SHA",
      "CF_PAGES_COMMIT_SHA",
      "RENDER_GIT_COMMIT",
      "RAILWAY_GIT_COMMIT_SHA",
      "COMMIT_REF",
      "GITHUB_SHA",
    ]);
    const env = { ...hosts, STRAIT_CODE_VERSION: "2026-12-21.1" };
    expect(await resolveCodeVersion({ jobs, env })).toBe("2026-12-21.1");
    expect(
      await resolveCodeVersion({ jobs, env, codeVersion: "2026-12-21.2" })
    ).toBe("2026-12-21.2");
    // A blank variable is one that is not set.
    expect(
      await resolveCodeVersion({
        jobs,
        env: { STRAIT_CODE_VERSION: " ", VERCEL_GIT_COMMIT_SHA: "" },
      })
    ).toBe(await resolveCodeVersion({ jobs, env: {} }));
    // The process environment, when no env is given.
    await withVersionEnv({ GITHUB_SHA: "0a1b2c3" }, async () => {
      expect(await resolveCodeVersion({ jobs })).toBe("0a1b2c3");
    });
  });

  test("SDK-152: a code version the protocol refuses is refused with strait.invalid_config", async () => {
    const error = await rejection(
      resolveCodeVersion({ env: { GITHUB_SHA: "not a version" } })
    );
    expect(error.code).toBe("strait.invalid_config");
    expect(error.message).toContain("not valid");
  });

  test("SDK-152: the Effect entry gives the same version", async () => {
    const definitions = { jobs: [sendEmail], workflows: [checkout] };
    expect(
      await Effect.runPromise(
        resolveCodeVersionEffect({ ...definitions, env: {} })
      )
    ).toBe(await resolveCodeVersion({ ...definitions, env: {} }));
  });

  test("SDK-152: the worker registers the same version: STRAIT_CODE_VERSION, the host's commit, else the hash of its jobs", async () => {
    const jobs = [{ slug: "send-email", run: async () => ({ sent: true }) }];
    const hashed = await withVersionEnv({}, () => workerRegistration({ jobs }));
    expect(hashed.codeVersion).toBe(
      await resolveCodeVersion({ jobs: [{ slug: "send-email" }], env: {} })
    );
    expect(hashed.jobSlugs).toEqual(["send-email"]);
    expect(hashed.protocolVersion).toBe("1.0");
    const host = await withVersionEnv(
      { RENDER_GIT_COMMIT: "9f8e7d6", GITHUB_SHA: "0a1b2c3" },
      () => workerRegistration({ jobs })
    );
    expect(host.codeVersion).toBe("9f8e7d6");
    const set = await withVersionEnv(
      { STRAIT_CODE_VERSION: "2026-12-21.1", GITHUB_SHA: "0a1b2c3" },
      () => workerRegistration({ jobs })
    );
    expect(set.codeVersion).toBe("2026-12-21.1");
    const given = await withVersionEnv(
      { STRAIT_CODE_VERSION: "2026-12-21.1" },
      () => workerRegistration({ jobs, codeVersion: "2026-12-21.2" })
    );
    expect(given.codeVersion).toBe("2026-12-21.2");
  });

  test("SDK-152: a worker with a code version the protocol refuses does not start", async () => {
    const error = await withVersionEnv({ GITHUB_SHA: "not a version" }, () =>
      createWorker({
        apiKey: "sk_test_worker",
        transport: makeFakeGateway().transport,
        workerId: "worker-1",
      })
        .start()
        .then(
          () => undefined,
          (cause: unknown) => cause
        )
    );
    expect(String(error)).toContain("not one Strait takes");
  });

  test("SDK-152: serve() reports the same version as the worker and resolveCodeVersion for the same definitions", async () => {
    const definitions = { jobs: [sendEmail], workflows: [checkout] };
    const expected = await resolveCodeVersion({ ...definitions, env: {} });
    const handler = serve({ ...definitions, signingSecret: SECRET, env: {} });
    const gone = await handler(await workflowCallFor("sha256:0011"));
    expect(gone.status).toBe(410);
    expect((await gone.json()).code_version).toBe(expected);
    const hosted = serve({
      ...definitions,
      signingSecret: SECRET,
      env: { CF_PAGES_COMMIT_SHA: "5e6f7a8" },
    });
    const refused = await hosted(await workflowCallFor("sha256:0011"));
    expect((await refused.json()).code_version).toBe("5e6f7a8");
  });

  test("SDK-152: register sends the version serve() reports when no codeVersion is given", async () => {
    const strait = fakeStrait();
    const api = createClient({
      apiUrl: BASE_URL,
      apiKey: KEY,
      fetch: strait.fetch,
    });
    const definitions = { jobs: [sendEmail], workflows: [checkout] };
    await withVersionEnv({}, () =>
      register(api, { url: HANDLER, ...definitions })
    );
    const registered = strait.seen.at(-1)?.json as Record<string, unknown>;
    expect(registered.code_version).toBe(
      await resolveCodeVersion({ ...definitions, env: {} })
    );
  });
});

describe("the code version of workflows with schemas (SDK-152)", () => {
  const order = Schema.Struct({ orderId: Schema.String });
  const chargeWith = (output: Schema.Codec<unknown, unknown>) =>
    defineWorkflow({ slug: "charge", input: order, output }, async () => ({
      charged: true,
    }));

  test("SDK-152: the hash changes with the input or the output schema of a workflow of defineWorkflow", async () => {
    const plain = await resolveCodeVersion({
      workflows: [defineWorkflow({ slug: "charge" }, async () => 1)],
      env: {},
    });
    const withInput = await resolveCodeVersion({
      workflows: [
        defineWorkflow({ slug: "charge", input: order }, async () => 1),
      ],
      env: {},
    });
    const withOutput = await resolveCodeVersion({
      workflows: [chargeWith(Schema.Struct({ charged: Schema.Boolean }))],
      env: {},
    });
    const otherOutput = await resolveCodeVersion({
      workflows: [chargeWith(Schema.Struct({ charged: Schema.String }))],
      env: {},
    });
    expect(new Set([plain, withInput, withOutput, otherOutput]).size).toBe(4);
    // A registration with the same slug and input is the workflow without its output.
    expect(
      await resolveCodeVersion({
        workflows: [{ slug: "charge", input: order }],
        env: {},
      })
    ).toBe(withInput);
  });

  test("SDK-152: register sends the version serve() reports for a workflow of defineWorkflow with schemas", async () => {
    const charge = chargeWith(Schema.Struct({ charged: Schema.Boolean }));
    const definitions = { jobs: [sendEmail], workflows: [charge] };
    const handler = serve({ ...definitions, signingSecret: SECRET, env: {} });
    const described = await handler(
      await signedRequest({
        runId: "dsc_01JF8Z3V6Q7RX2K9M4N5P6Q7R8",
        body: '{"type":"describe"}',
        idempotencyKey: undefined,
        runToken: undefined,
        headers: { "x-strait-call": "describe" },
      })
    );
    const reported = (await described.json()).code_version;
    expect(reported).toMatch(SHA256_VERSION);
    expect(reported).toBe(
      await resolveCodeVersion({ ...definitions, env: {} })
    );
    const strait = fakeStrait();
    const api = createClient({
      apiUrl: BASE_URL,
      apiKey: KEY,
      fetch: strait.fetch,
    });
    await withVersionEnv({}, () =>
      register(api, { url: HANDLER, ...definitions })
    );
    const registered = strait.seen.at(-1)?.json as Record<string, unknown>;
    expect(registered.code_version).toBe(reported);
  });
});

describe("a code version that is gone (SDK-152)", () => {
  test("SDK-152: a worker answers a call for another code version with the outcome version_gone and the version it runs", async () => {
    const gateway = makeFakeGateway();
    const worker = createWorker({
      apiKey: "sk_test_worker",
      transport: gateway.transport,
      workerId: "worker-1",
      apiUrl: "http://127.0.0.1:1",
      codeVersion: "2026-12-15.1",
    });
    try {
      const starting = worker.start();
      const stream = await gateway.nextStream();
      await stream.next("registration");
      stream.connect();
      await starting;
      // The golden call asks for code version 2026-12-14.1.
      stream.send(goldenServer("task_assignment_workflow_call"));
      const result = await stream.next("taskResult");
      expect(result.status).toBe("success");
      expect(result.workflowOutcome?.outcome).toBe("version_gone");
      expect(result.workflowOutcome?.codeVersion).toBe("2026-12-15.1");
    } finally {
      await worker.stop();
    }
  });

  test("SDK-152: a call for the code version the worker runs is not version_gone", async () => {
    const gateway = makeFakeGateway();
    const worker = createWorker({
      apiKey: "sk_test_worker",
      transport: gateway.transport,
      workerId: "worker-1",
      apiUrl: "http://127.0.0.1:1",
      codeVersion: "2026-12-14.1",
    });
    try {
      const starting = worker.start();
      const stream = await gateway.nextStream();
      await stream.next("registration");
      stream.connect();
      await starting;
      stream.send(goldenServer("task_assignment_workflow_call"));
      const result = await stream.next("taskResult");
      expect(result.workflowOutcome?.outcome).toBe("failed");
    } finally {
      await worker.stop();
    }
  });

  const workflowCall = workflowCallFor;

  test("SDK-152: serve() refuses a call for another code version as version_gone (410) with the version it runs", async () => {
    const handler = serve({
      jobs: [],
      signingSecret: SECRET,
      codeVersion: "sha256:ff66",
    });
    const response = await handler(await workflowCall("sha256:0011"));
    expect(response.status).toBe(410);
    expect(response.headers.get("strait-refusal")).toBe("version_gone");
    const body = await response.json();
    expect(body).toMatchObject({
      protocol: "1.0",
      refusal: "version_gone",
      code_version: "sha256:ff66",
    });
    const vectors = JSON.parse(
      await readFile(
        join(
          import.meta.dir,
          "../contracts/protocol/workflow/v1/testdata/vectors/messages.json"
        ),
        "utf8"
      )
    ) as {
      valid: { schema: string; name: string; body: Record<string, unknown> }[];
    };
    const golden = vectors.valid.find(
      (vector) => vector.name === "version gone"
    );
    expect(Object.keys(golden?.body ?? {}).every((key) => key in body)).toBe(
      true
    );
  });

  test("SDK-152: serve() reads STRAIT_CODE_VERSION; a call for its own version is unknown_workflow, not version_gone", async () => {
    process.env.STRAIT_CODE_VERSION = "sha256:ff66";
    try {
      const handler = serve({ jobs: [], signingSecret: SECRET });
      const gone = await handler(await workflowCall("sha256:0011"));
      expect(gone.headers.get("strait-refusal")).toBe("version_gone");
      const same = await handler(await workflowCall("sha256:ff66"));
      expect(same.status).toBe(404);
      expect(same.headers.get("strait-refusal")).toBe("unknown_workflow");
    } finally {
      delete process.env.STRAIT_CODE_VERSION;
    }
  });

  test("SDK-152: serve() with a code version the protocol refuses does not start", () => {
    expect(() =>
      serve({ jobs: [], signingSecret: SECRET, codeVersion: "v 1" })
    ).toThrow("not valid");
  });
});

describe("the compatibility table (SDK-155)", () => {
  const root = join(import.meta.dir, "..");
  const check = (at: string) =>
    Effect.runPromise(
      checkCompatibility(at).pipe(Effect.provide(BunServices.layer))
    );

  test("SDK-155: compatibility.json matches the protocol versions of the code, the contracts pin and the docs", async () => {
    expect(await check(root)).toEqual([]);
    const table = JSON.parse(
      await readFile(join(root, "compatibility.json"), "utf8")
    );
    const newest = table.releases.at(-1);
    expect(newest.worker_protocol).toBe(PROTOCOL_VERSION);
    expect(newest.workflow_protocol).toBe(WORKFLOW_PROTOCOL);
  });

  test("SDK-155: the check fails for a row that is not tested: another protocol, another pin, a missing test", async () => {
    const at = await tempDir();
    await mkdir(join(at, "docs"), { recursive: true });
    await mkdir(join(at, "contracts"), { recursive: true });
    await Promise.all(
      ["package.json", "contracts/pin.json", "docs/compatibility.md"].map(
        async (file) =>
          writeFile(join(at, file), await readFile(join(root, file)))
      )
    );
    const table = JSON.parse(
      await readFile(join(root, "compatibility.json"), "utf8")
    );
    table.releases.push({
      sdk_version: "9.0.0",
      worker_protocol: "2.0",
      workflow_protocol: "1.0",
      contracts_commit: "0000000000000000000000000000000000000000",
      tests: ["test/nowhere.test.ts"],
    });
    await writeFile(join(at, "compatibility.json"), JSON.stringify(table));
    const problems = (await check(at)).join("\n");
    expect(problems).toContain("worker protocol 2.0");
    expect(problems).toContain("contracts/pin.json pins");
    expect(problems).toContain("test/nowhere.test.ts does not exist");
    expect(problems).toContain("docs/compatibility.md does not hold the table");
  });
});
