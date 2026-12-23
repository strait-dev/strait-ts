/**
 * The settings of a job and a workflow: what is refused when the definition is made and with which field, the form of
 * the wire, and where a setting shows up: the code version, the describe document and the registration of a worker.
 */
import { describe, expect, test } from "bun:test";
import { Schema } from "effect";
import {
  jobSettingsBody,
  scheduleBodies,
  workflowSettingsBody,
} from "../../src/definition/settings";
import * as effectFlavor from "../../src/effect/index";
import { defineJob, defineWorkflow } from "../../src/index";
import {
  definitionsDocument,
  sortedKeys,
} from "../../src/register/definitions";
import { resolveCodeVersion } from "../../src/register/index";
import { createWorker } from "../../src/worker/index";
import { makeFakeGateway } from "../worker/fake-gateway";

/** The two flavors, for a call with options that the types refuse. */
type Define = (options: object, handler: () => null) => unknown;
const flavorsOf = (promise: unknown, effect: unknown) =>
  [
    ["Promise", promise as Define],
    ["Effect", effect as Define],
  ] as const;

const thrown = (run: () => unknown): unknown => {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("nothing was thrown");
};

const daily = { cron: "@daily" };
const schedule = (over: object) => ({
  schedules: { a: { ...daily, ...over } },
});

/** Each wrong setting of a job, the field the error names, and a part of its text. */
const WRONG_JOB: readonly (readonly [object, string, string])[] = [
  [{ attemptTimeout: "soon" }, "attemptTimeout", "is not a duration"],
  [{ attemptTimeout: "0.5s" }, "attemptTimeout", "1s"],
  [{ attemptTimeout: "25h" }, "attemptTimeout", "1d"],
  [{ runTimeout: "31d" }, "runTimeout", "30d"],
  [{ ttl: 10 }, "ttl", "10 ms"],
  [{ queue: "a b" }, "queue", "not a name of a queue"],
  [{ queue: "" }, "queue", "not a name of a queue"],
  [{ queue: "q".repeat(64) }, "queue", "not a name of a queue"],
  [{ concurrency: 5 }, "concurrency", "is not an object"],
  [{ concurrency: {} }, "concurrency", "is missing"],
  [{ concurrency: { total: 0 } }, "concurrency.total", "1 or more"],
  [{ concurrency: { perKey: 1.5 } }, "concurrency.perKey", "1 or more"],
  [{ concurrency: { total: "5" } }, "concurrency.total", "1 or more"],
  [{ rateLimit: { limit: 5 } }, "rateLimit.per", "is missing"],
  [{ rateLimit: { per: "1m" } }, "rateLimit.limit", "is missing"],
  [{ rateLimit: { limit: 2 ** 31, per: "1m" } }, "rateLimit.limit", "whole"],
  [{ rateLimit: { limit: 5, per: "1 minute" } }, "rateLimit.per", "duration"],
  [{ debounce: "2d" }, "debounce", "1d"],
  [{ batch: {} }, "batch.window", "is missing"],
  [{ batch: [] }, "batch", "is not an object"],
  [{ batch: { window: "1s", maxSize: 0 } }, "batch.maxSize", "1 or more"],
  [{ debounce: "1s", batch: { window: "1s" } }, "batch", "both"],
  [{ retry: { maxAttempts: 0 } }, "retry", "retry.maxAttempts"],
  [{ retry: "5" }, "retry", "retry"],
  [{ schedules: [daily] }, "schedules", "is not an object"],
  [{ schedules: { a: "@daily" } }, "schedules.a", "is not an object"],
  [{ schedules: { " a": daily } }, "schedules. a", "not valid"],
  [{ schedules: { "": daily } }, "schedules.", "not valid"],
  [{ schedules: { a: {} } }, "schedules.a.cron", "cron expression"],
  [schedule({ cron: "0 3 * *" }), "schedules.a.cron", "five fields"],
  [schedule({ cron: "0 0 3 * * *" }), "schedules.a.cron", "five fields"],
  [schedule({ cron: "TZ=UTC 0 3 * * *" }), "schedules.a.cron", "timezone"],
  [schedule({ cron: "@often" }), "schedules.a.cron", "cron expression"],
  [schedule({ timezone: "Lisbon" }), "schedules.a.timezone", "IANA"],
  [schedule({ timezone: "" }), "schedules.a.timezone", "IANA"],
  [schedule({ overlapPolicy: "wait" }), "schedules.a.overlapPolicy", "skip"],
  [schedule({ input: 1n }), "schedules.a.input", "cannot become JSON"],
  [
    {
      schedules: Object.fromEntries(
        Array.from({ length: 101 }, (_, index) => [`s${index}`, daily])
      ),
    },
    "schedules",
    "101 schedules",
  ],
];

const WRONG_WORKFLOW: readonly (readonly [object, string, string])[] = [
  [{ budget: "2d" }, "budget", "1d"],
  [{ callTimeout: "soon" }, "callTimeout", "is not a duration"],
  [{ runTimeout: 1 }, "runTimeout", "1 ms"],
  [{ versionGonePolicy: "stay" }, "versionGonePolicy", "move_on"],
  [{ retry: { jitterPct: 101 } }, "retry", "retry.jitterPct"],
  [schedule({ cron: "" }), "schedules.a.cron", "cron expression"],
];

describe("a wrong setting fails when the definition is made", () => {
  for (const [flavor, define] of flavorsOf(defineJob, effectFlavor.defineJob)) {
    test.each(WRONG_JOB)(
      `a job (${flavor}) with %j`,
      (settings, field, text) => {
        const options = { slug: "charge", input: Schema.Unknown, ...settings };
        const error = thrown(() => define(options, () => null));
        expect(error).toMatchObject({ code: "strait.invalid_config", field });
        expect(String(error)).toContain('In the job "charge"');
        expect(String(error)).toContain(text);
      }
    );
  }

  for (const [flavor, define] of flavorsOf(
    defineWorkflow,
    effectFlavor.defineWorkflow
  )) {
    test.each(WRONG_WORKFLOW)(
      `a workflow (${flavor}) with %j`,
      (settings, field, text) => {
        const options = { slug: "flow", ...settings };
        const error = thrown(() => define(options, () => null));
        expect(error).toMatchObject({ code: "strait.invalid_config", field });
        expect(String(error)).toContain('In the workflow "flow"');
        expect(String(error)).toContain(text);
      }
    );
  }
});

describe("the form of the wire", () => {
  test("every setting of a job, with whole seconds rounded up", () => {
    expect(
      jobSettingsBody(
        {
          retry: {
            maxAttempts: 4,
            backoff: "custom",
            delays: ["1s", "5s"],
            jitterPct: 0,
          },
          attemptTimeout: 1500,
          runTimeout: "2h",
          ttl: "1d",
          queue: "mail_1",
          concurrency: { total: 3, perKey: 1 },
          rateLimit: { limit: 10, per: "1m" },
          batch: { window: "10s", maxSize: 50 },
        },
        "a"
      )
    ).toEqual({
      max_attempts: 4,
      retry_policy: { backoff: "custom", delays_secs: [1, 5], jitter_pct: 0 },
      timeout_secs: 2,
      run_timeout_secs: 7200,
      run_ttl_secs: 86_400,
      queue_name: "mail_1",
      max_concurrency: 3,
      max_concurrency_per_key: 1,
      rate_limit_max: 10,
      rate_limit_window_secs: 60,
      batch_window_secs: 10,
      batch_max_size: 50,
    });
    expect(jobSettingsBody({ debounce: "30s" }, "a")).toEqual({
      debounce_window_secs: 30,
    });
  });

  test("only what is set is in it", () => {
    expect(jobSettingsBody({}, "a")).toEqual({});
    expect(jobSettingsBody({ retry: { maxAttempts: 2 } }, "a")).toEqual({
      max_attempts: 2,
    });
    expect(jobSettingsBody({ concurrency: { perKey: 1 } }, "a")).toEqual({
      max_concurrency_per_key: 1,
    });
    expect(workflowSettingsBody({}, "a")).toEqual({});
    expect(scheduleBodies(undefined, 'job "a"')).toEqual([]);
  });

  test("the settings of a workflow", () => {
    expect(
      workflowSettingsBody(
        {
          budget: "10s",
          callTimeout: "1m",
          runTimeout: "7d",
          retry: { maxAttempts: 5, initialDelay: "2s" },
          versionGonePolicy: "hold",
        },
        "a"
      )
    ).toEqual({
      budget_ms: 10_000,
      timeout_ms: 60_000,
      run_timeout_ms: 604_800_000,
      retry: { max_attempts: 5, initial_delay_secs: 2 },
      version_gone_policy: "hold",
    });
  });

  test("schedules are sorted by name, marked, and have the JSON of the input", () => {
    expect(
      scheduleBodies(
        {
          weekly: { cron: " 0  3 * * 1 ", timezone: "Europe/Lisbon" },
          "every ten": {
            cron: "@every 1h30m",
            overlapPolicy: "cancel_running",
            input: { at: new Date(0), none: undefined },
          },
          zero: { cron: "@hourly", input: null },
        },
        'job "a"'
      )
    ).toEqual([
      {
        name: "code:every ten",
        cron: "@every 1h30m",
        overlap_policy: "cancel_running",
        payload: { at: "1970-01-01T00:00:00.000Z" },
      },
      {
        name: "code:weekly",
        cron: "0  3 * * 1",
        timezone: "Europe/Lisbon",
      },
      { name: "code:zero", cron: "@hourly", payload: null },
    ]);
  });
});

describe("where a setting goes", () => {
  const input = Schema.Struct({ id: Schema.String });
  const plain = defineJob({ slug: "sync", input }, () => null);
  const set = defineJob(
    {
      slug: "sync",
      input,
      attemptTimeout: "1m",
      schedules: { nightly: { cron: "@daily", input: { id: "all" } } },
    },
    () => null
  );
  const hash = (...jobs: readonly { readonly slug: string }[]) =>
    resolveCodeVersion({ jobs, env: {} });

  test("both flavors keep the same settings on the definition", () => {
    expect(set.settings).toEqual({
      attemptTimeout: "1m",
      schedules: { nightly: { cron: "@daily", input: { id: "all" } } },
    });
    expect(plain.settings).toEqual({});
    const same = effectFlavor.defineWorkflow(
      { slug: "flow", budget: "5s", description: "Flows" },
      (() => null) as never
    );
    expect(same).toMatchObject({
      settings: { budget: "5s" },
      description: "Flows",
    });
  });

  test("the code version changes with a setting, and an undefined one is not set", async () => {
    const none = defineJob(
      { slug: "sync", input, attemptTimeout: undefined, schedules: {} },
      () => null
    );
    const versions = [
      await hash(plain),
      await hash(set),
      await hash(
        defineJob({ slug: "sync", input, attemptTimeout: "2m" }, () => null)
      ),
    ];
    expect(new Set(versions).size).toBe(3);
    expect(await hash(none)).toBe(versions[0] ?? "");
    // The same time in other words is the same setting.
    expect(
      await hash(
        defineJob({ slug: "sync", input, attemptTimeout: "120s" }, () => null)
      )
    ).toBe(versions[2] ?? "");
  });

  test("the document of the describe answer has the settings and the schedules", () => {
    const flow = defineWorkflow(
      {
        slug: "flow",
        description: "Flows",
        input,
        callTimeout: "1m",
        schedules: { nightly: { cron: "@daily", input: { id: "all" } } },
      },
      () => null
    );
    const nightly = {
      name: "code:nightly",
      cron: "@daily",
      payload: { id: "all" },
    };
    expect(
      sortedKeys(definitionsDocument({ jobs: [set], workflows: [flow] }))
    ).toMatchObject({
      jobs: [{ slug: "sync", timeout_secs: 60, schedules: [nightly] }],
      workflows: [
        {
          slug: "flow",
          description: "Flows",
          timeout_ms: 60_000,
          schedules: [nightly],
        },
      ],
    });
  });

  test("a worker registers the settings of a workflow, and only the slug of one without", async () => {
    const gateway = makeFakeGateway();
    const worker = createWorker({
      apiKey: "sk_test_worker",
      transport: gateway.transport,
      workerId: "worker-1",
      apiUrl: "http://127.0.0.1:1",
      logger: false,
      workflows: [
        defineWorkflow({ slug: "plain", input }, () => null),
        defineWorkflow(
          {
            slug: "set",
            name: "Set",
            description: "Has settings",
            input,
            retry: { maxAttempts: 4 },
            budget: "10s",
            callTimeout: "1m",
            runTimeout: "1h",
            versionGonePolicy: "hold",
          },
          () => null
        ),
      ],
    });
    try {
      const starting = worker.start();
      const stream = await gateway.nextStream();
      const { workflows } = await stream.next("registration");
      stream.connect();
      await starting;
      const [first, second] = workflows;
      expect(first).toMatchObject({ slug: "plain", description: "" });
      expect(first?.retryJson.length).toBe(0);
      expect(second).toMatchObject({
        slug: "set",
        description: "Has settings",
        budgetMs: 10_000n,
        timeoutMs: 60_000n,
        runTimeoutMs: 3_600_000n,
        versionGonePolicy: "hold",
      });
      expect(JSON.parse(new TextDecoder().decode(second?.retryJson))).toEqual({
        max_attempts: 4,
      });
    } finally {
      await worker.stop();
    }
  });
});
