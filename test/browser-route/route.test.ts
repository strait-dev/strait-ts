/**
 * The browser route over real HTTP, against a local API whose requests and answers are checked with
 * `contracts/openapi.json`. Each refusal is compared with what Strait was asked: a check that comes too late shows.
 */
import { describe, expect, spyOn, test } from "bun:test";
import { z } from "zod";
import type { LogEntry } from "../../src/browser-route/index";
import { createBrowserRoute } from "../../src/browser-route/index";
import { defineError, defineJob, defineWorkflow } from "../../src/index";
import { API_KEY } from "../client/flavors";
import type { ContractApi, Handler } from "../support/contract-api";
import {
  answer,
  event,
  failure,
  raw,
  run,
  stream,
  withApi,
} from "../support/contract-api";
import { sample } from "../support/contract-schema";

const HOME = "https://app.example.com/api/strait/browser";
/** A text that only the server may see. */
const INTERNAL = "connect ECONNREFUSED 10.0.0.7:5432";

const Declined = defineError("card_declined", {
  data: z.object({ last4: z.string() }),
});
const charge = defineJob(
  {
    slug: "charge",
    input: z.object({ userId: z.string(), cents: z.number() }),
    output: z.object({ receipt: z.string() }),
    errors: [Declined],
  },
  () => ({ receipt: "r_1" })
);
const order = defineWorkflow(
  { slug: "order", input: z.object({ userId: z.string() }) },
  async () => null
);
const secretJob = defineJob(
  { slug: "payroll", input: z.object({ userId: z.string() }) },
  () => null
);

interface Seen {
  readonly action: string;
  readonly input: unknown;
  readonly runId: string | undefined;
  readonly slug: string;
}

/** The app: the user of the `x-user` header may use what has their id in its input. */
const makeRoute = (
  api: Pick<ContractApi, "url">,
  over: Partial<Parameters<typeof createBrowserRoute>[0]> = {}
) => {
  const asked: Seen[] = [];
  const log: LogEntry[] = [];
  const handler = createBrowserRoute({
    allow: [charge, order],
    apiKey: API_KEY,
    apiUrl: api.url,
    authorize: ({ action, input, request, runId, slug }) => {
      asked.push({ action, slug, input, runId });
      return input.userId === request.headers.get("x-user");
    },
    logger: (entry) => log.push(entry),
    ...(over as object),
  });
  return { asked, handler, log };
};

const GOOD = { slug: "charge", input: { userId: "u_1", cents: 500 } };

const post = (
  body: unknown,
  headers: Readonly<Record<string, string>> = {}
): Request =>
  new Request(HOME, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "sec-fetch-site": "same-origin",
      "x-user": "u_1",
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

const get = (
  query: Readonly<Record<string, string>>,
  headers: Readonly<Record<string, string>> = {}
): Request =>
  new Request(`${HOME}?${new URLSearchParams(query)}`, {
    headers: {
      "sec-fetch-site": "same-origin",
      "x-user": "u_1",
      ...headers,
    },
  });

const CHARGE_RUN = { slug: "charge", run: "run_1" };
const target = (id = "job_charge", kind = "job") => ({ target: { kind, id } });
const PAYLOAD = { payload: GOOD.input };

const JOBS: Readonly<Record<string, Handler>> = {
  "list-jobs": ({ query }) =>
    answer(200, {
      data: [sample("Job", { id: `job_${query.slug}`, slug: query.slug })],
      has_more: false,
    }),
  "get-job": ({ path }) =>
    answer(
      200,
      sample("Job", {
        id: path.job_id,
        slug: path.job_id?.replace("job_", ""),
      })
    ),
  "trigger-job": () =>
    answer(201, sample("TriggeredJob", { id: "run_1", status: "queued" })),
};

/** The events of an answer as they come, and the text of the whole answer. */
const eventsOf = async (response: Response) => {
  const text = await response.text();
  const events = text
    .split("\n\n")
    .filter((part) => part.startsWith("data: "))
    .map((part): unknown => JSON.parse(part.slice("data: ".length)));
  return { events, text };
};

const bodyOf = async (response: Response) => ({
  status: response.status,
  body: (await response.json()) as {
    readonly error: { readonly code: string; readonly message: string };
  },
});

describe("a trigger", () => {
  test("is checked, authorized and sent, and the browser gets the id alone", async () => {
    await withApi(JOBS, async (api) => {
      const { asked, handler } = makeRoute(api);
      const response = await handler(post(GOOD));
      expect(response.status).toBe(201);
      expect(await response.json()).toEqual({ id: "run_1" });
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(asked).toEqual([{ action: "trigger", ...GOOD, runId: undefined }]);
      expect(api.of("trigger-job").map(({ body }) => body)).toEqual([
        { payload: GOOD.input },
      ]);
    });
  });

  test("of a workflow works the same", async () => {
    await withApi(
      {
        "list-workflows": () =>
          answer(200, {
            data: [sample("WorkflowResponse", { id: "wf_1", slug: "order" })],
            has_more: false,
          }),
        "trigger-workflow": () =>
          answer(
            201,
            sample("WorkflowRunResponse", { id: "run_2", workflow_id: "wf_1" })
          ),
      },
      async (api) => {
        const response = await makeRoute(api).handler(
          post({ slug: "order", input: { userId: "u_1" } })
        );
        expect(await response.json()).toEqual({ id: "run_2" });
      }
    );
  });

  test.each([
    ["false", () => false],
    ["a promise of false", () => Promise.resolve(false)],
    ["nothing", () => undefined],
    ["a user in place of true", () => ({ id: "u_1" })],
    ["the text true", () => "true"],
  ])("is refused when authorize gives %s", async (_, authorize) => {
    await withApi(JOBS, async (api) => {
      const { handler } = makeRoute(api, { authorize: authorize as never });
      const { body, status } = await bodyOf(await handler(post(GOOD)));
      expect([status, body.error.code]).toEqual([403, "forbidden"]);
      expect(api.seen).toEqual([]);
    });
  });

  test.each([
    [
      "throws",
      () => {
        throw new Error(INTERNAL);
      },
    ],
    ["rejects", () => Promise.reject(new Error(INTERNAL))],
  ])(
    "is refused when authorize %s, and only the log says why",
    async (_, authorize) => {
      await withApi(JOBS, async (api) => {
        const { handler, log } = makeRoute(api, { authorize });
        const { body, status } = await bodyOf(await handler(post(GOOD)));
        expect(status).toBe(500);
        expect(JSON.stringify(body)).not.toContain(INTERNAL);
        expect(log.map(({ message }) => message).join()).toContain(INTERNAL);
        expect(api.seen).toEqual([]);
      });
    }
  );

  test("of a job that is not allowed is refused as one that authorize refuses, and asks nobody", async () => {
    await withApi(JOBS, async (api) => {
      const { asked, handler } = makeRoute(api);
      const mine = await bodyOf(
        await handler(post({ ...GOOD, slug: "payroll" }))
      );
      const none = await bodyOf(
        await handler(post({ ...GOOD, slug: "nothing" }))
      );
      expect(asked).toEqual([]);
      const refused = await bodyOf(
        await handler(post(GOOD, { "x-user": "u_2" }))
      );
      expect(mine).toEqual(refused);
      expect(none).toEqual(refused);
      expect(api.seen).toEqual([]);
    });
  });

  test("with a wrong input stops before authorize, and the values are in no answer and no log", async () => {
    await withApi(JOBS, async (api) => {
      const { asked, handler, log } = makeRoute(api);
      const { body, status } = await bodyOf(
        await handler(
          post({
            slug: "charge",
            input: { userId: "u_1", cents: "s3cret-text" },
          })
        )
      );
      expect([status, body.error.code]).toEqual([422, "strait.invalid_input"]);
      expect(body.error.message).not.toContain("cents");
      expect(log[0]?.message).toContain("cents");
      expect(JSON.stringify([body, log])).not.toContain("s3cret-text");
      expect([asked, api.seen]).toEqual([[], []]);
    });
  });

  test.each([
    ["text", "text/plain", GOOD, 415],
    ["a form", "application/x-www-form-urlencoded", "slug=charge", 415],
    ["no JSON", "application/json", "{", 400],
    ["no slug", "application/json", { input: {} }, 400],
    ["a list", "application/json", [], 400],
    ["JSON with a charset", "application/json; charset=utf-8", GOOD, 201],
  ])("sent as %s", async (_, type, body, status) => {
    await withApi(JOBS, async (api) => {
      const response = await makeRoute(api).handler(
        post(body, { "content-type": type })
      );
      expect(response.status).toBe(status);
      expect(api.of("trigger-job")).toHaveLength(status === 201 ? 1 : 0);
    });
  });

  test("with a body over the limit is refused, and the rest of it is not read", async () => {
    await withApi(JOBS, async (api) => {
      const { asked, handler } = makeRoute(api, { maxBodyBytes: 1000 });
      const large = post({ ...GOOD, more: "x".repeat(2000) });
      expect((await handler(large)).status).toBe(413);

      let pulled = 0;
      const endless = new Request(HOME, {
        method: "POST",
        headers: { "content-type": "application/json", "x-user": "u_1" },
        body: new ReadableStream<Uint8Array>({
          pull: (controller) => {
            pulled += 1;
            controller.enqueue(new Uint8Array(400).fill(32));
          },
        }),
      });
      expect((await handler(endless)).status).toBe(413);
      expect(pulled).toBeLessThan(10);
      expect([asked, api.seen]).toEqual([[], []]);
    });
  });

  test("that Strait refuses gives no text of Strait", async () => {
    await withApi(
      {
        ...JOBS,
        "trigger-job": () =>
          failure(409, "conflict", { message: `job is off: ${INTERNAL}` }),
      },
      async (api) => {
        const { handler, log } = makeRoute(api);
        const { body, status } = await bodyOf(await handler(post(GOOD)));
        expect([status, body.error.code]).toEqual([502, "service_unavailable"]);
        expect(JSON.stringify(body)).not.toContain(INTERNAL);
        expect(log[0]).toMatchObject({ level: "error", code: "conflict" });
      }
    );
  });

  test("that a job buffers says not to send it again", async () => {
    await withApi(
      {
        ...JOBS,
        "trigger-job": () =>
          answer(201, { idempotency_hit: false, debounced: true }),
      },
      async (api) => {
        const { body, status } = await bodyOf(
          await makeRoute(api).handler(post(GOOD))
        );
        expect([status, body.error.code]).toEqual([
          409,
          "strait.trigger_buffered",
        ]);
      }
    );
  });
});

describe("a request of another site", () => {
  test.each<[string, Readonly<Record<string, string>>, boolean]>([
    ["the page of the route", { "sec-fetch-site": "same-origin" }, true],
    ["another site", { "sec-fetch-site": "cross-site" }, false],
    ["another subdomain", { "sec-fetch-site": "same-site" }, false],
    ["the address bar", { "sec-fetch-site": "none" }, false],
    [
      "another site that names the host in Origin",
      { "sec-fetch-site": "cross-site", origin: "https://app.example.com" },
      false,
    ],
    [
      "an origin of the list",
      { "sec-fetch-site": "same-site", origin: "https://www.example.com" },
      true,
    ],
    ["an older browser at home", { origin: "https://app.example.com" }, true],
    ["an older browser elsewhere", { origin: "https://evil.example" }, false],
    ["a sandboxed frame", { origin: "null" }, false],
    ["a server or a script", {}, true],
  ])("%s", async (_, headers, passes) => {
    await withApi(
      {
        ...JOBS,
        "get-run": () => run("completed", { ...target(), ...PAYLOAD }),
      },
      async (api) => {
        const { asked, handler } = makeRoute(api, {
          origins: ["https://www.example.com"],
        });
        const base = { "x-user": "u_1" };
        const trigger = new Request(HOME, {
          method: "POST",
          headers: { ...base, "content-type": "application/json", ...headers },
          body: JSON.stringify(GOOD),
        });
        const read = new Request(`${HOME}?${new URLSearchParams(CHARGE_RUN)}`, {
          headers: { ...base, ...headers },
        });
        expect((await handler(trigger)).status).toBe(passes ? 201 : 403);
        const second = await handler(read);
        expect(second.status).toBe(passes ? 200 : 403);
        await second.body?.cancel();
        if (!passes) {
          expect([asked, api.seen]).toEqual([[], []]);
        }
      }
    );
  });

  test("other methods, a preflight too, are refused with no CORS header", async () => {
    await withApi({}, async (api) => {
      for (const method of ["OPTIONS", "PUT", "DELETE", "PATCH"]) {
        // biome-ignore lint/performance/noAwaitInLoops: one after another
        const response = await makeRoute(api).handler(
          new Request(HOME, { method })
        );
        expect(response.status).toBe(405);
        expect(response.headers.get("allow")).toBe("GET, POST");
        expect(response.headers.has("access-control-allow-origin")).toBe(false);
      }
    });
  });
});

describe("a read", () => {
  test("gives the run as it is, each change, and the output at the end", async () => {
    let status = "queued";
    await withApi(
      {
        ...JOBS,
        "get-run": () =>
          run(status, {
            ...target(),
            ...PAYLOAD,
            ...(status === "completed" ? { result: { receipt: "r_1" } } : {}),
          }),
        "stream-run": () =>
          stream(async ({ write }) => {
            await write(": hello\n\n");
            await write(
              event({ type: "status_change", status: "running", attempt: 1 })
            );
            await write(event({ type: "log", error: INTERNAL }));
            status = "completed";
            await write(
              event({ type: "status_change", status: "completed", attempt: 1 })
            );
          }),
      },
      async (api) => {
        const { asked, handler } = makeRoute(api);
        const response = await handler(get(CHARGE_RUN));
        expect(response.headers.get("content-type")).toBe("text/event-stream");
        const { events, text } = await eventsOf(response);
        expect(events).toMatchObject([
          { id: "run_1", status: "queued" },
          { id: "run_1", status: "running", attempt: 1 },
          { status: "completed", output: { receipt: "r_1" } },
        ]);
        expect(text).not.toContain(INTERNAL);
        expect(asked).toEqual([{ action: "read", ...GOOD, runId: "run_1" }]);
      }
    );
  });

  test("of another job, of nothing, of a pipeline and of another user are one answer", async () => {
    const answers = async (
      handlers: Readonly<Record<string, Handler>>,
      query = CHARGE_RUN
    ) => {
      let asked: readonly Seen[] = [];
      const given = await new Promise<Awaited<ReturnType<typeof bodyOf>>>(
        (resolve, reject) => {
          withApi({ ...JOBS, ...handlers }, async (api) => {
            const route = makeRoute(api);
            resolve(await bodyOf(await route.handler(get(query))));
            ({ asked } = route);
            expect(api.of("stream-run")).toEqual([]);
          }).catch(reject);
        }
      );
      return { asked, given };
    };
    const missing = await answers({
      "get-run": () => failure(404, "not_found"),
    });
    expect(missing.given).toMatchObject({
      status: 404,
      body: { error: { code: "not_found" } },
    });

    const others = await Promise.all([
      // A run of a job that is not in the list, asked for under the slug of one that is.
      answers({
        "get-run": () =>
          run("running", { ...target("job_payroll"), ...PAYLOAD }),
      }),
      // The same, under its own slug.
      answers(
        {
          "get-run": () =>
            run("running", { ...target("job_payroll"), ...PAYLOAD }),
        },
        { slug: "payroll", run: "run_1" }
      ),
      answers({
        "get-run": () =>
          run("running", {
            ...target("wf_1", "pipeline"),
            kind: "pipeline",
            ...PAYLOAD,
          }),
      }),
      // A run id that is a path.
      answers({}, { slug: "charge", run: ".." }),
      // An input that authorize was not promised.
      answers({
        "get-run": () => run("running", { ...target(), payload: {} }),
      }),
    ]);
    for (const { asked, given } of others) {
      expect(given).toEqual(missing.given);
      expect(asked).toEqual([]);
    }
    const foreign = await answers({
      "get-run": () =>
        run("running", { ...target(), payload: { userId: "u_2", cents: 1 } }),
    });
    expect(foreign.given).toEqual(missing.given);
    expect(foreign.asked).toHaveLength(1);
  });

  test("follows a job that got another slug", async () => {
    let slug = "charge";
    await withApi(
      {
        "get-job": () => answer(200, sample("Job", { id: "job_charge", slug })),
        "get-run": () => run("failed", { ...target(), ...PAYLOAD }),
      },
      async (api) => {
        const { handler } = makeRoute(api);
        const now = Date.now();
        const clock = spyOn(Date, "now");
        try {
          clock.mockReturnValue(now);
          expect((await handler(get(CHARGE_RUN))).status).toBe(200);
          slug = "retired";
          clock.mockReturnValue(now + 61_000);
          expect((await handler(get(CHARGE_RUN))).status).toBe(404);
        } finally {
          clock.mockRestore();
        }
      }
    );
  });

  test("asks for the slug of a job once", async () => {
    await withApi(
      { ...JOBS, "get-run": () => run("failed", { ...target(), ...PAYLOAD }) },
      async (api) => {
        const { handler } = makeRoute(api);
        await eventsOf(await handler(get(CHARGE_RUN)));
        await eventsOf(await handler(get(CHARGE_RUN)));
        expect(api.of("get-job")).toHaveLength(1);
      }
    );
  });

  test("gives authorize an input that is kept in object storage", async () => {
    await withApi(
      {
        ...JOBS,
        "get-run": () =>
          run("canceled", {
            ...target(),
            payload_ref: sample("ValueRef", {}),
          }),
        "download-run-payload": () => raw(200, JSON.stringify(GOOD.input)),
      },
      async (api) => {
        const { asked, handler } = makeRoute(api);
        expect((await eventsOf(await handler(get(CHARGE_RUN)))).events).toEqual(
          [
            expect.objectContaining({
              status: "canceled",
              error: {
                type: "strait.run_failed",
                message: "The run ended canceled.",
              },
            }),
          ]
        );
        expect(asked[0]?.input).toEqual(GOOD.input);
      }
    );
  });

  test.each([
    [
      "a declared error with its data",
      {
        declared_error: {
          type: "card_declined",
          message: "declined",
          data: { last4: "0000" },
        },
      },
      { type: "card_declined", message: "declined", data: { last4: "0000" } },
    ],
    [
      "an error the definition does not declare without its text",
      {
        declared_error: {
          type: "db_down",
          message: INTERNAL,
          data: { host: INTERNAL },
        },
      },
      { type: "strait.run_failed", message: "The run ended failed." },
    ],
    [
      "a crash without its text",
      { error: INTERNAL },
      { type: "strait.run_failed", message: "The run ended failed." },
    ],
  ])("gives %s", async (_, over, error) => {
    await withApi(
      {
        ...JOBS,
        "get-run": () => run("failed", { ...target(), ...PAYLOAD, ...over }),
      },
      async (api) => {
        const { events, text } = await eventsOf(
          await makeRoute(api).handler(get(CHARGE_RUN))
        );
        expect(events).toEqual([expect.objectContaining({ error })]);
        expect(text).not.toContain(INTERNAL);
      }
    );
  });

  test("does not send an output that does not fit the schema, nor print it", async () => {
    await withApi(
      {
        ...JOBS,
        "get-run": () =>
          run("completed", {
            ...target(),
            ...PAYLOAD,
            result: { receipt: 7, note: "s3cret-text" },
          }),
      },
      async (api) => {
        const { handler, log } = makeRoute(api);
        const { events, text } = await eventsOf(await handler(get(CHARGE_RUN)));
        expect(events).toEqual([
          expect.objectContaining({
            error: expect.objectContaining({ type: "strait.invalid_output" }),
          }),
        ]);
        expect(text + JSON.stringify(log)).not.toContain("s3cret-text");
        expect(log).toHaveLength(1);
      }
    );
  });

  test("lets the connection to Strait go when the browser leaves", async () => {
    let left: Promise<void> | undefined;
    await withApi(
      {
        ...JOBS,
        "get-run": () => run("running", { ...target(), ...PAYLOAD }),
        "stream-run": () =>
          stream(({ closed }) => {
            left = closed;
          }),
      },
      async (api) => {
        const response = await makeRoute(api).handler(get(CHARGE_RUN));
        const reader = response.body?.getReader();
        await reader?.read();
        await reader?.cancel();
        await left;
        expect(left).toBeDefined();
      }
    );
  });

  test("ends when the connection to Strait drops, so the browser asks again", async () => {
    await withApi(
      {
        ...JOBS,
        "get-run": () => run("running", { ...target(), ...PAYLOAD }),
        "stream-run": () =>
          stream(async ({ drop, write }) => {
            await write(": hello\n\n");
            drop();
          }),
      },
      async (api) => {
        const { events } = await eventsOf(
          await makeRoute(api).handler(get(CHARGE_RUN))
        );
        expect(events).toMatchObject([{ status: "running" }]);
      }
    );
  });

  test("a run that ends before its stream opens is not missed", async () => {
    await withApi(
      {
        ...JOBS,
        "get-run": (_, count) =>
          run(count === 0 ? "running" : "completed", {
            ...target(),
            ...PAYLOAD,
            result: { receipt: "r_1" },
          }),
        "stream-run": () => failure(410, "gone"),
      },
      async (api) => {
        const { events } = await eventsOf(
          await makeRoute(api).handler(get(CHARGE_RUN))
        );
        expect(events).toMatchObject([
          { status: "completed", output: { receipt: "r_1" } },
        ]);
      }
    );
  });

  test.each([
    [401, "authentication_required", 502],
    [500, "internal_error", 502],
    [429, "rate_limited", 429],
  ])("that Strait answers with %i", async (status, code, expected) => {
    await withApi(
      {
        ...JOBS,
        "get-run": () =>
          failure(status, code, {
            message: INTERNAL,
            headers: { "retry-after": "60" },
          }),
      },
      async (api) => {
        const { handler, log } = makeRoute(api);
        const response = await handler(get(CHARGE_RUN));
        expect(response.headers.get("retry-after")).toBe(
          expected === 429 ? "60" : null
        );
        const given = await bodyOf(response);
        expect(given.status).toBe(expected);
        expect(JSON.stringify(given)).not.toContain(INTERNAL);
        expect(log[0]?.code).toBe(code);
      }
    );
  });

  test("without a run or a slug is refused", async () => {
    await withApi({}, async (api) => {
      const { handler } = makeRoute(api);
      expect((await handler(get({ run: "run_1" }))).status).toBe(400);
      expect((await handler(get({ slug: "charge" }))).status).toBe(400);
    });
  });
});

describe("the text of a run", () => {
  test("is the text of the stream that was asked for, and nothing else of its events", async () => {
    await withApi(
      {
        ...JOBS,
        "get-run": () => run("running", { ...target(), ...PAYLOAD }),
        "stream-run-chunks": () =>
          stream(async ({ end, write }) => {
            await write(
              event({ type: "stream_chunk", chunk: "Hel", run_id: "run_1" })
            );
            await write(
              event({ type: "stream_chunk", chunk: "no", stream_id: "other" })
            );
            await write("data: not json\n\n");
            await write(
              event({
                type: "stream_chunk",
                chunk: "lo",
                stream_id: "default",
                done: true,
              })
            );
            end();
          }),
      },
      async (api) => {
        const { events } = await eventsOf(
          await makeRoute(api).handler(get({ ...CHARGE_RUN, text: "default" }))
        );
        expect(events).toEqual([{ chunk: "Hel" }, { chunk: "lo", done: true }]);
      }
    );
  });

  test("is authorized as the run is, and is nothing once the run has ended", async () => {
    let status = "running";
    await withApi(
      {
        ...JOBS,
        "get-run": () => run(status, { ...target(), ...PAYLOAD }),
        "stream-run-chunks": () => failure(410, "gone"),
      },
      async (api) => {
        const { handler } = makeRoute(api);
        const text = { ...CHARGE_RUN, text: "default" };
        expect((await handler(get(text, { "x-user": "u_2" }))).status).toBe(
          404
        );
        expect(api.of("stream-run-chunks")).toEqual([]);
        // It ended after the read.
        expect((await handler(get(text))).status).toBe(204);
        status = "completed";
        expect((await handler(get(text))).status).toBe(204);
        expect(api.of("stream-run-chunks")).toHaveLength(1);
      }
    );
  });
});

describe("the options", () => {
  const good = { allow: [charge], authorize: () => true, apiKey: API_KEY };
  test.each<[string, object, string]>([
    ["no list", { allow: undefined }, "allow"],
    ["an empty list", { allow: [] }, "allow"],
    ["a slug", { allow: ["charge"] }, "allow"],
    ["two of one slug", { allow: [charge, charge] }, "allow"],
    [
      "a workflow without an input schema",
      { allow: [defineWorkflow({ slug: "free" }, async () => null)] },
      "allow",
    ],
    ["no authorize", { authorize: undefined }, "authorize"],
    ["authorize that is no function", { authorize: true }, "authorize"],
    ["no limit", { maxBodyBytes: Number.POSITIVE_INFINITY }, "maxBodyBytes"],
    ["a wildcard", { origins: ["*"] }, "origins"],
    ["an origin with a path", { origins: ["https://a.example/x"] }, "origins"],
    ["one origin as a text", { origins: "https://a.example" }, "origins"],
    ["an empty key", { apiKey: "" }, "apiKey"],
  ])("are refused with %s", (_, over, field) => {
    expect(() => createBrowserRoute({ ...good, ...over } as never)).toThrow(
      expect.objectContaining({ code: "strait.invalid_config", field })
    );
  });

  test("are refused when there are none", () => {
    expect(() => createBrowserRoute(undefined as never)).toThrow(
      expect.objectContaining({ field: "allow" })
    );
  });
});

test("the API key is in the calls to Strait, and in no answer and no log", async () => {
  await withApi(
    {
      ...JOBS,
      "get-run": () =>
        failure(500, "internal_error", { message: `bad key ${API_KEY}` }),
    },
    async (api) => {
      const { handler, log } = makeRoute(api, {
        authorize: () => {
          throw new Error(`the key is ${API_KEY}`);
        },
      });
      const answers = [
        await (await handler(post(GOOD))).text(),
        await (await handler(get(CHARGE_RUN))).text(),
      ];
      expect(log).toHaveLength(2);
      expect(JSON.stringify([answers, log])).not.toContain(API_KEY);
      expect(api.seen.map(({ headers }) => headers.authorization)).toContain(
        `Bearer ${API_KEY}`
      );
    }
  );
});

test("a definition that is not in the list has no type in authorize", () => {
  createBrowserRoute({
    allow: [charge, order],
    apiKey: API_KEY,
    authorize: (call) => {
      if (call.slug === "charge") {
        return call.input.cents > 0;
      }
      // @ts-expect-error: the input of a workflow is not the one of the job
      return call.input.cents === undefined;
    },
  });
  expect(secretJob.slug).toBe("payroll");
});
