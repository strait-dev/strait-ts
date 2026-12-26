/**
 * The composed functions of the client, `triggerAndWait`, `waitForRun`, `paginate` and `subscribe`, over real HTTP in
 * both flavors, against a local API whose answers are checked with `contracts/openapi.json`.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { sleep } from "bun";
import { Clock, Effect, Fiber, Stream } from "effect";
import { SecureRandom } from "effect/crypto";
import { HttpClient, HttpClientResponse } from "effect/http";
import { TestClock } from "effect/testing";
import spec from "../../contracts/openapi.json";
import { makeClient } from "../../src/client/client";
import { JobId, RunId } from "../../src/client/ids";
import { createClient } from "../../src/client/promise";
import { ENDED_RUN_STATUSES } from "../../src/client/status";
import type { ContractApi, Handler } from "../support/contract-api";
import {
  answer,
  drop,
  event,
  failure,
  hang,
  raw,
  run,
  startContractApi,
  statusEvent,
  stream,
} from "../support/contract-api";
import { sample, sampleOf } from "../support/contract-schema";
import { API_KEY, collect, FLAVORS, rejection } from "./flavors";

const RUN_ID = RunId("run_1");
const TRIGGER = { path: { job_id: JobId("job_1") }, body: { payload: 1 } };
const FAST = { pollInterval: 5 };

const triggered = (over: Readonly<Record<string, unknown>> = {}) =>
  answer(
    201,
    sample("TriggeredJob", { id: "run_1", status: "queued", ...over })
  );

const page = (ids: readonly string[], more: Record<string, unknown> = {}) => {
  const { items } = spec.components.schemas.PageRunSummary.properties.data;
  const each = sampleOf(items) as Record<string, unknown>;
  return answer(200, {
    data: ids.map((id) => ({ ...each, id })),
    has_more: false,
    ...more,
  });
};

const open: ContractApi[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((api) => api.close()));
});

const start = async (handlers: Readonly<Record<string, Handler>>) => {
  const api = await startContractApi(handlers);
  open.push(api);
  return api;
};

for (const [flavor, make] of FLAVORS) {
  describe(`waitForRun (${flavor})`, () => {
    test("reads the run until it has ended, and gives the ended run", async () => {
      const api = await start({
        "get-run": (_, count) =>
          [run("queued"), run("running")][count] ??
          run("completed", { result: { n: 1 } }),
      });
      const ended = await make({ apiUrl: api.url }).waitForRun(RUN_ID, FAST);
      expect(ended).toMatchObject({ status: "completed", result: { n: 1 } });
      expect(api.of("get-run")).toHaveLength(3);
    });

    test("every ended status ends the wait, and a failed run is given, not thrown", async () => {
      const api = await start({
        "get-run": (call) => run(call.path.run_id ?? ""),
      });
      const strait = make({ apiUrl: api.url });
      const given = await Promise.all(
        ENDED_RUN_STATUSES.map((each) => strait.waitForRun(RunId(each), FAST))
      );
      expect(given.map((each) => each.status)).toEqual([...ENDED_RUN_STATUSES]);
    });

    test("waits pollInterval between two reads", async () => {
      const api = await start({
        "get-run": (_, count) => run(count === 0 ? "queued" : "completed"),
      });
      await make({ apiUrl: api.url }).waitForRun(RUN_ID, { pollInterval: 80 });
      const [first, second] = api.seen;
      expect((second?.at ?? 0) - (first?.at ?? 0)).toBeGreaterThanOrEqual(75);
    });

    test("gives strait.timeout with the run and its status when the run does not end in time", async () => {
      const api = await start({ "get-run": () => run("waiting") });
      const error = await rejection(
        make({ apiUrl: api.url }).waitForRun(RUN_ID, {
          pollInterval: 20,
          timeout: 50,
        })
      );
      expect(error.code).toBe("strait.timeout");
      expect(error.message).toContain(
        "Run run_1 did not end within 50 ms (it is waiting)"
      );
    });

    test("waits no longer than the time that is left, and reads once more at the timeout", async () => {
      const api = await start({
        "get-run": (_, count) => run(count === 0 ? "running" : "completed"),
      });
      const started = performance.now();
      const ended = await make({ apiUrl: api.url }).waitForRun(RUN_ID, {
        pollInterval: "10s",
        timeout: 80,
      });
      expect(ended.status).toBe("completed");
      expect(performance.now() - started).toBeGreaterThanOrEqual(75);
      expect(api.seen).toHaveLength(2);
    });

    test("a 502 in the middle does not end the wait", async () => {
      const api = await start({
        "get-run": (_, count) =>
          [run("running"), raw(502, "<html>Bad gateway</html>")][count] ??
          run("completed"),
      });
      const ended = await make({ apiUrl: api.url }).waitForRun(RUN_ID, FAST);
      expect(ended.status).toBe("completed");
      expect(api.seen).toHaveLength(3);
    });

    test("an error of the API ends the wait", async () => {
      const api = await start({ "get-run": () => failure(404, "not_found") });
      const error = await rejection(
        make({ apiUrl: api.url }).waitForRun(RUN_ID, FAST)
      );
      expect(error.code).toBe("not_found");
    });
  });

  describe(`triggerAndWait (${flavor})`, () => {
    test("triggers once and waits for the run it started", async () => {
      const api = await start({
        "trigger-job": () => triggered(),
        "get-run": (_, count) =>
          count === 0 ? run("running") : run("completed", { result: "done" }),
      });
      const ended = await make({ apiUrl: api.url }).triggerAndWait(
        TRIGGER,
        FAST
      );
      expect(ended).toMatchObject({ status: "completed", result: "done" });
      expect(api.seen.map((seen) => seen.operation)).toEqual([
        "trigger-job",
        "get-run",
        "get-run",
      ]);
      expect(api.of("get-run")[0]?.path.run_id).toBe("run_1");
      expect(api.of("trigger-job")[0]?.body).toEqual({ payload: 1 });
    });

    test("a trigger that is held has no run: it says so and reads nothing", async () => {
      for (const id of [undefined, ""]) {
        // biome-ignore lint/performance/noAwaitInLoops: one server after the other
        const api = await start({
          "trigger-job": () =>
            triggered({ id, status: "debounced", debounced: true }),
        });
        const error = await rejection(
          make({ apiUrl: api.url }).triggerAndWait(TRIGGER, FAST)
        );
        expect(error).toMatchObject({
          code: "strait.invalid_input",
          field: "body",
        });
        expect(error.message).toContain("job_1 is held (debounced)");
        expect(api.seen).toHaveLength(1);
      }
    });

    test("a trigger that is refused waits for nothing", async () => {
      const api = await start({
        "trigger-job": () => failure(409, "conflict"),
      });
      const error = await rejection(
        make({ apiUrl: api.url }).triggerAndWait(TRIGGER, FAST)
      );
      expect(error.code).toBe("conflict");
      expect(api.seen).toHaveLength(1);
    });
  });

  describe(`paginate (${flavor})`, () => {
    test("gives every item in order, and asks each page with the cursor of the last and the caller's query", async () => {
      const api = await start({
        "list-runs": ({ query }) =>
          ({
            c2: page(["r3"], { has_more: true, next_cursor: "c3" }),
            c3: page(["r4"]),
          })[query.cursor ?? ""] ??
          page(["r1", "r2"], { has_more: true, next_cursor: "c2" }),
      });
      const runs = await collect(
        make({ apiUrl: api.url }).allRuns({
          query: { status: "failed", limit: "2" },
        })
      );
      expect(runs.map((each) => each.id)).toEqual(["r1", "r2", "r3", "r4"]);
      expect(api.seen.map((seen) => seen.query)).toEqual([
        { status: "failed", limit: "2" },
        { status: "failed", limit: "2", cursor: "c2" },
        { status: "failed", limit: "2", cursor: "c3" },
      ]);
    });

    test("works without an input, and starts at the caller's cursor when there is one", async () => {
      const api = await start({ "list-runs": () => page(["r1"]) });
      const strait = make({ apiUrl: api.url });
      await collect(strait.allRuns());
      await collect(strait.allRuns({ query: { cursor: "mine" } }));
      expect(api.seen.map((seen) => seen.query)).toEqual([
        {},
        { cursor: "mine" },
      ]);
    });

    test("stops at has_more false though a cursor came, and goes on over a page without items", async () => {
      const api = await start({
        "list-runs": (_, count) =>
          count === 0
            ? answer(200, { data: null, has_more: true, next_cursor: "c2" })
            : page(["r1"], { next_cursor: "c3" }),
      });
      const runs = await collect(make({ apiUrl: api.url }).allRuns());
      expect(runs.map((each) => each.id)).toEqual(["r1"]);
      expect(api.seen).toHaveLength(2);
    });

    test("asks for the next page only when it is read", async () => {
      const api = await start({
        "list-runs": () =>
          page(["r1", "r2"], { has_more: true, next_cursor: "again" }),
      });
      for await (const each of make({ apiUrl: api.url }).allRuns()) {
        expect(each.id).toBe("r1");
        break;
      }
      expect(api.seen).toHaveLength(1);
    });

    test("an error on a later page comes after the items before it, with its code", async () => {
      const api = await start({
        "list-runs": (_, count) =>
          count === 0
            ? page(["r1"], { has_more: true, next_cursor: "c2" })
            : failure(403, "forbidden"),
      });
      const got: string[] = [];
      const read = async () => {
        for await (const each of make({ apiUrl: api.url }).allRuns()) {
          got.push(each.id);
        }
      };
      expect(await rejection(read())).toMatchObject({
        code: "forbidden",
        status: 403,
      });
      expect(got).toEqual(["r1"]);
    });
  });

  describe(`subscribe (${flavor})`, () => {
    /** The messages of one stream made of these packets, of a run that has ended when it closes. */
    const read = async (packets: readonly (string | Uint8Array)[]) => {
      const api = await start({
        "stream-run": () =>
          stream(async ({ write, end }) => {
            for (const packet of packets) {
              // biome-ignore lint/performance/noAwaitInLoops: one packet after the other
              await write(packet);
            }
            end();
          }),
        "get-run": () => run("completed"),
      });
      const messages = await collect(
        make({ apiUrl: api.url }).subscribe(RUN_ID)
      );
      if (messages.some((each) => each.status === "completed")) {
        // The packets that say no end get it from the run.
        const last = messages.at(-1);
        if (last?.type === "status_change") {
          messages.pop();
        }
      }
      return { api, messages };
    };

    test("gives the messages of the run and ends when the run has ended", async () => {
      const { api, messages } = await read([
        statusEvent("running", 1),
        event({ type: "progress", percent: 50 }),
      ]);
      expect(messages).toEqual([
        {
          type: "status_change",
          runId: RUN_ID,
          status: "running",
          seq: 1,
          eventId: "evt_1",
          timestamp: "2026-06-01T12:00:00Z",
        },
        { type: "progress" },
      ]);
      const [seen] = api.of("stream-run");
      expect(seen?.headers.accept).toBe("text/event-stream");
      expect(seen?.headers.authorization).toBe(`Bearer ${API_KEY}`);
      expect(api.of("get-run")).toHaveLength(1);
    });

    test("[subscribe-end] each ended status ends it, with the result of the run, while the server keeps the stream open", async () => {
      for (const ended of ENDED_RUN_STATUSES) {
        // biome-ignore lint/performance/noAwaitInLoops: one server after the other
        const api = await start({
          "stream-run": () =>
            stream(async ({ write }) => {
              await write(statusEvent("running", 1));
              await write(statusEvent(ended, 2, { from: "running" }));
            }),
          "get-run": () => run(ended, { attempt: 1, result: { n: 1 } }),
        });
        const messages = await collect(
          make({ apiUrl: api.url }).subscribe(RUN_ID)
        );
        expect(messages.map((each) => each.status)).toEqual(["running", ended]);
        expect(messages.at(-1)).toEqual({
          type: "status_change",
          runId: RUN_ID,
          status: ended,
          attempt: 1,
          result: { n: 1 },
          seq: 2,
          eventId: "evt_2",
          timestamp: "2026-06-01T12:00:00Z",
        });
        expect(api.of("stream-run")).toHaveLength(1);
        expect(api.of("get-run")).toHaveLength(1);
      }
    });

    test("the end keeps the error of its event when the run gives none", async () => {
      const api = await start({
        "stream-run": () =>
          stream(({ write }) =>
            write(statusEvent("failed", 1, { error: "no stock" }))
          ),
        "get-run": () => run("failed"),
      });
      expect(
        await collect(make({ apiUrl: api.url }).subscribe(RUN_ID))
      ).toMatchObject([{ status: "failed", error: "no stock" }]);
    });

    test("an end that cannot be read at first is read again", async () => {
      const api = await start({
        "stream-run": (_, count) =>
          count === 0
            ? stream(({ write }) => write(statusEvent("completed", 1)))
            : failure(410, "gone"),
        "get-run": (_, count) =>
          count === 0
            ? failure(500, "internal_error")
            : run("completed", { result: { n: 1 } }),
      });
      expect(
        await collect(
          make({ apiUrl: api.url, retry: { maxDelay: 1 } }).subscribe(RUN_ID)
        )
      ).toMatchObject([{ status: "completed", result: { n: 1 } }]);
    });

    test("a status change the server sends twice, or late, is given once", async () => {
      const { messages } = await read([
        statusEvent("running", 2),
        statusEvent("running", 2),
        statusEvent("queued", 1),
        statusEvent("waiting", 3),
      ]);
      expect(messages.map((each) => each.status)).toEqual([
        "running",
        "waiting",
      ]);
    });

    test("a message cut into packets, also inside a character, is one message", async () => {
      const bytes = new TextEncoder().encode(
        event({ type: "log", error: "naïve 🙂 text" })
      );
      const { messages } = await read(
        Array.from(bytes, (byte) => new Uint8Array([byte]))
      );
      expect(messages).toEqual([{ type: "log", error: "naïve 🙂 text" }]);
    });

    test("reads CRLF lines, data over several lines, data without a space, and two events in one packet", async () => {
      const { messages } = await read([
        'data: {"type":\r\ndata: "a"}\r\n\r\n',
        'data:{"type":"b"}\n\ndata: {"type":"c"}\n\n',
      ]);
      expect(messages.map((each) => each.type)).toEqual(["a", "b", "c"]);
    });

    test("the data lines of one event are joined with a line break", async () => {
      const { messages } = await read([
        // Joined without one, this would be the valid message { type: "wrong", seq: 12 }.
        'data: {"type":"wrong","seq":1\ndata: 2}\n\n',
        'data: {"type":"right",\ndata: "seq":1}\n\n',
      ]);
      expect(messages).toEqual([{ type: "right", seq: 1 }]);
    });

    test("skips comments, ids, unknown fields, error events and data that is not a message", async () => {
      const { messages } = await read([
        ": keep-alive\n\n",
        "id: 7\nretry: 10\nnonsense\n",
        'data: {"type":"kept"}\n\n',
        'event: error\ndata: {"type":"hidden"}\n\n',
        "data: not json\n\n",
        'data: {"status":"no type"}\n\n',
        "event: only-a-name\n\n",
        'data: {"type":"last"}\n\n',
        'data: {"type":"never finished"}',
      ]);
      expect(messages.map((each) => each.type)).toEqual(["kept", "last"]);
    });

    test("a run that has ended already answers 410: its end is the only message", async () => {
      const api = await start({
        "stream-run": () => failure(410, "gone"),
        "get-run": () => run("completed", { attempt: 2, result: { n: 1 } }),
      });
      expect(
        await collect(make({ apiUrl: api.url }).subscribe(RUN_ID))
      ).toEqual([
        {
          type: "status_change",
          runId: RUN_ID,
          status: "completed",
          attempt: 2,
          result: { n: 1 },
        },
      ]);
      expect(api.of("stream-run")).toHaveLength(1);
      expect(api.of("get-run")).toHaveLength(1);
    });

    test("a run that has ended already and cannot be read ends the stream with the error", async () => {
      const api = await start({
        "stream-run": () => failure(410, "gone"),
        "get-run": () => failure(403, "forbidden"),
      });
      const error = await rejection(
        collect(make({ apiUrl: api.url }).subscribe(RUN_ID))
      );
      expect(error).toMatchObject({ code: "forbidden", status: 403 });
    });

    test("opens the stream again when the server closes it before the run has ended", async () => {
      const api = await start({
        "stream-run": (_, count) =>
          stream(async ({ write, end }) => {
            await write(
              statusEvent(count === 0 ? "running" : "completed", count + 1)
            );
            end();
          }),
        "get-run": (_, count) => run(count === 0 ? "running" : "completed"),
      });
      const messages = await collect(
        make({ apiUrl: api.url }).subscribe(RUN_ID)
      );
      expect(messages.map((each) => each.status)).toEqual([
        "running",
        "completed",
      ]);
      expect(api.of("stream-run")).toHaveLength(2);
    });

    test("[subscribe-drop] goes on after the connection dropped once", async () => {
      const api = await start({
        "stream-run": (_, count) =>
          stream(async ({ write, drop: cut, end }) => {
            await write(
              statusEvent(count === 0 ? "running" : "completed", count + 1)
            );
            await sleep(20);
            (count === 0 ? cut : end)();
          }),
        "get-run": (_, count) => run(count === 0 ? "running" : "completed"),
      });
      const messages = await collect(
        make({ apiUrl: api.url }).subscribe(RUN_ID)
      );
      expect(messages.map((each) => each.status)).toEqual([
        "running",
        "completed",
      ]);
      expect(api.of("stream-run")).toHaveLength(2);
      expect(api.of("get-run")).toHaveLength(2);
    });

    test("[subscribe-no-pause] waits longer each time before it opens again a stream that closed early", async () => {
      const api = await start({
        "stream-run": (_, count) =>
          count < 2 ? stream(({ end }) => end()) : failure(410, "gone"),
        "get-run": () =>
          run(api.of("stream-run").length < 3 ? "running" : "completed"),
      });
      const messages = await collect(
        make({ apiUrl: api.url }).subscribe(RUN_ID)
      );
      expect(messages.map((each) => each.status)).toEqual([
        "running",
        "completed",
      ]);
      const at = api.of("stream-run").map((call) => call.at);
      const pauses = at.slice(1).map((time, index) => time - (at[index] ?? 0));
      expect(pauses).toHaveLength(2);
      for (const [index, pause] of pauses.entries()) {
        const longest = 500 * 2 ** index;
        expect(pause).toBeGreaterThanOrEqual(longest / 2 - 5);
        expect(pause).toBeLessThan(longest + 400);
      }
    });

    test("what was missed while the stream was away is given once, with the result of the run", async () => {
      const api = await start({
        "stream-run": (_, count) =>
          count === 0
            ? stream(async ({ write, drop: cut }) => {
                await write(statusEvent("queued", 1));
                await sleep(20);
                cut();
              })
            : stream(async ({ write, end }) => {
                await write(statusEvent("running", 2));
                await write(statusEvent("running", 3));
                end();
              }),
        "get-run": (_, count) =>
          count === 0
            ? run("running", { attempt: 2 })
            : run("completed", { attempt: 2, result: { n: 1 } }),
      });
      expect(
        await collect(make({ apiUrl: api.url }).subscribe(RUN_ID))
      ).toEqual([
        {
          type: "status_change",
          runId: RUN_ID,
          status: "queued",
          seq: 1,
          eventId: "evt_1",
          timestamp: "2026-06-01T12:00:00Z",
        },
        {
          type: "status_change",
          runId: RUN_ID,
          status: "running",
          attempt: 2,
        },
        // Only the first message with the status that was read is a repeat.
        {
          type: "status_change",
          runId: RUN_ID,
          status: "running",
          seq: 3,
          eventId: "evt_3",
          timestamp: "2026-06-01T12:00:00Z",
        },
        {
          type: "status_change",
          runId: RUN_ID,
          status: "completed",
          attempt: 2,
          result: { n: 1 },
        },
      ]);
    });

    test("a run that ended while the stream was away gives its last status, and the end", async () => {
      const api = await start({
        "stream-run": (_, count) =>
          count === 0
            ? stream(async ({ write, drop: cut }) => {
                await write(statusEvent("running", 1));
                await sleep(20);
                cut();
              })
            : failure(410, "gone"),
        "get-run": () => run("failed", { error: "no stock" }),
      });
      const messages = await collect(
        make({ apiUrl: api.url }).subscribe(RUN_ID)
      );
      expect(messages.at(-1)).toMatchObject({
        status: "failed",
        error: "no stock",
      });
      expect(messages).toHaveLength(2);
      expect(api.of("get-run")).toHaveLength(1);
    });

    test("waits the Retry-After of a stream that is refused for now", async () => {
      const api = await start({
        "stream-run": (_, count) =>
          count === 0
            ? failure(429, "rate_limited", { headers: { "retry-after": "1" } })
            : stream(({ end }) => end()),
        "get-run": () => run("completed"),
      });
      const messages = await collect(
        make({ apiUrl: api.url }).subscribe(RUN_ID)
      );
      expect(messages.map((each) => each.status)).toEqual(["completed"]);
      const [first, second] = api.of("stream-run");
      expect((second?.at ?? 0) - (first?.at ?? 0)).toBeGreaterThanOrEqual(990);
    });

    test("what cannot get better is not tried again: 401, 403 and 404", async () => {
      for (const [code, name] of [
        [401, "authentication_required"],
        [403, "forbidden"],
        [404, "not_found"],
      ] as const) {
        // biome-ignore lint/performance/noAwaitInLoops: one server after the other
        const api = await start({
          "stream-run": () => raw(code, JSON.stringify({ code: name })),
        });
        const error = await rejection(
          collect(make({ apiUrl: api.url }).subscribe(RUN_ID))
        );
        expect(error.status).toBe(code);
        expect(api.seen).toHaveLength(1);
      }
    });

    test("with retry.maxRetries 0 the first stream that cannot be opened is the last", async () => {
      const api = await start({
        "stream-run": () => failure(500, "internal_error"),
      });
      const error = await rejection(
        collect(
          make({ apiUrl: api.url, retry: { maxRetries: 0 } }).subscribe(RUN_ID)
        )
      );
      expect(error.status).toBe(500);
      expect(api.seen).toHaveLength(1);
    });

    test("a stream that sends no headers is given up after timeout", async () => {
      const api = await start({ "stream-run": () => hang() });
      const error = await rejection(
        collect(
          make({
            apiUrl: api.url,
            retry: { maxRetries: 0 },
            timeout: 50,
          }).subscribe(RUN_ID)
        )
      );
      expect(error.code).toBe("strait.timeout");
      expect(error.message).toContain("within 50 ms");
    });

    test("letting go stops at once: in a pause, and while the run is read", async () => {
      for (const handlers of [
        {
          "stream-run": () => failure(503, "service_unavailable"),
        },
        {
          "stream-run": () => stream(({ end }) => end()),
          "get-run": () => hang(),
        },
      ] satisfies Readonly<Record<string, Handler>>[]) {
        // biome-ignore lint/performance/noAwaitInLoops: one server after the other
        const api = await start(handlers);
        const messages = make({ apiUrl: api.url })
          .subscribe(RUN_ID)
          [Symbol.asyncIterator]();
        const next = messages.next();
        await sleep(100);
        const started = performance.now();
        await messages.return?.();
        expect(await next).toEqual({ done: true, value: undefined });
        expect(performance.now() - started).toBeLessThan(100);
        const sent = api.seen.length;
        await sleep(600);
        expect(api.seen).toHaveLength(sent);
      }
    });

    test("a refusal of the stream ends it with the status", async () => {
      const api = await start({
        "stream-run": () => failure(404, "not_found"),
      });
      const error = await rejection(
        collect(make({ apiUrl: api.url }).subscribe(RUN_ID))
      );
      expect(error).toMatchObject({ code: "strait.http_status", status: 404 });
      expect(error.message).toContain("The stream of run run_1 answered 404");
    });

    test("an error while it reads the run ends it with the code of the server", async () => {
      const api = await start({
        "stream-run": () => stream(({ end }) => end()),
        "get-run": () => failure(403, "forbidden"),
      });
      const error = await rejection(
        collect(make({ apiUrl: api.url }).subscribe(RUN_ID))
      );
      expect(error).toMatchObject({ code: "forbidden", status: 403 });
    });

    test("leaving the loop closes the connection", async () => {
      let closed: Promise<void> | undefined;
      const api = await start({
        "stream-run": () =>
          stream(async (writer) => {
            ({ closed } = writer);
            await writer.write(statusEvent("running", 1));
          }),
      });
      for await (const message of make({ apiUrl: api.url }).subscribe(RUN_ID)) {
        expect(message.status).toBe("running");
        break;
      }
      const outcome = await Promise.race([
        closed?.then(() => "closed"),
        sleep(1500).then(() => "still open"),
      ]);
      expect(outcome).toBe("closed");
      expect(api.of("get-run")).toEqual([]);
    });
  });
}

describe("subscribe while the API is away", () => {
  /** Runs `subscribe` on a clock of the test, against an API that answers the same, or by the number of the try. */
  const attempts = (
    code: number | ((count: number) => number),
    reads = 200,
    text = ""
  ) =>
    Effect.gen(function* () {
      const asked: number[] = [];
      const codeOf = typeof code === "number" ? () => code : code;
      const http = HttpClient.make((request) =>
        Effect.gen(function* () {
          if (request.url.endsWith("/stream")) {
            asked.push(yield* Clock.currentTimeMillis);
          }
          const isRead = !request.url.endsWith("/stream");
          return HttpClientResponse.fromWeb(
            request,
            new Response(isRead ? RUNNING : text, {
              status: isRead ? reads : codeOf(asked.length),
            })
          );
        })
      );
      const client = yield* makeClient({
        apiUrl: "https://api.test",
        apiKey: API_KEY,
        retry: { maxDelay: 1 },
      }).pipe(Effect.provideService(HttpClient.HttpClient, http));
      const fiber = yield* Effect.forkChild(
        Effect.exit(Stream.runDrain(client.subscribe(RUN_ID)))
      );
      yield* TestClock.adjust("10 minutes");
      const exit = fiber.pollUnsafe();
      yield* Fiber.interrupt(fiber);
      return { asked, exit };
    }).pipe(
      Effect.provide([TestClock.layer(), SecureRandom.layerWebCrypto]),
      Effect.runPromise
    );

  const RUNNING = JSON.stringify(
    sample("Run", { id: "run_1", kind: "job", status: "running" })
  );

  test("ends with the error after 10 tries in a row, with pauses of at most 30 seconds", async () => {
    const { asked, exit } = await attempts(500);
    expect(asked).toHaveLength(10);
    const pauses = asked.slice(1).map((at, index) => at - (asked[index] ?? 0));
    expect(Math.max(...pauses)).toBeLessThanOrEqual(30_000);
    expect(pauses.at(-1)).toBeGreaterThanOrEqual(15_000);
    expect(JSON.stringify(exit)).toContain("answered 500");
  });

  test("a run that cannot be read counts as a try that failed", async () => {
    const { asked, exit } = await attempts(200, 500);
    expect(asked).toHaveLength(10);
    expect(JSON.stringify(exit)).toContain("get-run answered 500");
  });

  test("a stream that opens starts the count of failures again", async () => {
    // Never more than 5 in a row, and more than 10 in all.
    const { asked, exit } = await attempts((count) =>
      count % 6 === 0 ? 200 : 500
    );
    expect(asked.length).toBeGreaterThan(20);
    expect(exit).toBeUndefined();
  });

  test("a stream that opens is no failure, however often it closes", async () => {
    const { asked, exit } = await attempts(200);
    expect(asked.length).toBeGreaterThan(15);
    expect(exit).toBeUndefined();
  });

  test("the pause starts again after a message", async () => {
    const { asked } = await attempts(200, 200, event({ type: "log" }));
    // 10 minutes of pauses of at most 0.5 seconds.
    expect(asked.length).toBeGreaterThan(1200);
  });
});

describe("paginate of the Promise client", () => {
  test("an error of the caller's own list function is a StraitError with its text", async () => {
    const strait = createClient({
      apiUrl: "http://127.0.0.1:1",
      apiKey: API_KEY,
    });
    const error = await rejection(
      collect(
        strait.paginate(() => Promise.reject(new Error("my list is broken")))
      )
    );
    expect(error.code).toBe("strait.transport");
    expect(error.message).toContain("my list is broken");
  });

  test("takes the filters of the list, with their types, and sends them with each page", async () => {
    const api = await start({
      "list-runs": (_, count) =>
        count === 0
          ? page(["r1"], { has_more: true, next_cursor: "c_2" })
          : page(["r2"]),
    });
    const options = { apiUrl: api.url, apiKey: API_KEY };
    const { runs, paginate } = createClient(options);
    const query = { status: "failed" };
    const ids: string[] = [];
    for await (const { id } of paginate(runs.list, { query })) {
      ids.push(id);
    }
    expect(ids).toEqual(["r1", "r2"]);
    expect(api.seen.map((call) => call.query)).toEqual([
      { status: "failed" },
      { status: "failed", cursor: "c_2" },
    ]);
    // @ts-expect-error no list of runs has this filter
    const wrong = () => paginate(runs.list, { query: { colour: "red" } });
    // The Effect client takes the same.
    const inEffect = Effect.map(makeClient(options), (client) =>
      client.paginate(client.runs.list, { query: { status: "failed" } })
    );
    expect([wrong, inEffect]).toHaveLength(2);
  });

  test("a dropped page is asked for again", async () => {
    const api = await start({
      "list-runs": (_, count) => (count === 0 ? drop : page(["r1"])),
    });
    const [[, make]] = FLAVORS;
    const runs = await collect(make({ apiUrl: api.url }).allRuns());
    expect(runs.map((each) => each.id)).toEqual(["r1"]);
  });
});
