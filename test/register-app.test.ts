/**
 * `register(client, app, options)` against a Strait with state, over real HTTP and checked against the contract, with
 * the Promise client and with the Effect client: what is created, what is compared, what is written, and what is left
 * alone.
 */
import { describe, expect, test } from "bun:test";
import { ConfigProvider, Effect, Layer, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { FetchHttpClient } from "effect/http";
import { makeClient } from "../src/client/client";
import { EnvironmentId } from "../src/client/ids";
import { createClient } from "../src/client/promise";
import type { AnyApp } from "../src/definition/app";
import { defineApp } from "../src/definition/app";
import { defineJob } from "../src/job/define";
import { register as registerEffect } from "../src/register/effect";
import type { RegisterOptions, RegisterResult } from "../src/register/index";
import { register } from "../src/register/index";
import { defineWorkflow } from "../src/workflow/index";
import { rejection } from "./client/flavors";
import { answer, failure } from "./support/contract-api";
import { sample } from "./support/contract-schema";
import type { StraitState } from "./support/strait-state";
import { startStrait, withStrait } from "./support/strait-state";

const URL_OF = "https://shop.example.com/api/strait";
const SECRET = "whsec_a_secret_of_the_handler_0123456789";
const SERVE = { url: URL_OF, signingSecret: SECRET, codeVersion: "v1" };

type Go = (
  strait: { readonly url: string },
  app: AnyApp,
  options: RegisterOptions
) => Promise<RegisterResult>;

const config = (url: string) => ({
  apiUrl: url,
  apiKey: "strait_test",
  retry: { maxRetries: 0 },
});

const flavors: Readonly<Record<string, Go>> = {
  Promise: ({ url }, given, options) =>
    register(createClient(config(url)), given, options),
  Effect: ({ url }, given, options) =>
    Effect.runPromise(
      Effect.flatMap(makeClient(config(url)), (client) =>
        registerEffect(client, given, options)
      ).pipe(
        Effect.provide(
          Layer.merge(FetchHttpClient.layer, SecureRandom.layerWebCrypto)
        )
      )
    ),
};

const go = flavors.Promise as Go;

const Order = Schema.Struct({ orderId: Schema.String });
const Full = Schema.Struct({ full: Schema.Boolean });

/** A job with every setting but a window. */
const settings = {
  retry: {
    maxAttempts: 5,
    backoff: "linear",
    initialDelay: "2s",
    giveUpAfter: "1h",
  },
  attemptTimeout: "10m",
  runTimeout: "2h",
  ttl: "1d",
  queue: "billing",
  concurrency: { total: 20, perKey: 1 },
  rateLimit: { limit: 100, per: "1m" },
} as const;

const charge = defineJob(
  {
    slug: "charge",
    name: "Charge",
    description: "Takes the money",
    input: Order,
    ...settings,
  },
  () => null
);

const sync = defineJob(
  {
    slug: "sync",
    input: Full,
    schedules: {
      nightly: {
        cron: "0 3 * * *",
        timezone: "Europe/Lisbon",
        overlapPolicy: "skip",
        input: { full: true },
      },
      hourly: { cron: "@hourly", input: { full: false } },
    },
  },
  () => null
);

const checkout = defineWorkflow(
  {
    slug: "checkout",
    description: "Takes an order",
    input: Order,
    retry: { maxAttempts: 4, initialDelay: "1s" },
    budget: "30s",
    callTimeout: "1m",
    runTimeout: "7d",
    versionGonePolicy: "hold",
    schedules: { sweep: { cron: "@daily", input: { orderId: "all" } } },
  },
  () => null
);

const jobsOnly = (...jobs: AnyApp["jobs"]) => defineApp({ jobs });
const app = defineApp({ jobs: [charge, sync], workflows: [checkout] });

const statuses = (result: RegisterResult) => [
  ...result.jobs.map(({ slug, status }) => `${slug} ${status}`),
  ...result.workflows.map(({ slug, status }) => `${slug} ${status}`),
  ...result.schedules.map(
    ({ name, status, target }) => `${target.slug}/${name} ${status}`
  ),
];

/** The bodies that were written, by operation. */
const written = (strait: StraitState, operation: string) =>
  strait.api.of(operation).map(({ body }) => body);

for (const [flavor, run] of Object.entries(flavors)) {
  describe(`register (${flavor})`, () => {
    test("creates every job, workflow and schedule with its settings", async () => {
      await withStrait(async (strait) => {
        const result = await run(strait, app, SERVE);
        expect(statuses(result)).toEqual([
          "charge created",
          "sync created",
          "checkout created",
          "sync/hourly created",
          "sync/nightly created",
          "checkout/sweep created",
        ]);
        expect(result).toMatchObject({
          dryRun: false,
          projectId: "proj_1",
          environmentId: "env_1",
          codeVersion: "v1",
        });
        const [first] = written(strait, "create-job");
        expect(first).toEqual({
          slug: "charge",
          name: "Charge",
          description: "Takes the money",
          endpoint_url: `${URL_OF}?strait_job=charge`,
          endpoint_signing_secret: SECRET,
          environment_id: "env_1",
          payload_schema: expect.objectContaining({ type: "object" }),
          max_attempts: 5,
          retry_policy: {
            backoff: "linear",
            initial_delay_secs: 2,
            give_up_after_secs: 3600,
          },
          timeout_secs: 600,
          run_timeout_secs: 7200,
          run_ttl_secs: 86_400,
          queue_name: "billing",
          max_concurrency: 20,
          max_concurrency_per_key: 1,
          rate_limit_max: 100,
          rate_limit_window_secs: 60,
        });
        expect(written(strait, "register-workflows")).toEqual([
          {
            protocol: "1.0",
            code_version: "v1",
            url: URL_OF,
            signing_secret: SECRET,
            sdk: { name: "@strait/ts", version: expect.any(String) },
            workflows: [
              {
                slug: "checkout",
                description: "Takes an order",
                input_schema: expect.objectContaining({ type: "object" }),
                retry: { max_attempts: 4, initial_delay_secs: 1 },
                budget_ms: 30_000,
                timeout_ms: 60_000,
                run_timeout_ms: 604_800_000,
                version_gone_policy: "hold",
              },
            ],
          },
        ]);
        expect(written(strait, "create-schedule")).toEqual([
          {
            target: { kind: "job", id: strait.jobs.get("sync")?.id },
            name: "code:hourly",
            cron: "@hourly",
            payload: { full: false },
          },
          {
            target: { kind: "job", id: strait.jobs.get("sync")?.id },
            name: "code:nightly",
            cron: "0 3 * * *",
            timezone: "Europe/Lisbon",
            overlap_policy: "skip",
            payload: { full: true },
          },
          {
            target: {
              kind: "workflow",
              id: strait.workflows.get("checkout")?.id,
            },
            name: "code:sweep",
            cron: "@daily",
            payload: { orderId: "all" },
          },
        ]);
        // Every result has the id that Strait gave.
        for (const { id } of [
          ...result.jobs,
          ...result.workflows,
          ...result.schedules,
        ]) {
          expect(id).toBeString();
        }
      });
    });

    test("writes nothing a second time, and says that all is unchanged", async () => {
      await withStrait(async (strait) => {
        await run(strait, app, SERVE);
        const before = strait.writes().length;
        // The secret is not needed any more: everything has one.
        const again = await run(strait, app, {
          url: URL_OF,
          codeVersion: "v1",
        });
        expect(
          new Set(statuses(again).map((line) => line.split(" ")[1]))
        ).toEqual(new Set(["unchanged"]));
        expect(
          [...again.jobs, ...again.workflows, ...again.schedules].flatMap(
            ({ changes }) => changes
          )
        ).toEqual([]);
        expect(strait.writes().length).toBe(before);
      });
    });

    test("a dry run writes nothing, and says what the real one then does", async () => {
      await withStrait(async (strait) => {
        const dry = await run(strait, app, { ...SERVE, dryRun: true });
        expect(strait.writes()).toEqual([]);
        expect(dry.dryRun).toBe(true);
        const real = await run(strait, app, SERVE);
        expect(statuses(dry)).toEqual(statuses(real));
        // What does not exist yet has no id.
        expect(dry.jobs.every(({ id }) => id === undefined)).toBe(true);
      });
    });
  });
}

describe("register: what changed", () => {
  test("a changed setting is sent alone, with what it was and what it is", async () => {
    await withStrait(async (strait) => {
      await go(strait, jobsOnly(charge), SERVE);
      const changed = defineJob(
        {
          slug: "charge",
          name: "Charge",
          description: "Takes the money",
          input: Order,
          ...settings,
          attemptTimeout: "15m",
          concurrency: { total: 30, perKey: 1 },
        },
        () => null
      );
      const result = await go(strait, jobsOnly(changed), SERVE);
      expect(result.jobs[0]).toMatchObject({
        status: "updated",
        changes: [
          { field: "attemptTimeout", from: "10m", to: "15m" },
          { field: "concurrency.total", from: 20, to: 30 },
        ],
      });
      expect(written(strait, "update-job")).toEqual([
        { timeout_secs: 900, max_concurrency: 30 },
      ]);
    });
  });

  test("a setting of the dashboard that is not in the code stays, also inside the retry policy", async () => {
    await withStrait(async (strait) => {
      const plain = defineJob({ slug: "charge", input: Order }, () => null);
      await go(strait, jobsOnly(plain), SERVE);
      const stored = strait.jobs.get("charge") ?? {};
      strait.jobs.set("charge", {
        ...stored,
        timeout_secs: 900,
        max_concurrency: 7,
        queue_name: "slow",
        retry_policy: { backoff: "linear", max_delay_secs: 120 },
      });
      const same = await go(strait, jobsOnly(plain), SERVE);
      expect(same.jobs[0]?.status).toBe("unchanged");
      const retries = defineJob(
        { slug: "charge", input: Order, retry: { initialDelay: "5s" } },
        () => null
      );
      const result = await go(strait, jobsOnly(retries), SERVE);
      expect(result.jobs[0]?.changes).toEqual([
        { field: "retry.initialDelay", from: null, to: "5s" },
      ]);
      // Strait replaces a retry policy whole, so the part of the dashboard goes with it.
      expect(written(strait, "update-job")).toEqual([
        {
          retry_policy: {
            backoff: "linear",
            max_delay_secs: 120,
            initial_delay_secs: 5,
          },
        },
      ]);
      expect(strait.jobs.get("charge")).toMatchObject({
        timeout_secs: 900,
        max_concurrency: 7,
        queue_name: "slow",
      });
    });
  });

  test("a job that goes from a debounce window to a batch ends the first in the same request", async () => {
    await withStrait(async (strait) => {
      const debounced = defineJob(
        { slug: "index", input: Order, debounce: "30s" },
        () => null
      );
      await go(strait, jobsOnly(debounced), SERVE);
      const batched = defineJob(
        {
          slug: "index",
          input: Order,
          batch: { window: "10s", maxSize: 50 },
        },
        () => null
      );
      const result = await go(strait, jobsOnly(batched), SERVE);
      expect(written(strait, "update-job")).toEqual([
        { batch_window_secs: 10, batch_max_size: 50, debounce_window_secs: 0 },
      ]);
      expect(result.jobs[0]?.changes).toEqual([
        { field: "batch.window", from: null, to: "10s" },
        { field: "batch.maxSize", from: null, to: 50 },
        { field: "debounce", from: "30s", to: null },
      ]);
      const again = await go(strait, jobsOnly(batched), SERVE);
      expect(again.jobs[0]?.status).toBe("unchanged");
      await go(strait, jobsOnly(debounced), SERVE);
      expect(written(strait, "update-job").at(-1)).toEqual({
        debounce_window_secs: 30,
        batch_window_secs: 0,
      });
    });
  });

  test("a job that moves from serve() to a worker, and back", async () => {
    await withStrait(async (strait) => {
      const app1 = jobsOnly(charge);
      await go(strait, app1, SERVE);
      const moved = await go(strait, app1, { worker: true });
      expect(moved.jobs[0]?.changes).toEqual([
        { field: "dispatchMode", from: "http", to: "worker" },
      ]);
      const without = await rejection(
        go(strait, app1, { url: "https://b.example.com", codeVersion: "v1" })
      );
      expect(without).toMatchObject({ field: "signingSecret" });
      await go(strait, app1, SERVE);
      expect(written(strait, "update-job").at(-1)).toEqual({
        dispatch_mode: "http",
        endpoint_url: `${URL_OF}?strait_job=charge`,
        endpoint_signing_secret: SECRET,
      });
    });
  });

  describe("the URL, of which Strait shows only the host for a job", () => {
    const only = jobsOnly(charge);
    const path = {
      ...SERVE,
      url: "https://shop.example.com/api/other",
    };
    const sent = { endpoint_url: `${path.url}?strait_job=charge` };

    test("a new host is seen and sent", async () => {
      await withStrait(async (strait) => {
        await go(strait, only, SERVE);
        const url = "https://new.example.com/api/strait";
        const result = await go(strait, only, { ...SERVE, url });
        expect(result.jobs[0]?.changes).toEqual([
          {
            field: "url",
            from: "https://shop.example.com/",
            to: `${url}?strait_job=charge`,
          },
        ]);
        expect(written(strait, "update-job")).toEqual([
          { endpoint_url: `${url}?strait_job=charge` },
        ]);
      });
    });

    test("a new path is seen by the workflows of the app, once", async () => {
      await withStrait(async (strait) => {
        const both = defineApp({ jobs: [charge], workflows: [checkout] });
        await go(strait, both, SERVE);
        const next = { ...path, codeVersion: "v2" };
        await go(strait, both, next);
        expect(written(strait, "update-job")).toEqual([sent]);
        const writes = strait.writes().length;
        await go(strait, both, next);
        expect(strait.writes().length).toBe(writes);
      });
    });

    test("a new path of an app with only jobs is sent with activate", async () => {
      await withStrait(async (strait) => {
        await go(strait, only, SERVE);
        // Known limit: Strait does not say that the path is another one.
        const unseen = await go(strait, only, path);
        expect(unseen.jobs[0]?.status).toBe("unchanged");
        const result = await go(strait, only, { ...path, activate: true });
        expect(result.jobs[0]?.status).toBe("updated");
        expect(written(strait, "update-job")).toEqual([sent]);
      });
    });

    test("a Strait that shows the whole URL is compared whole", async () => {
      await withStrait(
        async (strait) => {
          await go(strait, only, SERVE);
          await go(strait, only, path);
          expect(written(strait, "update-job")).toEqual([sent]);
          await go(strait, only, { ...path, activate: true });
          expect(written(strait, "update-job")).toHaveLength(1);
        },
        { wholeUrls: true }
      );
    });
  });

  test("a URL with a password or a token in it is not shown", async () => {
    await withStrait(async (strait) => {
      const only = jobsOnly(charge);
      await go(strait, only, {
        ...SERVE,
        url: "https://shop.example.com/api",
      });
      const result = await go(strait, only, {
        ...SERVE,
        url: "https://ada:pa55word@a.example.com/api?token=t0ken",
        dryRun: true,
      });
      const said = JSON.stringify(result);
      expect(said).toContain("a.example.com");
      expect(said).toContain("strait_job=charge");
      for (const secret of ["pa55word", "t0ken", "ada", SECRET]) {
        expect(said).not.toContain(secret);
      }
    });
  });
});

describe("register: schedules", () => {
  const withSchedules = (schedules: object) =>
    jobsOnly(
      defineJob({ slug: "sync", input: Full, schedules } as never, () => null)
    );

  test("updates one, deletes the one that left the code, and never touches one made by hand", async () => {
    await withStrait(async (strait) => {
      await go(strait, jobsOnly(sync), SERVE);
      const target = { kind: "job", id: strait.jobs.get("sync")?.id };
      const [made] = [...strait.schedules.values()];
      strait.schedules.set("sch_hand", {
        ...made,
        id: "sch_hand",
        name: "nightly",
        target,
      });
      // One of a job that is not in this app, though its name has the mark.
      strait.schedules.set("sch_other", {
        ...made,
        id: "sch_other",
        name: "code:old",
        target: { kind: "job", id: "job_other" },
      });
      const result = await go(
        strait,
        withSchedules({
          nightly: {
            cron: "0 4 * * *",
            timezone: "Europe/Lisbon",
            overlapPolicy: "skip",
            input: { full: false },
          },
        }),
        SERVE
      );
      expect(statuses(result)).toEqual([
        "sync unchanged",
        "sync/nightly updated",
        "sync/hourly deleted",
      ]);
      expect(result.schedules[0]?.changes).toEqual([
        { field: "cron", from: "0 3 * * *", to: "0 4 * * *" },
        { field: "input", from: { full: true }, to: { full: false } },
      ]);
      expect(written(strait, "update-schedule")).toEqual([
        { cron: "0 4 * * *", payload: { full: false } },
      ]);
      expect([...strait.schedules.values()].map(({ name }) => name)).toEqual([
        "code:nightly",
        "nightly",
        "code:old",
      ]);
    });
  });

  test("a field that left the code goes back to its default, and one that a person set there too", async () => {
    await withStrait(async (strait) => {
      const whole = {
        cron: "@daily",
        timezone: "Europe/Lisbon",
        overlapPolicy: "skip",
        input: { full: true },
      };
      const nightlyApp = (nightly: object) =>
        jobsOnly(
          defineJob(
            {
              slug: "sync",
              input: Schema.UndefinedOr(Full),
              schedules: { nightly },
            } as never,
            () => null
          )
        );
      await go(strait, nightlyApp(whole), SERVE);
      const result = await go(strait, nightlyApp({ cron: "@daily" }), SERVE);
      expect(result.schedules[0]?.changes).toEqual([
        { field: "overlapPolicy", from: "skip", to: "allow" },
        { field: "input", from: { full: true }, to: null },
        { field: "timezone", from: "Europe/Lisbon", to: null },
      ]);
      expect(written(strait, "update-schedule")).toEqual([
        { overlap_policy: "allow", payload: null, timezone: "" },
      ]);
      const again = await go(strait, nightlyApp({ cron: "@daily" }), SERVE);
      expect(again.schedules[0]).toMatchObject({
        status: "unchanged",
        changes: [],
      });
      const [[id, made] = ["", {}]] = [...strait.schedules.entries()];
      strait.schedules.set(id, { ...made, timezone: "Asia/Tokyo" });
      const back = await go(strait, nightlyApp({ cron: "@daily" }), SERVE);
      expect(back.schedules[0]?.changes).toEqual([
        { field: "timezone", from: "Asia/Tokyo", to: null },
      ]);
    });
  });

  test("an empty input that the code adds is sent: it is not the same as none", async () => {
    await withStrait(async (strait) => {
      const nightlyApp = (nightly: object) =>
        jobsOnly(
          defineJob(
            {
              slug: "sync",
              input: Schema.UndefinedOr(Schema.Array(Schema.String)),
              schedules: { nightly },
            } as never,
            () => null
          )
        );
      await go(strait, nightlyApp({ cron: "@daily" }), SERVE);
      await go(strait, nightlyApp({ cron: "@daily", input: [] }), SERVE);
      expect(written(strait, "update-schedule")).toEqual([{ payload: [] }]);
    });
  });

  test("an app that has no schedules any more deletes those it made", async () => {
    await withStrait(async (strait) => {
      await go(strait, jobsOnly(sync), SERVE);
      const none = jobsOnly(
        defineJob({ slug: "sync", input: Full }, () => null)
      );
      const dry = await go(strait, none, { ...SERVE, dryRun: true });
      expect(dry.schedules.map(({ status }) => status)).toEqual([
        "deleted",
        "deleted",
      ]);
      expect(strait.schedules.size).toBe(2);
      await go(strait, none, SERVE);
      expect(strait.schedules.size).toBe(0);
    });
  });

  test("reads every page of the schedules", async () => {
    await withStrait(async (strait) => {
      await go(strait, jobsOnly(sync), SERVE);
      const mine = [...strait.schedules.entries()];
      strait.schedules.clear();
      const [, one] = mine[0] ?? [];
      for (let index = 0; index < 150; index += 1) {
        const id = `sch_hand_${index}`;
        strait.schedules.set(id, { ...one, id, name: `by hand ${index}` });
      }
      for (const [id, schedule] of mine) {
        strait.schedules.set(id, schedule);
      }
      const result = await go(strait, jobsOnly(sync), SERVE);
      expect(result.schedules.map(({ status }) => status)).toEqual([
        "unchanged",
        "unchanged",
      ]);
      expect(strait.api.of("list-schedules")).toHaveLength(2);
    });
  });

  test("a schedule that somebody deleted meanwhile is deleted", async () => {
    await withStrait(
      async (strait) => {
        await go(strait, jobsOnly(sync), SERVE);
        const result = await go(strait, withSchedules({}), SERVE);
        expect(result.schedules.map(({ status }) => status)).toEqual([
          "deleted",
          "deleted",
        ]);
      },
      { over: { "delete-schedule": () => failure(404, "not_found") } }
    );
  });

  test("an input that the schema refuses is refused before a request", async () => {
    await withStrait(async (strait) => {
      const error = await rejection(
        go(
          strait,
          withSchedules({ nightly: { cron: "@daily", input: { full: "no" } } }),
          SERVE
        )
      );
      expect(error).toMatchObject({
        code: "strait.invalid_config",
        field: "schedules.nightly.input",
      });
      expect(String(error)).toContain('the job "sync"');
      expect(strait.api.seen).toEqual([]);
    });
  });
});

describe("register: a worker", () => {
  const worker = { worker: true } as const;

  test("jobs are created for a worker, with no URL and no secret needed", async () => {
    await withStrait(async (strait) => {
      const result = await go(strait, jobsOnly(charge), worker);
      expect(result).not.toHaveProperty("codeVersion");
      const [body] = written(strait, "create-job");
      expect(body).toMatchObject({ slug: "charge", dispatch_mode: "worker" });
      expect(body).not.toHaveProperty("endpoint_url");
      expect(body).not.toHaveProperty("endpoint_signing_secret");
      const again = await go(strait, jobsOnly(charge), worker);
      expect(again.jobs[0]?.status).toBe("unchanged");
      expect(strait.writes()).toHaveLength(1);
    });
  });

  test("[env-secret] a new job gets STRAIT_SIGNING_SECRET, which the worker checks with, unless signingSecret says another", async () => {
    const before = process.env.STRAIT_SIGNING_SECRET;
    process.env.STRAIT_SIGNING_SECRET = SECRET;
    try {
      const inEffect: Go = ({ url }, given, options) =>
        Effect.runPromise(
          Effect.flatMap(makeClient(config(url)), (client) =>
            registerEffect(client, given, options)
          ).pipe(
            Effect.provide(
              Layer.mergeAll(
                FetchHttpClient.layer,
                SecureRandom.layerWebCrypto,
                ConfigProvider.layer(
                  ConfigProvider.fromEnvRecord({
                    STRAIT_SIGNING_SECRET: SECRET,
                  })
                )
              )
            )
          )
        );
      for (const register_ of [go, inEffect]) {
        // biome-ignore lint/performance/noAwaitInLoops: the clients share the variable
        await withStrait(async (strait) => {
          await register_(strait, jobsOnly(charge), worker);
          await register_(strait, jobsOnly(sync), {
            ...worker,
            signingSecret: `${SECRET}_given`,
          });
          expect(
            written(strait, "create-job").map(
              (body) =>
                (body as Record<string, unknown>).endpoint_signing_secret
            )
          ).toEqual([SECRET, `${SECRET}_given`]);
        });
      }
      await withStrait(async (strait) => {
        await go(strait, jobsOnly(charge), { url: URL_OF });
        expect(written(strait, "create-job")).toMatchObject([
          { endpoint_signing_secret: SECRET },
        ]);
      });
    } finally {
      if (before === undefined) {
        delete process.env.STRAIT_SIGNING_SECRET;
      } else {
        process.env.STRAIT_SIGNING_SECRET = before;
      }
    }
  });

  test("a workflow whose worker never connected is named, after the rest is registered; then it works", async () => {
    await withStrait(async (strait) => {
      const dry = await go(strait, app, { ...worker, dryRun: true });
      expect(dry.workflows).toEqual([
        { slug: "checkout", status: "not_registered", changes: [] },
      ]);
      expect(dry.schedules.at(-1)?.status).toBe("not_registered");
      expect(strait.writes()).toEqual([]);

      const error = await rejection(go(strait, app, worker));
      expect(error).toMatchObject({
        code: "strait.workflow_not_registered",
        field: "schedules",
      });
      expect(String(error)).toContain('"checkout"');
      expect(String(error)).toContain("sweep");
      expect(strait.jobs.size).toBe(2);
      expect(strait.schedules.size).toBe(2);

      // The worker connects.
      strait.workflows.set("checkout", {
        id: "wf_worker",
        slug: "checkout",
        current: "v1",
        policy: "hold",
        versions: new Map([
          [
            "v1",
            {
              definition: "",
              detail: {
                id: "wfv_1",
                code_version: "v1",
                name: "checkout",
                mode: "worker",
                created_at: "2026-01-01T00:00:00Z",
              },
            },
          ],
        ]),
      });
      const result = await go(strait, app, worker);
      expect(statuses(result)).toEqual([
        "charge unchanged",
        "sync unchanged",
        "checkout unchanged",
        "sync/hourly unchanged",
        "sync/nightly unchanged",
        "checkout/sweep created",
      ]);
      expect(strait.api.of("register-workflows")).toEqual([]);
    });
  });

  test("a workflow with no schedule that is not known is no error", async () => {
    await withStrait(async (strait) => {
      const flow = defineWorkflow({ slug: "flow" }, () => null);
      const result = await go(
        strait,
        defineApp({ jobs: [], workflows: [flow] }),
        worker
      );
      expect(result.workflows[0]?.status).toBe("not_registered");
      expect(strait.api.of("list-schedules")).toEqual([]);
    });
  });
});

describe("register: workflows of serve()", () => {
  const flow = (over: object = {}) =>
    defineApp({
      jobs: [],
      workflows: [
        defineWorkflow(
          { slug: "flow", callTimeout: "1m", ...over } as { slug: "flow" },
          () => null
        ),
      ],
    });

  test("a new code version is an update that says what changed", async () => {
    await withStrait(async (strait) => {
      await go(strait, flow(), SERVE);
      const result = await go(
        strait,
        flow({ callTimeout: "2m", versionGonePolicy: "hold" }),
        { ...SERVE, codeVersion: "v2" }
      );
      expect(result.workflows[0]).toMatchObject({
        status: "updated",
        current: true,
      });
      expect(result.workflows[0]?.changes).toContainEqual({
        field: "callTimeout",
        from: "1m",
        to: "2m",
      });
      expect(result.workflows[0]?.changes).toContainEqual({
        field: "codeVersion",
        from: "v1",
        to: "v2",
      });
      expect(result.workflows[0]?.changes).toContainEqual({
        field: "versionGonePolicy",
        from: "move_on",
        to: "hold",
      });
    });
  });

  test("an old code version stays old, until activate makes it current", async () => {
    await withStrait(async (strait) => {
      await go(strait, flow(), SERVE);
      await go(strait, flow(), { ...SERVE, codeVersion: "v2" });
      const back = await go(strait, flow(), SERVE);
      expect(back.workflows[0]).toMatchObject({
        status: "unchanged",
        current: false,
      });
      const rolled = await go(strait, flow(), { ...SERVE, activate: true });
      expect(rolled.workflows[0]?.current).toBe(true);
      expect(written(strait, "register-workflows").at(-1)).toMatchObject({
        activate: true,
      });
      expect(strait.workflows.get("flow")?.current).toBe("v1");
    });
  });

  test("runs that are held are let go by a repeated registration, and only then is one sent", async () => {
    await withStrait(async (strait) => {
      const holds = flow({ versionGonePolicy: "hold" });
      await go(strait, holds, SERVE);
      await go(strait, holds, SERVE);
      expect(strait.api.of("register-workflows")).toHaveLength(1);
      strait.paused.add(String(strait.workflows.get("flow")?.id));
      const result = await go(strait, holds, SERVE);
      expect(result.workflows[0]?.status).toBe("unchanged");
      expect(strait.api.of("register-workflows")).toHaveLength(2);
    });
  });

  test("the same code version with other workflows is the conflict of the server", async () => {
    await withStrait(async (strait) => {
      await go(strait, flow(), SERVE);
      const error = await rejection(
        go(strait, flow({ callTimeout: "3m" }), SERVE)
      );
      expect(error).toMatchObject({ code: "code_version_conflict" });
    });
  });

  test("a workflow of another environment is not this one", async () => {
    await withStrait(
      async (strait) => {
        await go(strait, flow(), SERVE);
        const result = await go(strait, flow(), { ...SERVE, dryRun: true });
        expect(result.workflows[0]?.status).toBe("created");
      },
      { me: { environment_id: "env_other" } }
    );
  });
});

describe("register: the lookup of a job", () => {
  test("a job that another deploy created meanwhile is looked up again and updated", async () => {
    const strait = await startStrait();
    let looked = 0;
    const racing = await startStrait({
      over: {
        "list-jobs": (_call) => {
          looked += 1;
          const all = [...racing.jobs.values()].map(
            ({
              endpoint_signing_secret: _secret,
              queue_name: _queue,
              ...job
            }) => job
          );
          return {
            kind: "json",
            status: 200,
            body: { data: looked === 1 ? [] : all, has_more: false },
          };
        },
      },
    });
    try {
      const plain = defineJob({ slug: "charge", input: Order }, () => null);
      await register(createClient(config(racing.url)), jobsOnly(plain), SERVE);
      looked = 0;
      const changed = defineJob(
        { slug: "charge", input: Order, attemptTimeout: "20m" },
        () => null
      );
      const result = await go(racing, jobsOnly(changed), SERVE);
      expect(result.jobs[0]).toMatchObject({
        status: "updated",
        changes: [{ field: "attemptTimeout", from: "5m", to: "20m" }],
      });
      expect(written(racing, "update-job")).toEqual([{ timeout_secs: 1200 }]);
    } finally {
      await racing.close();
      await strait.close();
    }
  });

  test("a slug that is taken where the key cannot see says so", async () => {
    await withStrait(
      async (strait) => {
        const error = await rejection(go(strait, jobsOnly(charge), SERVE));
        expect(error).toMatchObject({
          code: "conflict",
          status: 409,
          field: "slug",
        });
        expect(String(error)).toContain("does not reach a job with that slug");
      },
      { over: { "create-job": () => failure(409, "conflict") } }
    );
  });

  /** A key of the whole project, which reaches every environment. */
  const WHOLE = { me: { environment_id: undefined } };

  test("environmentId names the environment of the jobs", async () => {
    await withStrait(async (strait) => {
      const options = { ...SERVE, environmentId: EnvironmentId("env_2") };
      const first = await go(strait, jobsOnly(charge), options);
      expect(first.environmentId).toBe(EnvironmentId("env_2"));
      expect(written(strait, "create-job")[0]).toMatchObject({
        environment_id: "env_2",
      });
      const again = await go(strait, jobsOnly(charge), options);
      expect(again.jobs[0]?.status).toBe("unchanged");
    }, WHOLE);
  });

  test("a key of the whole project finds a job by its slug, and creates it in no environment", async () => {
    await withStrait(async (strait) => {
      await go(strait, jobsOnly(charge), SERVE);
      expect(written(strait, "create-job")[0]).not.toHaveProperty(
        "environment_id"
      );
      const again = await go(strait, jobsOnly(charge), SERVE);
      expect(again.jobs[0]?.status).toBe("unchanged");
    }, WHOLE);
  });

  for (const [name, stored, me, options] of [
    [
      "of another environment than environmentId",
      { environment_id: "env_1" },
      WHOLE.me,
      { environmentId: EnvironmentId("env_2") },
    ],
    [
      "of another environment than the one of the key",
      { environment_id: "env_1" },
      { environment_id: "env_2" },
      {},
    ],
    [
      "of no environment",
      {},
      WHOLE.me,
      { environmentId: EnvironmentId("env_2") },
    ],
  ] as const) {
    for (const dryRun of [false, true]) {
      test(`a job ${name} is not touched, and nothing is written (dryRun ${dryRun})`, async () => {
        const job = sample("Job", {
          id: "job_1",
          slug: "charge",
          environment_id: undefined,
          ...stored,
        });
        await withStrait(
          async (strait) => {
            // `sync` comes first, so a check at the write would come too late.
            const error = await rejection(
              go(strait, jobsOnly(sync, charge), {
                ...SERVE,
                ...options,
                dryRun,
              })
            );
            expect(error).toMatchObject({ code: "conflict", field: "slug" });
            expect(error.message).toContain('The job "charge" belongs to');
            expect(error.message).toContain("in the environment env_2");
            expect(strait.writes()).toEqual([]);
          },
          {
            me,
            // A server that shows a key more than its own environment.
            over: {
              "list-jobs": ({ query }) =>
                answer(200, {
                  data: query.slug === "charge" ? [job] : [],
                  has_more: false,
                }),
            },
          }
        );
      });
    }
  }

  test("a slug of an environment that the key does not reach is a conflict at the write", async () => {
    await withStrait(
      async (strait) => {
        strait.jobs.set("charge", {
          id: "job_1",
          slug: "charge",
          environment_id: "env_1",
        });
        const error = await rejection(go(strait, jobsOnly(charge), SERVE));
        expect(error).toMatchObject({ code: "conflict", status: 409 });
        expect(error.message).toContain("does not reach a job with that slug");
        expect(strait.api.of("update-job")).toEqual([]);
      },
      { me: { environment_id: "env_2" } }
    );
  });
});

describe("register: what it refuses before a request", () => {
  const flow = (slug: string) => defineWorkflow({ slug }, () => null);
  const flows = (...slugs: readonly string[]) =>
    defineApp({ jobs: [], workflows: slugs.map(flow) });
  const refused: readonly (readonly [
    string,
    unknown,
    unknown,
    string,
    string,
  ])[] = [
    [
      "the form of 0.7",
      { url: URL_OF, jobs: [] },
      undefined,
      "app",
      "apart since 0.8",
    ],
    ["no app", undefined, SERVE, "app", "no app"],
    ["no options", app, undefined, "url", "no url"],
    ["neither url nor worker", app, {}, "url", "worker: true"],
    ["url and worker", app, { url: URL_OF, worker: true }, "worker", "both"],
    ["a relative URL", app, { url: "/api" }, "url", "absolute URL"],
    ["a URL that is not http", app, { url: "ftp://a.example" }, "url", "ftp:"],
    [
      "a short secret",
      app,
      { ...SERVE, signingSecret: "s".repeat(31) },
      "signingSecret",
      "32 to 4096",
    ],
    [
      "a long secret",
      app,
      { ...SERVE, signingSecret: "s".repeat(4097) },
      "signingSecret",
      "32 to 4096",
    ],
    [
      "a wrong code version",
      app,
      { ...SERVE, codeVersion: "v 1" },
      "codeVersion",
      "not valid",
    ],
    ["one job twice", { jobs: [charge, charge] }, SERVE, "jobs", '"charge"'],
    [
      "one workflow twice",
      { jobs: [], workflows: [flow("a"), flow("a")] },
      SERVE,
      "workflows",
      '"a"',
    ],
    [
      "a workflow slug with a space",
      flows("check out"),
      SERVE,
      "workflows",
      '"check out"',
    ],
    [
      "a workflow as 0.7 took it",
      { jobs: [], workflows: [{ slug: "a", versionGonePolicy: "hold" }] },
      SERVE,
      "workflows",
      "options of defineWorkflow",
    ],
    [
      "101 workflows",
      flows(...Array.from({ length: 101 }, (_, i) => `w${i}`)),
      SERVE,
      "workflows",
      "101 workflows",
    ],
  ];
  for (const [what, given, options, field, message] of refused) {
    test(`${what}`, async () => {
      await withStrait(async (strait) => {
        const error = await rejection(
          go(strait, given as AnyApp, options as RegisterOptions)
        );
        expect(error).toMatchObject({ code: "strait.invalid_config", field });
        expect(String(error)).toContain(message);
        expect(String(error)).not.toContain("ssss");
        expect(strait.api.seen).toEqual([]);
      });
    });
  }

  test("something new behind a URL without a signing secret, also in a dry run, before a write", async () => {
    await withStrait(async (strait) => {
      for (const only of [jobsOnly(charge), flows("a")]) {
        for (const dryRun of [true, false]) {
          // biome-ignore lint/performance/noAwaitInLoops: one refusal after the other
          const error = await rejection(
            go(strait, only, { url: URL_OF, codeVersion: "v1", dryRun })
          );
          expect(error).toMatchObject({
            code: "strait.invalid_config",
            field: "signingSecret",
          });
        }
      }
      expect(strait.writes()).toEqual([]);
    });
  });
});
