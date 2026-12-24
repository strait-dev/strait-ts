/**
 * `register` against a real Strait server: each setting is read back from it, a second `register` writes nothing (the
 * requests are counted), what a person sets in the dashboard stays, a schedule that left the code goes while one made by
 * hand stays, a dry run changes nothing, and runs go through `serve()` and a worker with those settings. Opt-in, against
 * an empty v2 server with ALLOW_PRIVATE_ENDPOINTS=true; `test/integration/gateway.sh` starts one and runs this file.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { serve as listen, sleep } from "bun";
import { Effect, Layer, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { FetchHttpClient } from "effect/http";
import { makeClient } from "../../src/client/client";
import type { AnyApp, RegisterOptions, RegisterResult } from "../../src/index";
import {
  createClient,
  defineApp,
  defineJob,
  defineWorkflow,
  RunId,
  register,
} from "../../src/index";
import { register as registerEffect } from "../../src/register/effect";
import { serve } from "../../src/serve/index";
import { createWorker } from "../../src/worker";

const API_KEY = process.env.STRAIT_API_KEY ?? "";
const API_URL = process.env.STRAIT_API_URL ?? "http://localhost:8080";
const ADDRESS = process.env.STRAIT_WORKER_ADDR ?? "http://localhost:50051";
const live = process.env.STRAIT_TEST_INTEGRATION === "1" && API_KEY !== "";
const SECRET = "whsec_the_secret_of_the_live_register_test";
/** What a key needs for `register`. */
const SCOPES = [
  "jobs:read",
  "jobs:write",
  "workflows:read",
  "workflows:write",
  "schedules:read",
  "schedules:write",
  "jobs:trigger",
  "workflows:trigger",
];

/** What `register` sent that is not a read, as `POST /v2/jobs`. */
const writes: string[] = [];
const registering = createClient({
  apiUrl: API_URL,
  apiKey: API_KEY || "unset",
  fetch: (input, init) => {
    const request = new Request(input, init);
    if (request.method !== "GET") {
      writes.push(`${request.method} ${new URL(request.url).pathname}`);
    }
    return fetch(request);
  },
});
/** The client of the person at the dashboard, which is not counted. */
const client = createClient({ apiUrl: API_URL, apiKey: API_KEY || "unset" });

const Order = Schema.Struct({ orderId: Schema.String });

const everything = {
  slug: "live-everything",
  name: "Everything",
  description: "Has every setting",
  input: Order,
  retry: {
    maxAttempts: 5,
    backoff: "linear",
    initialDelay: "2s",
    maxDelay: "5m",
    giveUpAfter: "1h",
  },
  attemptTimeout: "10m",
  runTimeout: "2h",
  ttl: "1d",
  queue: "billing",
  concurrency: { total: 20, perKey: 1 },
  rateLimit: { limit: 100, per: "1m" },
} as const;

const nightly = {
  cron: "0 3 * * *",
  timezone: "Europe/Lisbon",
  overlapPolicy: "skip",
  input: { orderId: "all" },
} as const;
const hourly = { cron: "@hourly", input: { orderId: "hour" } } as const;

const full = defineJob(
  { ...everything, schedules: { nightly, hourly } },
  () => null
);
const plain = defineJob({ slug: "live-plain", input: Order }, () => null);
const debounced = defineJob(
  { slug: "live-debounced", input: Order, debounce: "30s" },
  () => null
);
const batched = defineJob(
  {
    slug: "live-batched",
    input: Order,
    batch: { window: "2s", maxSize: 2 },
  },
  (inputs) => ({ orders: inputs.map((input) => input.orderId) })
);

const workflowSettings = {
  slug: "live-checkout",
  description: "Takes an order",
  input: Order,
  retry: { maxAttempts: 4, initialDelay: "1s" },
  budget: "20s",
  callTimeout: "1m",
  runTimeout: "7d",
  versionGonePolicy: "hold",
  schedules: { sweep: { cron: "@daily", input: { orderId: "all" } } },
} as const;
const checkout = defineWorkflow(workflowSettings, (input, step) =>
  step.run("take", () => ({ took: input.orderId }))
);

const app = defineApp({
  jobs: [full, plain, debounced, batched],
  workflows: [checkout],
});

const statuses = ({ jobs, schedules, workflows }: RegisterResult) => [
  ...new Set([...jobs, ...workflows, ...schedules].map(({ status }) => status)),
];

const jobOf = async (slug: string) => {
  const { data } = await client.jobs.list({ query: { slug } });
  const [job] = data ?? [];
  if (job === undefined) {
    throw new Error(`the server has no job ${slug}`);
  }
  return job;
};

const workflowOf = async (slug: string) => {
  const { data } = await client.workflows.list();
  const workflow = data?.find((one) => one.slug === slug);
  if (workflow === undefined) {
    throw new Error(`the server has no workflow ${slug}`);
  }
  return workflow;
};

const schedulesOf = async (id: string) => {
  const { data } = await client.schedules.list({ query: { limit: "100" } });
  return (data ?? [])
    .filter(({ target }) => target.id === id)
    .sort((a, b) => (a.name ?? "").localeCompare(b.name ?? ""));
};

/** All that `register` can write, as the server has it. */
const snapshot = async () => ({
  jobs: (await client.jobs.list({ query: { limit: "100" } })).data,
  workflows: (await client.workflows.list()).data,
  schedules: (await client.schedules.list({ query: { limit: "100" } })).data,
});

/** Runs it and gives its result with what it wrote. */
const counted = async (
  given: AnyApp,
  options: RegisterOptions
): Promise<{ result: RegisterResult; wrote: readonly string[] }> => {
  writes.length = 0;
  const result = await register(registering, given, options);
  return { result, wrote: [...writes] };
};

const ENDED = new Set(["completed", "failed", "canceled", "dead_letter"]);

describe.skipIf(!live)("register against a real server", () => {
  let server: ReturnType<typeof listen>;
  let options: { url: string; signingSecret: string; codeVersion: string };

  beforeAll(() => {
    server = listen({
      port: 0,
      hostname: "127.0.0.1",
      fetch: serve({
        ...app,
        signingSecret: SECRET,
        codeVersion: "live-1",
        apiUrl: API_URL,
      }),
    });
    options = {
      url: `http://127.0.0.1:${server.port}/api/strait`,
      signingSecret: SECRET,
      codeVersion: "live-1",
    };
  });
  afterAll(() => server?.stop(true));

  test("a dry run on an empty project sends no write and changes nothing", async () => {
    const before = await snapshot();
    const { result, wrote } = await counted(app, { ...options, dryRun: true });
    expect(wrote).toEqual([]);
    expect(statuses(result)).toEqual(["created"]);
    expect(await snapshot()).toEqual(before);
  });

  test("every setting of a job is read back from the server", async () => {
    const { result } = await counted(app, options);
    expect(statuses(result)).toEqual(["created"]);
    expect(await jobOf("live-everything")).toMatchObject({
      name: "Everything",
      description: "Has every setting",
      // Strait shows no path and no query of it.
      endpoint_url: new URL(options.url).origin,
      max_attempts: 5,
      retry_policy: {
        backoff: "linear",
        initial_delay_secs: 2,
        max_delay_secs: 300,
        give_up_after_secs: 3600,
      },
      timeout_secs: 600,
      run_timeout_secs: 7200,
      run_ttl_secs: 86_400,
      queue: "billing",
      max_concurrency: 20,
      max_concurrency_per_key: 1,
      rate_limit_max: 100,
      rate_limit_window_secs: 60,
    });
    expect(await jobOf("live-debounced")).toMatchObject({
      debounce_window_secs: 30,
    });
    expect(await jobOf("live-batched")).toMatchObject({
      batch_window_secs: 2,
      batch_max_size: 2,
    });
  });

  test("every setting of a workflow is read back from the server", async () => {
    const workflow = await workflowOf("live-checkout");
    expect(workflow.version_gone_policy).toBe("hold");
    const version = await client.workflows.getVersion({
      path: {
        workflow_id: workflow.id,
        workflow_version_id: workflow.current_version?.id ?? "none",
      },
    });
    expect(version).toMatchObject({
      code_version: "live-1",
      description: "Takes an order",
      max_attempts: 4,
      retry_policy: { initial_delay_secs: 1 },
      budget_secs: 20,
      timeout_secs: 60,
      run_timeout_secs: 604_800,
      url: options.url,
    });
  });

  test("every schedule is read back from the server", async () => {
    const job = await jobOf("live-everything");
    expect(await schedulesOf(job.id)).toMatchObject([
      { name: "code:hourly", cron: "@hourly", payload: { orderId: "hour" } },
      {
        name: "code:nightly",
        cron: "0 3 * * *",
        timezone: "Europe/Lisbon",
        overlap_policy: "skip",
        payload: { orderId: "all" },
      },
    ]);
    const workflow = await workflowOf("live-checkout");
    expect(await schedulesOf(workflow.id)).toMatchObject([
      { name: "code:sweep", cron: "@daily", payload: { orderId: "all" } },
    ]);
  });

  test("a second register sends no write, with both clients", async () => {
    const before = await snapshot();
    const { result, wrote } = await counted(app, options);
    expect(result.jobs.flatMap(({ changes }) => changes)).toEqual([]);
    expect(statuses(result)).toEqual(["unchanged"]);
    expect(wrote).toEqual([]);
    const again = await Effect.runPromise(
      makeClient({ apiUrl: API_URL, apiKey: API_KEY }).pipe(
        Effect.flatMap((effectClient) =>
          registerEffect(effectClient, app, options)
        ),
        Effect.provide(
          Layer.merge(FetchHttpClient.layer, SecureRandom.layerWebCrypto)
        )
      )
    );
    expect(statuses(again)).toEqual(["unchanged"]);
    expect(await snapshot()).toEqual(before);
  });

  test("what the dashboard set and the code does not stays, while a change of the code is sent alone", async () => {
    const job = await jobOf("live-plain");
    await client.jobs.update({
      path: { job_id: job.id },
      body: { timeout_secs: 900, max_concurrency: 7, queue_name: "slow" },
    });
    const same = await counted(app, options);
    expect(same.wrote).toEqual([]);

    const changed = defineJob(
      { slug: "live-plain", input: Order, concurrency: { total: 9 } },
      () => null
    );
    const next = defineApp({
      jobs: [full, changed, debounced, batched],
      workflows: [checkout],
    });
    const dry = await counted(next, { ...options, dryRun: true });
    expect(dry.wrote).toEqual([]);
    expect(await jobOf("live-plain")).toMatchObject({ max_concurrency: 7 });

    const { result, wrote } = await counted(next, options);
    expect(wrote).toEqual([`PATCH /v2/jobs/${job.id}`]);
    expect(result.jobs[1]?.changes).toEqual([
      { field: "concurrency.total", from: 7, to: 9 },
    ]);
    expect(await jobOf("live-plain")).toMatchObject({
      timeout_secs: 900,
      max_concurrency: 9,
      queue: "slow",
    });
  });

  test("a job goes from a debounce window to a batch and back", async () => {
    const other = defineApp({
      jobs: [
        defineJob(
          {
            slug: "live-debounced",
            input: Order,
            batch: { window: "10s", maxSize: 5 },
          },
          () => null
        ),
      ],
    });
    await counted(other, options);
    const batch = await jobOf("live-debounced");
    expect(batch).toMatchObject({ batch_window_secs: 10, batch_max_size: 5 });
    expect(batch.debounce_window_secs ?? 0).toBe(0);
    expect((await counted(other, options)).wrote).toEqual([]);
    const back = defineApp({ jobs: [debounced] });
    await counted(back, options);
    const debounce = await jobOf("live-debounced");
    expect(debounce.debounce_window_secs).toBe(30);
    expect(debounce.batch_window_secs ?? 0).toBe(0);
    expect((await counted(back, options)).wrote).toEqual([]);
  });

  test("a schedule that left the code is deleted, and one made by hand stays", async () => {
    const job = await jobOf("live-everything");
    const hand = await client.schedules.create({
      body: {
        target: { kind: "job", id: job.id },
        name: "by hand",
        cron: "0 5 * * *",
        payload: { orderId: "hand" },
      },
    });
    const one = defineApp({
      jobs: [
        defineJob(
          {
            ...everything,
            schedules: { nightly: { ...nightly, cron: "0 4 * * *" } },
          },
          () => null
        ),
      ],
    });
    const { result } = await counted(one, options);
    expect(
      result.schedules.map(({ name, status }) => `${name} ${status}`)
    ).toEqual(["nightly updated", "hourly deleted"]);
    expect(await schedulesOf(job.id)).toMatchObject([
      { id: hand.id, name: "by hand", cron: "0 5 * * *" },
      { name: "code:nightly", cron: "0 4 * * *", timezone: "Europe/Lisbon" },
    ]);
    expect((await counted(one, options)).wrote).toEqual([]);
  });

  test("an older code version stays old, until activate makes it current", async () => {
    const newer = defineApp({
      workflows: [
        defineWorkflow({ ...workflowSettings, budget: "25s" }, () => null),
      ],
    });
    const older = defineApp({ workflows: [checkout] });
    const second = await counted(newer, { ...options, codeVersion: "live-2" });
    expect(second.result.workflows[0]).toMatchObject({
      status: "updated",
      current: true,
      changes: expect.arrayContaining([
        { field: "budget", from: "20s", to: "25s" },
      ]),
    });
    const stale = await counted(older, options);
    expect(stale.result.workflows[0]?.current).toBe(false);
    const rollback = await counted(older, { ...options, activate: true });
    expect(rollback.result.workflows[0]?.current).toBe(true);
    const workflow = await workflowOf("live-checkout");
    expect(workflow.current_version?.code_version).toBe("live-1");
    expect((await counted(older, options)).wrote).toEqual([]);
  });

  test("activate sends the URL of a job, of which the server shows only the host", async () => {
    const job = await jobOf("live-plain");
    const only = defineApp({ jobs: [plain] });
    const { wrote } = await counted(only, { ...options, activate: true });
    expect(wrote).toEqual([`PATCH /v2/jobs/${job.id}`]);
    expect((await counted(only, options)).wrote).toEqual([]);
  });

  test("two triggers of a batched job run once, and the handler gets both inputs", async () => {
    const first = await client.trigger(batched, { orderId: "a" });
    expect(first).toMatchObject({ started: false, bufferedBy: "batch" });
    await client.trigger(batched, { orderId: "b" });
    const job = await jobOf("live-batched");
    const find = async () =>
      (
        await client.runs.list({
          query: { kind: "job", target_id: job.id, limit: "10" },
        })
      ).data ?? [];
    const deadline = Date.now() + 30_000;
    let runs = await find();
    while (
      !runs.some(({ status }) => ENDED.has(status)) &&
      Date.now() < deadline
    ) {
      // biome-ignore lint/performance/noAwaitInLoops: polling until the run ends
      await sleep(200);
      runs = await find();
    }
    expect(runs).toHaveLength(1);
    const [found] = runs;
    if (found === undefined) {
      throw new Error("the batch made no run");
    }
    const run = await client.runs.get({ path: { run_id: RunId(found.id) } });
    expect(run.status).toBe("completed");
    expect(run.result).toEqual({ orders: ["a", "b"] });
  }, 40_000);

  test("the schedule of a worker's workflow waits until the worker connected", async () => {
    const report = defineWorkflow(
      {
        slug: "live-report",
        description: "Of a worker",
        input: Order,
        budget: "15s",
        schedules: { weekly: { cron: "@weekly", input: { orderId: "week" } } },
      },
      () => null
    );
    const job = defineJob(
      { slug: "live-worker-job", input: Order, attemptTimeout: "2m" },
      () => null
    );
    const own = defineApp({ jobs: [job], workflows: [report] });
    const worker = { worker: true } as const;

    const dry = await counted(own, { ...worker, dryRun: true });
    expect(dry.wrote).toEqual([]);
    expect(dry.result.workflows[0]?.status).toBe("not_registered");
    expect(dry.result.schedules[0]?.status).toBe("not_registered");

    const error = await register(registering, own, worker).then(
      () => undefined,
      (cause: unknown) => cause
    );
    expect(error).toMatchObject({ code: "strait.workflow_not_registered" });
    // The rest is done.
    const created = await jobOf("live-worker-job");
    expect(created).toMatchObject({
      dispatch_mode: "worker",
      timeout_secs: 120,
    });

    const running = createWorker({
      address: ADDRESS,
      apiKey: API_KEY,
      apiUrl: API_URL,
      codeVersion: "live-worker-1",
      jobs: [job],
      workflows: [report],
    });
    try {
      await running.start();
      const { result } = await counted(own, worker);
      expect(
        result.schedules.map(({ name, status }) => `${name} ${status}`)
      ).toEqual(["weekly created"]);
      const workflow = await workflowOf("live-report");
      expect(await schedulesOf(workflow.id)).toMatchObject([
        { name: "code:weekly", cron: "@weekly", payload: { orderId: "week" } },
      ]);
      const version = await client.workflows.getVersion({
        path: {
          workflow_id: workflow.id,
          workflow_version_id: workflow.current_version?.id ?? "none",
        },
      });
      // The settings of the code went with the worker's own registration.
      expect(version).toMatchObject({
        description: "Of a worker",
        budget_secs: 15,
      });
      const again = await counted(own, worker);
      expect(again.wrote).toEqual([]);
      expect(statuses(again.result)).toEqual(["unchanged"]);
    } finally {
      await running.drain();
      await running.closed;
    }
  }, 40_000);

  test("a key of one environment writes there, and never touches the job of another one", async () => {
    const clientOf = async (slug: string) => {
      const environment = await client.environments.create({
        body: { name: slug, slug },
      });
      const { key } = await client.apiKeys.create({
        body: {
          name: slug,
          environment_id: environment.id,
          expires_in_days: 1,
          scopes: SCOPES,
        },
      });
      return {
        environment,
        client: createClient({ apiUrl: API_URL, apiKey: key }),
      };
    };
    const staging = await clientOf("live-staging");
    const production = await clientOf("live-production");
    const bound = (slug: string) =>
      defineApp({
        jobs: [
          defineJob(
            {
              slug: "live-bound",
              input: Order,
              attemptTimeout: slug === "live-staging" ? "1m" : "2m",
              schedules: { nightly },
            },
            () => null
          ),
        ],
        workflows: [
          defineWorkflow({ slug: "live-bound-flow", input: Order }, () => null),
        ],
      });

    const first = await register(
      staging.client,
      bound("live-staging"),
      options
    );
    expect(statuses(first)).toEqual(["created"]);
    const job = await jobOf("live-bound");
    expect(job).toMatchObject({
      environment_id: staging.environment.id,
      timeout_secs: 60,
    });
    const again = await register(
      staging.client,
      bound("live-staging"),
      options
    );
    expect(statuses(again)).toEqual(["unchanged"]);

    const refused = await register(
      production.client,
      bound("live-production"),
      options
    ).then(
      () => undefined,
      (cause: unknown) => cause
    );
    expect(refused).toMatchObject({ code: "conflict", field: "slug" });
    expect(await jobOf("live-bound")).toEqual(job);
  }, 40_000);

  test("a key without schedules:read passes the first register and is refused at the second", async () => {
    const keyOf = async (name: string, scopes: string[]) => {
      const { key } = await client.apiKeys.create({
        body: { name, expires_in_days: 1, scopes },
      });
      return createClient({ apiUrl: API_URL, apiKey: key });
    };
    const base = [
      "jobs:read",
      "jobs:write",
      "workflows:read",
      "workflows:write",
    ];
    const narrow = await keyOf("live-narrow", base);
    const enough = await keyOf("live-enough", [...base, "schedules:read"]);
    const own = defineApp({
      jobs: [defineJob({ slug: "live-narrow", input: Order }, () => null)],
      workflows: [
        defineWorkflow({ slug: "live-narrow-flow", input: Order }, () => null),
      ],
    });

    expect(statuses(await register(narrow, own, options))).toEqual(["created"]);
    const refused = await register(narrow, own, options).then(
      () => undefined,
      (cause: unknown) => cause
    );
    expect(refused).toMatchObject({ code: "forbidden", status: 403 });
    expect(statuses(await register(enough, own, options))).toEqual([
      "unchanged",
    ]);
  }, 40_000);
});
