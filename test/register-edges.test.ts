/** What a registration refuses before it sends anything, what it sends of each option, and the files of the build. */
import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Layer, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { FetchHttpClient } from "effect/http";
import { makeClient } from "../src/client/client";
import * as ids from "../src/client/ids";
import { createClient } from "../src/client/promise";
import { defineJob } from "../src/job/define";
import { makeMemoryRunApi } from "../src/job/run-api";
import { httpRunApiLayer, RunApi } from "../src/job/run-api-layer";
import { createRecordingFetch, writeBundle } from "../src/node/index";
import {
  registerWorkflows as registerWorkflowsEffect,
  syncJobs as syncJobsEffect,
} from "../src/register/effect";
import { jobEndpointUrl, registerWorkflows } from "../src/register/index";
import { zodSchema } from "../src/schema-adapters/index";
import { rejection } from "./client/flavors";
import { answer, startContractApi, withApi } from "./support/contract-api";
import { sample } from "./support/contract-schema";
import { recordingContext } from "./support/recording-context";

const URL_OF = "https://shop.example.com/api/strait";
const VERSION = "v1";

describe("a workflow registration", () => {
  const register = (api: { url: string }, options: object) =>
    registerWorkflows(
      createClient({ baseUrl: api.url, apiKey: "strait_test" }),
      {
        url: URL_OF,
        codeVersion: VERSION,
        workflows: [{ slug: "checkout" }],
        ...options,
      } as never
    );

  const refused: readonly (readonly [string, object, string, string])[] = [
    ["a URL that is relative", { url: "/api/strait" }, "url", "absolute URL"],
    ["a URL that is not http", { url: "ftp://a.example" }, "url", "ftp:"],
    [
      "a slug with a space",
      { workflows: [{ slug: "check out" }] },
      "workflows",
      '"check out"',
    ],
    ["an empty slug", { workflows: [{ slug: "" }] }, "workflows", "empty slug"],
    [
      "one slug twice",
      { workflows: [{ slug: "a" }, { slug: "a" }] },
      "workflows",
      '"a"',
    ],
    [
      "101 workflows",
      { workflows: Array.from({ length: 101 }, (_, i) => ({ slug: `w${i}` })) },
      "workflows",
      "101 workflows",
    ],
    [
      "a short secret",
      { signingSecret: "s".repeat(31) },
      "signingSecret",
      "32 to 4096",
    ],
    [
      "a long secret",
      { signingSecret: "s".repeat(4097) },
      "signingSecret",
      "32 to 4096",
    ],
  ];
  for (const [what, options, field, message] of refused) {
    test(`${what} is refused with its field, and nothing is sent`, async () => {
      await withApi({}, async (api) => {
        const error = await rejection(register(api, options));
        expect(error).toMatchObject({ code: "strait.invalid_config", field });
        expect((error as unknown as Error).message).toContain(message);
        // A secret is never in the message of its own error.
        expect((error as unknown as Error).message).not.toContain("ssss");
        expect(api.seen).toEqual([]);
      });
    });
  }

  test("every option of a workflow is sent under its name of the contract, and an unset one is left out", async () => {
    await withApi(
      {
        "register-workflows": () =>
          answer(200, sample("RegisterWorkflowsResponse")),
      },
      async (api) => {
        await register(api, {
          workflows: [
            {
              slug: "checkout",
              name: "Checkout",
              description: "Takes an order",
              retry: {
                maxAttempts: 4,
                backoff: "custom",
                delaysSecs: [1, 5],
                initialDelaySecs: 1,
                maxDelaySecs: 60,
                jitterPct: 10,
                retryOn: ["job_error"],
                giveUpAfterSecs: 600,
              },
              budgetMs: 1000,
              timeoutMs: 2000,
              runTimeoutMs: 3000,
              versionGonePolicy: "hold",
            },
            { slug: "plain" },
          ],
        });
        const [seen] = api.of("register-workflows");
        expect(seen?.body).toHaveProperty("workflows", [
          {
            slug: "checkout",
            name: "Checkout",
            description: "Takes an order",
            retry: {
              max_attempts: 4,
              backoff: "custom",
              delays_secs: [1, 5],
              initial_delay_secs: 1,
              max_delay_secs: 60,
              jitter_pct: 10,
              retry_on: ["job_error"],
              give_up_after_secs: 600,
            },
            budget_ms: 1000,
            timeout_ms: 2000,
            run_timeout_ms: 3000,
            version_gone_policy: "hold",
          },
          { slug: "plain" },
        ]);
      }
    );
  });

  test("the Effect entry registers over the Effect client, and syncs no jobs with no write", async () => {
    await withApi(
      {
        "register-workflows": () =>
          answer(200, sample("RegisterWorkflowsResponse")),
      },
      async (api) => {
        const program = Effect.gen(function* () {
          const client = yield* makeClient({
            baseUrl: api.url,
            apiKey: "strait_test",
          });
          yield* registerWorkflowsEffect(client, {
            url: URL_OF,
            codeVersion: VERSION,
            workflows: [{ slug: "checkout" }],
          });
          return yield* syncJobsEffect(client, { url: URL_OF, jobs: [] });
        });
        expect(
          await Effect.runPromise(
            program.pipe(
              Effect.provide(
                Layer.merge(FetchHttpClient.layer, SecureRandom.layerWebCrypto)
              )
            )
          )
        ).toEqual([]);
        expect(api.of("register-workflows")).toHaveLength(1);
        expect(api.seen.filter((seen) => seen.method !== "GET")).toHaveLength(
          1
        );
      }
    );
  });

  test("jobEndpointUrl replaces a strait_job that is there", () => {
    expect(jobEndpointUrl(`${URL_OF}?strait_job=old&x=1`, "new")).toBe(
      `${URL_OF}?strait_job=new&x=1`
    );
  });
});

test("the slug of a job is lowercase letters, digits and single dashes", () => {
  for (const slug of ["", "Send", "send--mail", "-send", "send mail"]) {
    expect(() =>
      defineJob({ slug, input: Schema.Unknown }, () => null)
    ).toThrow("is not valid");
  }
  expect(
    defineJob({ slug: "send-mail-2", input: Schema.Unknown }, () => null).name
  ).toBe("send-mail-2");
});

test("an id is its text at run time, for every kind of id", () => {
  const makers = Object.entries(ids).filter(
    ([, make]) => typeof make === "function"
  );
  expect(makers.length).toBeGreaterThan(8);
  for (const [, make] of makers) {
    expect((make as (value: string) => string)("x_1")).toBe("x_1");
  }
});

test("a bundle that cannot be written says which folder to pass", async () => {
  const root = await mkdtemp(join(tmpdir(), "strait-bundle-"));
  try {
    const file = join(root, "file");
    await writeFile(file, "");
    const error = await rejection(
      writeBundle({
        url: URL_OF,
        jobs: [],
        cwd: join(file, "below"),
        codeVersion: "v1",
      })
    );
    expect(error).toMatchObject({
      code: "strait.invalid_config",
      field: "cwd",
    });
  } finally {
    await rm(root, { recursive: true });
  }
});

test("a bundle of a definition that throws or is not JSON is refused as a bad definition", async () => {
  const broken = (toJsonSchema: () => never) =>
    writeBundle({
      url: URL_OF,
      cwd: tmpdir(),
      jobs: [
        {
          slug: "a",
          input: { kind: "k", parse: () => Promise.resolve(1), toJsonSchema },
        },
      ],
    } as never);
  const thrown = await rejection(
    broken(() => {
      throw new Error("no schema today");
    })
  );
  expect(thrown).toMatchObject({ code: "strait.invalid_config" });
  const notJson = await rejection(broken(() => ({ most: 1n }) as never));
  expect(notJson).toMatchObject({ code: "strait.invalid_config" });
});

test("a recorded body that is not JSON text is kept as its text", async () => {
  const recorder = createRecordingFetch(((_url: string) =>
    Promise.resolve(new Response("<p>hi</p>"))) as unknown as typeof fetch);
  await recorder.fetch("https://api.test/a", { method: "POST", body: "raw" });
  const [interaction] = recorder.getRecording().interactions;
  expect(interaction?.request.body).toBe("raw");
  expect(interaction?.response.body).toBe("<p>hi</p>");
});

test("zodSchema takes an old schema with only parse, and its own error reaches the caller", async () => {
  const legacy = zodSchema({
    parse: (value: unknown) => {
      if (typeof value !== "number") {
        throw new TypeError("not a number");
      }
      return value;
    },
    toJSON: () => ({ type: "number" }),
  } as never);
  expect(await legacy.parse(2)).toBe(2 as never);
  expect(String(await rejection(legacy.parse("2")))).toContain("not a number");
  expect(legacy.toJsonSchema?.()).toEqual({ type: "number" });
  const silent = zodSchema({ parse: (value: unknown) => value } as never);
  expect(silent.toJsonSchema?.()).toBeUndefined();
});

test("httpRunApiLayer calls the run API with the token of the attempt", async () => {
  const api = await startContractApi({
    "sdk-heartbeat": () => answer(200, sample("StatusAnswer")),
  });
  try {
    await Effect.runPromise(
      Effect.gen(function* () {
        const run = yield* RunApi;
        yield* run.heartbeat;
      }).pipe(
        // @effect-diagnostics-next-line strictEffectProvide:off
        Effect.provide(
          httpRunApiLayer({
            baseUrl: api.url,
            runToken: "srt_1",
            runId: ids.RunId("run_1"),
          }).pipe(Layer.provide(FetchHttpClient.layer))
        )
      )
    );
    expect(api.of("sdk-heartbeat")[0]).toMatchObject({
      path: { run_id: "run_1" },
      headers: { authorization: "Bearer srt_1" },
    });
  } finally {
    await api.close();
  }
});

describe("the run context sends each option under its name", () => {
  test("spawn, waitForEvent, output and chunk", async () => {
    const { ctx, record } = recordingContext();
    await ctx.spawn(
      "resize",
      { n: 1 },
      {
        awaitCompletion: true,
        awaitTimeoutSecs: 30,
      }
    );
    await ctx.waitForEvent("paid", {
      timeoutSecs: 60,
      filter: "amount > 1",
      notifyUrl: "https://a.example",
    } as never);
    await ctx.output("report", 1, { schema: { type: "number" } } as never);
    await ctx.chunk("hel", { streamId: "s", done: false } as never);
    const { named } = await record();
    expect(named("spawn")).toEqual([
      {
        job_slug: "resize",
        payload: { n: 1 },
        await_completion: true,
        await_timeout_secs: 30,
      },
    ]);
    expect(named("waitForEvent")).toEqual([
      {
        event_key: "paid",
        timeout_secs: 60,
        filter_expr: "amount > 1",
        notify_url: "https://a.example",
      },
    ]);
    expect(named("output")).toEqual([
      { output_key: "report", value: 1, schema: { type: "number" } },
    ]);
    expect(named("chunk")).toEqual([
      { chunk: "hel", stream_id: "s", done: false },
    ]);
  });

  test("a cost below 0 or not a number is refused before it is sent", async () => {
    const { ctx, record } = recordingContext();
    for (const cost of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      // biome-ignore lint/performance/noAwaitInLoops: one refusal after the other
      expect(await rejection(ctx.reportCost(cost))).toMatchObject({
        code: "strait.invalid_input",
        field: "costMicrousd",
      });
    }
    expect((await record()).calls).toEqual([]);
  });

  test("the in-memory run API answers a wait and a cost", async () => {
    const { api } = await Effect.runPromise(makeMemoryRunApi());
    expect(
      await Effect.runPromise(api.waitForEvent({ event_key: "paid" }))
    ).toMatchObject({ event_key: "paid", status: "waiting" });
    await Effect.runPromise(api.reportCost(5));
  });
});
