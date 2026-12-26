/**
 * One call of the REST client over real HTTP, in both flavors, against a local API whose answers are checked with
 * `contracts/openapi.json`: what is sent, what is retried and with which key, timeouts, aborts and errors.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { CryptoHasher, deepEquals, sleep } from "bun";
import { Effect, Fiber, Option } from "effect";
import { TestClock } from "effect/testing";
import { operations } from "../../src/client/_generated/operations";
import { retryAfterMs } from "../../src/client/http";
import { JobId, RunId } from "../../src/client/ids";
import type { ContractApi, Handler } from "../support/contract-api";
import {
  answer,
  answerProblems,
  drop,
  failure,
  hang,
  ROUTES,
  raw,
  run,
  startContractApi,
} from "../support/contract-api";
import { problemsOf, sample, sampleOf } from "../support/contract-schema";
import type { Options, TestClient } from "./flavors";
import { API_KEY, FLAVORS, rejection } from "./flavors";

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const RUN = { path: { run_id: RunId("run_1") } };
const TRIGGER = {
  path: { job_id: JobId("job_1") },
  body: { payload: { order: 1 } },
};
/** A stored value that is no text: reading it as text would change it. */
const STORED = new Uint8Array([0, 255, 254, 195, 40]);
const triggered = answer(
  201,
  sample("TriggeredJob", { id: "run_1", status: "queued" })
);

const open: ContractApi[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((api) => api.close()));
});

const start = async (handlers: Readonly<Record<string, Handler>>) => {
  const api = await startContractApi(handlers);
  open.push(api);
  return api;
};

describe("the test API", () => {
  test("refuses an answer that is not in the contract", () => {
    const route = ROUTES.find((each) => each.id === "get-run");
    if (route === undefined) {
      throw new Error("the contract has no get-run");
    }
    const good = sample("Run", { status: "queued" });
    expect(answerProblems(route, 200, good)).toEqual([]);
    expect(
      answerProblems(route, 200, { ...good, status: "done" })
    ).toHaveLength(1);
    expect(answerProblems(route, 200, { ...good, extra: 1 })).toEqual([
      "get-run 200 answer $.extra: is not in the contract",
    ]);
    expect(answerProblems(route, 200, { ...good, id: undefined })).toEqual([
      "get-run 200 answer $.id: is required",
    ]);
    expect(answerProblems(route, 418, good)).toEqual([
      "get-run never answers 418",
    ]);
  });

  test("a wrong answer or request makes close() throw", async () => {
    const api = await startContractApi({
      "get-run": () => answer(200, { id: "run_1" }),
    });
    await fetch(`${api.url}/v2/runs/run_1?made_up=1`);
    await fetch(`${api.url}/v2/nothing`);
    const error = await rejection(api.close());
    expect(error.message).toContain("get-run takes no query parameter made_up");
    expect(error.message).toContain("$.status: is required");
    expect(error.message).toContain("no operation for GET /v2/nothing");
  });
});

for (const [flavor, make] of FLAVORS) {
  const client = (api: ContractApi, options: Partial<Options> = {}) =>
    make({ apiUrl: api.url, ...options });

  describe(`one call of the ${flavor} client`, () => {
    test("sends the key, the headers of the client and the body, and gives the decoded answer", async () => {
      const api = await start({ "trigger-job": () => triggered });
      const given = await client(api, {
        apiUrl: `${api.url}//`,
        headers: { "x-team": "billing" },
      }).jobs.trigger({
        path: { job_id: JobId("job 1/é") },
        body: { payload: { order: 1 } },
      });
      expect(given).toEqual({
        id: RunId("run_1"),
        status: "queued",
        idempotency_hit: false,
      });
      const [seen] = api.seen;
      expect(seen?.path).toEqual({ job_id: "job 1/é" });
      expect(seen?.body).toEqual({ payload: { order: 1 } });
      expect(seen?.headers.authorization).toBe(`Bearer ${API_KEY}`);
      expect(seen?.headers["x-team"]).toBe("billing");
      expect(seen?.headers.accept).toBe("application/json");
    });

    test("sends each query value as text, a list as one parameter for each value, and leaves out what is not set", async () => {
      const api = await start({
        "list-runs": () => answer(200, { data: [], has_more: false }),
      });
      await client(api).runs.list({
        query: {
          limit: "5",
          top_level: true,
          status: undefined,
          statuses: ["failed", "expired"],
          tag_key: "a&b",
        },
      });
      expect(api.seen[0]?.search).toBe(
        "?top_level=true&statuses=failed&statuses=expired&tag_key=a%26b&limit=5"
      );
    });

    test("makes an idempotency key for a trigger, and sends the caller's own when there is one", async () => {
      const api = await start({ "trigger-job": () => triggered });
      const { jobs } = client(api);
      await jobs.trigger(TRIGGER);
      await jobs.trigger(TRIGGER);
      await jobs.trigger({
        ...TRIGGER,
        headers: { "Idempotency-Key": "mine" },
      });
      await jobs.trigger({
        ...TRIGGER,
        headers: { "X-Idempotency-Key": "older" },
      });
      const keys = api.seen.map((seen) => seen.headers["idempotency-key"]);
      expect(keys[0]).toMatch(UUID);
      expect(keys[1]).toMatch(UUID);
      expect(keys[1]).not.toBe(keys[0]);
      expect(keys.slice(2)).toEqual(["mine", "older"]);
    });

    test("refuses a blank key before it sends anything", async () => {
      const api = await start({});
      const strait = client(api);
      const { path } = TRIGGER;
      const flow = { workflow_id: "wf_1" };
      for (const blank of ["", " \t"]) {
        const calls = [
          [
            "headers.Idempotency-Key",
            "jobs",
            "trigger",
            { ...TRIGGER, headers: { "Idempotency-Key": blank } },
          ],
          [
            "headers.X-Idempotency-Key",
            "jobs",
            "trigger",
            { ...TRIGGER, headers: { "X-Idempotency-Key": blank } },
          ],
          [
            "body.items.1.idempotency_key",
            "jobs",
            "bulkTrigger",
            {
              path,
              body: {
                items: [{ idempotency_key: "k" }, { idempotency_key: blank }],
              },
            },
          ],
          [
            "body.idempotency_key",
            "workflows",
            "trigger",
            { path: flow, body: { idempotency_key: blank } },
          ],
          [
            "body.dedupe_key",
            "events",
            "send",
            { body: { key: "paid", dedupe_key: blank } },
          ],
        ] as const;
        for (const [field, domain, method, input] of calls) {
          expect(
            // biome-ignore lint/performance/noAwaitInLoops: one call after the other
            await rejection(strait.any(domain, method)(input))
          ).toMatchObject({ code: "strait.invalid_input", field });
        }
      }
      expect(api.seen).toEqual([]);
    });

    test("sends no idempotency key to an operation that takes none", async () => {
      const api = await start({ "get-run": () => run("queued") });
      await client(api).runs.get(RUN);
      expect(api.seen[0]?.headers["idempotency-key"]).toBeUndefined();
    });

    test("refuses a wrong input before it sends anything", async () => {
      const api = await start({});
      const strait = client(api);
      expect(
        await rejection(strait.runs.get({ path: { run_id: RunId("") } }))
      ).toMatchObject({ code: "strait.invalid_input", field: "path.run_id" });
      expect(
        await rejection(
          strait.runs.list({ query: { limit: 5 as unknown as string } })
        )
      ).toMatchObject({ code: "strait.invalid_input", field: "query" });
      expect(
        await rejection(
          strait.jobs.trigger({
            path: TRIGGER.path,
            body: { priority: "high" } as never,
          })
        )
      ).toMatchObject({ code: "strait.invalid_input", field: "body" });
      expect(api.seen).toEqual([]);
    });
  });

  describe(`retries of the ${flavor} client`, () => {
    test("a 503 and a dropped connection are retried for a GET", async () => {
      const api = await start({
        "get-run": (_, count) =>
          [failure(503, "service_unavailable"), drop][count] ?? run("queued"),
      });
      const given = await client(api).runs.get(RUN);
      expect(given.status).toBe("queued");
      expect(api.seen).toHaveLength(3);
    });

    test("a trigger is retried with the same key and the same body", async () => {
      const api = await start({
        "trigger-job": (_, count) =>
          [drop, failure(503, "service_unavailable")][count] ?? triggered,
      });
      await client(api).jobs.trigger(TRIGGER);
      expect(api.seen).toHaveLength(3);
      expect(
        new Set(api.seen.map((seen) => seen.headers["idempotency-key"])).size
      ).toBe(1);
      expect(api.seen.map((seen) => seen.body)).toEqual([
        TRIGGER.body,
        TRIGGER.body,
        TRIGGER.body,
      ]);
    });

    test("a PATCH without a key is not sent again after a 503 or a dropped connection", async () => {
      for (const given of [failure(503, "service_unavailable"), drop]) {
        // biome-ignore lint/performance/noAwaitInLoops: one server after the other
        const api = await start({ "update-run": () => given });
        await rejection(client(api).runs.update({ ...RUN, body: {} }));
        expect(api.seen).toHaveLength(1);
      }
    });

    test("a 429 is retried for every method, since the server did not act on it", async () => {
      const api = await start({
        "update-run": (_, count) =>
          count === 0
            ? failure(429, "rate_limited", { headers: { "retry-after": "0" } })
            : run("queued"),
      });
      await client(api).runs.update({ ...RUN, body: {} });
      expect(api.seen).toHaveLength(2);
    });

    test("a 500, a 502 and a 504 are retried for a read and for a write with a key", async () => {
      for (const status of [500, 502, 504]) {
        const bad = raw(status, "<html>no</html>");
        // biome-ignore lint/performance/noAwaitInLoops: one server after the other
        const api = await start({
          "get-run": (_, count) => (count === 0 ? bad : run("queued")),
          "trigger-job": (_, count) => (count === 0 ? bad : triggered),
        });
        await client(api).runs.get(RUN);
        await client(api).jobs.trigger(TRIGGER);
        expect(api.of("get-run")).toHaveLength(2);
        const keys = api
          .of("trigger-job")
          .map(({ headers }) => headers["idempotency-key"]);
        expect(keys).toHaveLength(2);
        expect(keys[0]).toBe(keys[1] as string);
      }
    });

    test("no write without a key is sent again when it may have been done", async () => {
      const writes = [
        ["update-run", (c: TestClient) => c.runs.update({ ...RUN, body: {} })],
        [
          "delete-job",
          (c: TestClient) => c.any("jobs", "delete")({ path: TRIGGER.path }),
        ],
        [
          "bulk-trigger-job",
          (c: TestClient) =>
            c.jobs.bulkTrigger({
              path: TRIGGER.path,
              body: { items: [{ idempotency_key: "k" }, {}] },
            }),
        ],
      ] as const;
      const answers = [
        ...[500, 502, 503, 504].map((status) => raw(status, "no")),
        drop,
      ];
      for (const [operation, write] of writes) {
        for (const given of answers) {
          // biome-ignore lint/performance/noAwaitInLoops: one server after the other
          const api = await start({ [operation]: () => given });
          const error = await rejection(write(client(api)));
          expect(api.seen).toHaveLength(1);
          expect(error.message).not.toContain("sent the request");
          expect(error.message).not.toContain("retried");
        }
      }
    });

    test("the error says how often the request was sent, only when it was more than once", async () => {
      const api = await start({ "get-run": () => drop });
      const message = async (maxRetries: number) =>
        (
          await rejection(
            client(api, { retry: { maxRetries, maxDelay: 1 } }).runs.get(RUN)
          )
        ).message;
      expect(await message(2)).toContain("The SDK sent the request 3 times.");
      const once = await message(0);
      expect(once).not.toContain("sent the request");
      expect(once).not.toContain("retried");
    });

    test("[busy-key] a key whose first request is still at work is waited for, and gives its answer", async () => {
      const busy =
        "a request with this idempotency key is currently being processed";
      const api = await start({
        "trigger-job": (_, count) =>
          count < 2
            ? failure(409, "conflict", { message: busy })
            : answer(201, sample("TriggeredJob", { id: "run_1" })),
      });
      const done = await client(api, { retry: {} }).jobs.trigger(TRIGGER);
      expect(done.id).toBe(RunId("run_1"));
      const at = api.seen.map((call) => call.at);
      expect(at).toHaveLength(3);
      expect((at[1] ?? 0) - (at[0] ?? 0)).toBeGreaterThanOrEqual(490);
      expect((at[2] ?? 0) - (at[1] ?? 0)).toBeGreaterThanOrEqual(990);
      expect(
        new Set(api.seen.map((call) => call.headers["idempotency-key"])).size
      ).toBe(1);
    });

    test("any other conflict is not waited for", async () => {
      const api = await start({
        "trigger-job": () => failure(409, "conflict"),
      });
      const error = await rejection(client(api).jobs.trigger(TRIGGER));
      expect(error).toMatchObject({ code: "conflict", status: 409 });
      expect(api.seen).toHaveLength(1);
    });

    test("a client error is not retried", async () => {
      for (const [status, code] of [
        [400, "bad_request"],
        [404, "not_found"],
      ] as const) {
        // biome-ignore lint/performance/noAwaitInLoops: one server after the other
        const api = await start({ "get-run": () => failure(status, code) });
        expect(await rejection(client(api).runs.get(RUN))).toMatchObject({
          code,
          status,
        });
        expect(api.seen).toHaveLength(1);
      }
    });

    test("retry.maxRetries counts the retries after the first request, and 0 turns them off", async () => {
      const api = await start({
        "get-run": () => failure(503, "service_unavailable"),
      });
      for (const [maxRetries, requests] of [
        [undefined, 4],
        [2, 3],
        [0, 1],
      ] as const) {
        const before = api.seen.length;
        // biome-ignore lint/performance/noAwaitInLoops: one client after the other
        const error = await rejection(
          client(api, {
            retry: {
              maxDelay: 1,
              ...(maxRetries === undefined ? {} : { maxRetries }),
            },
          }).runs.get(RUN)
        );
        expect(error).toMatchObject({
          code: "service_unavailable",
          status: 503,
        });
        expect(api.seen.length - before).toBe(requests);
      }
    });

    test("waits the Retry-After of the server, and does not wait one over maxDelay", async () => {
      const api = await start({
        "get-run": (_, count) =>
          count === 1
            ? run("queued")
            : failure(429, "rate_limited", { headers: { "retry-after": "1" } }),
      });
      await client(api, { retry: { maxDelay: 1000 } }).runs.get(RUN);
      const [first, second] = api.seen;
      expect((second?.at ?? 0) - (first?.at ?? 0)).toBeGreaterThanOrEqual(990);

      const error = await rejection(
        client(api, { retry: { maxDelay: 999 } }).runs.get(RUN)
      );
      expect(error).toMatchObject({ code: "rate_limited", retryAfterMs: 1000 });
      expect(api.seen).toHaveLength(3);
    });
  });

  describe(`timeouts and aborts of the ${flavor} client`, () => {
    test("a server that does not answer gives strait.timeout, once per attempt, and the connection is let go", async () => {
      const api = await start({ "get-run": () => hang() });
      const started = performance.now();
      const error = await rejection(
        client(api, {
          timeout: 60,
          retry: { maxRetries: 1, maxDelay: 1 },
        }).runs.get(RUN)
      );
      expect(error.code).toBe("strait.timeout");
      expect(error.message).toContain("get-run got no answer within 60 ms");
      expect(api.seen).toHaveLength(2);
      expect(performance.now() - started).toBeLessThan(1000);
    });

    test("a PATCH that timed out is not sent again: the server may have acted on it", async () => {
      const api = await start({ "update-run": () => hang() });
      const error = await rejection(
        client(api, { timeout: 40 }).runs.update({ ...RUN, body: {} })
      );
      expect(error.code).toBe("strait.timeout");
      expect(api.seen).toHaveLength(1);
    });
  });

  describe(`errors of the ${flavor} client`, () => {
    test("keeps the code, details and request id of the server, and says the fix and the page", async () => {
      const api = await start({
        "trigger-job": () =>
          failure(422, "validation_failed", {
            message: "the payload is wrong",
            details: ["payload.order: must be a string"],
          }),
      });
      const error = await rejection(client(api).jobs.trigger(TRIGGER));
      expect(error).toMatchObject({
        code: "validation_failed",
        status: 422,
        details: ["payload.order: must be a string"],
        requestId: "req_1",
      });
      expect(error.message).toBe(
        "the payload is wrong. Fix the field named in `field` and `details`. See https://docs.strait.dev/errors/validation_failed"
      );
    });

    test("an error page of a proxy gives strait.http_status with the status", async () => {
      const api = await start({
        "get-run": () =>
          raw(502, "<html>Bad gateway</html>", { "content-type": "text/html" }),
      });
      const error = await rejection(client(api).runs.get(RUN));
      expect(error).toMatchObject({ code: "strait.http_status", status: 502 });
      expect(error.message).toContain("get-run answered 502");
      expect(api.seen).toHaveLength(4);
    });

    test("an answer that breaks the contract gives strait.decode, and is not asked for again", async () => {
      for (const body of ["not json", '{"id":"run_1"}']) {
        // biome-ignore lint/performance/noAwaitInLoops: one server after the other
        const api = await start({ "get-run": () => raw(200, body) });
        const error = await rejection(client(api).runs.get(RUN));
        expect(error).toMatchObject({ code: "strait.decode", status: 200 });
        expect(api.seen).toHaveLength(1);
      }
    });

    test("no error of a call names the API key", async () => {
      const api = await start({
        "get-run": (_, count) =>
          [failure(401, "authentication_required"), drop, raw(200, "{}")][
            count
          ] ?? hang(),
      });
      const strait = client(api, { timeout: 40, retry: { maxRetries: 0 } });
      for (const _ of [1, 2, 3, 4]) {
        // biome-ignore lint/performance/noAwaitInLoops: one failure after the other
        const error = await rejection(strait.runs.get(RUN));
        expect(`${String(error)}${JSON.stringify(error)}`).not.toContain(
          API_KEY
        );
      }
    });

    test("options that are not valid are refused at once, with the field and without the key", () => {
      for (const [options, field] of [
        [{ apiUrl: "http://api.example.com" }, "apiUrl"],
        [{ apiUrl: "http://a.dev", allowHttp: false }, "apiUrl"],
        [{ apiUrl: "ftp://a.dev", allowHttp: true }, "apiUrl"],
        [{ apiUrl: "api.example.com" }, "apiUrl"],
        [{ apiUrl: "https://a.dev", apiKey: "  " }, "apiKey"],
        [{ apiUrl: "https://a.dev", timeout: 0 }, "timeout"],
        [{ apiUrl: "https://a.dev", retry: { maxRetries: -1 } }, "retry"],
      ] as const) {
        let thrown: unknown;
        try {
          make(options);
        } catch (error) {
          thrown = error;
        }
        expect(thrown).toMatchObject({ code: "strait.invalid_config", field });
        expect(String(thrown)).not.toContain(API_KEY);
      }
    });
  });

  describe(`an export (${flavor})`, () => {
    const exported = async (type: string, body: string) => {
      const api = await start({
        "export-runs": () => raw(200, body, { "content-type": type }),
      });
      return client(api, { retry: { maxRetries: 0 } }).any(
        "export",
        "runs"
      )({});
    };

    test("gives the text of a CSV or an NDJSON, also when it is empty", async () => {
      expect(await exported("text/csv", "id,status\nrun_1,completed\n")).toBe(
        "id,status\nrun_1,completed\n"
      );
      expect(await exported("text/csv; charset=utf-8", "")).toBe("");
      expect(
        await exported(
          "application/x-ndjson",
          '{"id":"run_1"}\n{"id":"run_2"}\n'
        )
      ).toBe('{"id":"run_1"}\n{"id":"run_2"}\n');
    });

    test("gives the value of a JSON, and refuses text of another type", async () => {
      expect(await exported("application/json", '[{"id":"run_1"}]')).toEqual([
        { id: "run_1" },
      ]);
      expect(
        await rejection(exported("text/html", "<h1>Sign in</h1>"))
      ).toMatchObject({ code: "strait.decode", status: 200 });
    });
  });

  test(`an operation that answers an object does not take a CSV for it (${flavor})`, async () => {
    const api = await start({
      "get-run": () => raw(200, "id\nrun_1\n", { "content-type": "text/csv" }),
    });
    expect(
      await rejection(
        client(api, { retry: { maxRetries: 0 } }).any("runs", "get")(RUN)
      )
    ).toMatchObject({ code: "strait.decode" });
  });

  describe(`a download (${flavor})`, () => {
    const download = async (
      body: string | Uint8Array,
      headers?: Readonly<Record<string, string>>
    ) => {
      const api = await start({
        "download-run-payload": () => raw(200, body, headers),
      });
      return client(api, { retry: { maxRetries: 0 } }).any(
        "runs",
        "downloadPayload"
      )(RUN);
    };

    test("[client-download-bytes] gives the bytes that were stored, also when they are empty or no text", async () => {
      expect(await download(STORED)).toEqual(STORED);
      expect(await download(new Uint8Array())).toEqual(new Uint8Array());
      expect(await download('{"order":1}')).toEqual(
        new TextEncoder().encode('{"order":1}')
      );
    });

    test("is checked with the hash the server sends", async () => {
      const hash = new CryptoHasher("sha256").update(STORED).digest("hex");
      expect(await download(STORED, { "strait-value-sha256": hash })).toEqual(
        STORED
      );
      const error = await rejection(
        download(STORED, { "strait-value-sha256": "0".repeat(64) })
      );
      expect(error).toMatchObject({ code: "strait.transport", status: 200 });
      expect(error.message).toContain("is not what was stored");
    });
  });

  test(`every operation of the contract goes to its own method and path and decodes its answer (${flavor})`, async () => {
    const table = Object.values(operations).filter((each) => !each.stream);
    const success = (id: string) => {
      const route = ROUTES.find((each) => each.id === id);
      const [status, response] =
        Object.entries(route?.responses ?? {}).find(([code]) =>
          code.startsWith("2")
        ) ?? [];
      return {
        route,
        status: Number(status),
        // An answer with JSON next to CSV is JSON when no format is asked for.
        text: response?.schema === undefined ? response?.text : undefined,
        body:
          response?.schema === undefined
            ? response?.text && "id\nrun_1\n"
            : sampleOf(response.schema),
      };
    };
    const api = await start(
      Object.fromEntries(
        table.map((each) => {
          const { status, body, text } = success(each.id);
          return [
            each.id,
            () => {
              if (each.responseKind === "bytes") {
                return raw(status, STORED);
              }
              return text === undefined
                ? answer(status, body)
                : raw(status, String(body), { "content-type": text });
            },
          ];
        })
      )
    );
    const strait = client(api, { retry: { maxRetries: 0 } });
    const wrong: string[] = [];
    const check = async (each: (typeof table)[number]) => {
      const { route, body } = success(each.id);
      const path = Object.fromEntries(
        (route?.names ?? []).map((name) => [name, `${name}-1`])
      );
      const sent =
        each.bodyKind === "bytes"
          ? new Uint8Array([1, 2, 3])
          : route?.bodySchema && sampleOf(route.bodySchema);
      try {
        const given = await strait.any(
          each.domain,
          each.name
        )({ path, body: sent });
        const [seen] = api.of(each.id);
        if (!deepEquals(seen?.path, path)) {
          wrong.push(`${each.id}: path ${JSON.stringify(seen?.path)}`);
        }
        if (sent !== undefined && seen?.bytes.length === 0) {
          wrong.push(`${each.id}: the body was not sent`);
        }
        const wanted = each.responseKind === "bytes" ? STORED : body;
        if (!deepEquals(given, wanted)) {
          wrong.push(`${each.id}: gave ${JSON.stringify(given)}`);
        }
      } catch (error) {
        wrong.push(`${each.id}: ${String(error).slice(0, 300)}`);
      }
    };
    for (let at = 0; at < table.length; at += 16) {
      // biome-ignore lint/performance/noAwaitInLoops: a few at a time, so the server keeps up
      await Promise.all(table.slice(at, at + 16).map(check));
    }
    expect(wrong).toEqual([]);
    expect(api.seen).toHaveLength(table.length);
  });
}

describe("the Effect client only", () => {
  test("interrupting a call closes its connection", async () => {
    let closed: () => void = () => undefined;
    const gone = new Promise<void>((resolve) => {
      closed = resolve;
    });
    const api = await start({ "get-run": () => hang() });
    const { FetchHttpClient } = await import("effect/http");
    const { makeClient } = await import("../../src/client/client");
    const { SecureRandom } = await import("effect/crypto");
    const program = Effect.gen(function* () {
      const strait = yield* makeClient({ apiUrl: api.url, apiKey: "k" });
      const fiber = yield* Effect.forkChild(strait.runs.get(RUN));
      yield* Effect.promise(() => sleep(50));
      yield* Fiber.interrupt(fiber);
    }).pipe(
      Effect.provideService(FetchHttpClient.Fetch, ((
        input: URL,
        init: RequestInit
      ) => {
        init.signal?.addEventListener("abort", () => closed());
        return fetch(input, init);
      }) as typeof fetch),
      Effect.provide([FetchHttpClient.layer, SecureRandom.layerWebCrypto])
    );
    await Effect.runPromise(program);
    await gone;
    expect(api.seen).toHaveLength(1);
  });
});

describe("the Retry-After header", () => {
  test("is seconds or a date; anything else is no wait", async () => {
    const read = (header: string | undefined) =>
      Effect.runPromise(
        Effect.gen(function* () {
          yield* TestClock.setTime(Date.parse("2026-01-01T00:00:00Z"));
          return Option.getOrUndefined(yield* retryAfterMs(header));
        }).pipe(Effect.provide(TestClock.layer()))
      );
    expect(await read("2")).toBe(2000);
    expect(await read("0.0015")).toBe(2);
    expect(await read("Thu, 01 Jan 2026 00:00:30 GMT")).toBe(30_000);
    expect(await read("Wed, 31 Dec 2025 23:59:00 GMT")).toBe(0);
    for (const nothing of [undefined, "", " ", "soon"]) {
      // biome-ignore lint/performance/noAwaitInLoops: a short list
      expect(await read(nothing)).toBeUndefined();
    }
  });
});

describe("the check of a value against the contract", () => {
  test("a sample fits every schema of the contract, and an unknown keyword is refused", async () => {
    const { default: spec } = await import("../../contracts/openapi.json");
    const wrong = Object.keys(spec.components.schemas).flatMap((name) =>
      problemsOf(sample(name), { $ref: `#/components/schemas/${name}` })
    );
    expect(wrong).toEqual([]);
    expect(() => problemsOf("a", { type: "string", pattern: "b" })).toThrow(
      "does not know the keyword pattern"
    );
  });
});
