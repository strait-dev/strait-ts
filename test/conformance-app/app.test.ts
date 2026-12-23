/**
 * The self-test of the conformance app, with no Strait server: every workflow runs on `@strait/ts/testing`, and every
 * job runs through the app's own `serve()` handler with calls signed here on WebCrypto, against a small fake of the
 * run API. Run inside `test/conformance-app` after `bun install`, it tests the installed tarball.
 */
import { afterAll, describe, expect, test } from "bun:test";
import type { JsonValue } from "@strait/ts/testing";
import { testJob, testWorkflow } from "@strait/ts/testing";
import { serve as bunServe } from "bun";
import { crashSwitch, makeFetch, workflowSlugs, workflowsFor } from "./app";
import type { CodeVersion } from "./config";
import { readConfig } from "./config";
import { echoJob, jobs } from "./jobs";
import type { FlowInput } from "./workflows";
import { childFlow, makeFlow, shippedEvent } from "./workflows";
import { childFlowEffect, makeFlowEffect } from "./workflows-effect";

const SECRET = "whsec_conformance_self_test_0123456789abcdef";
const T0 = "2026-12-21T12:00:00.000Z";
const ORDER = "ord_1";
const encoder = new TextEncoder();

// ---------------------------------------------------------------------------------------------------------------
// The fake run API: the routes of /v2/sdk/runs/{run_id} the context job calls, answered as the server does.
// ---------------------------------------------------------------------------------------------------------------

const seen: string[] = [];
const state = new Map<string, unknown>();
/** A route of the run API: the run id, then the rest of the path. */
const RUN_ROUTE = /^\/v2\/sdk\/runs\/(?<runId>[^/]+)\/(?<rest>.+)$/u;

const fakeApi = bunServe({
  port: 0,
  fetch: async (request) => {
    const url = new URL(request.url);
    seen.push(`${request.method} ${url.pathname}`);
    const now = new Date().toISOString();
    const route = RUN_ROUTE.exec(url.pathname)?.groups;
    const runId = route?.runId ?? "";
    const rest = route?.rest ?? "";
    if (request.method === "POST" && rest === "heartbeat") {
      return Response.json({ status: "ok" });
    }
    if (request.method === "POST" && rest === "checkpoints") {
      const body = (await request.json()) as { state: unknown };
      return Response.json(
        {
          id: "chk_1",
          run_id: runId,
          sequence: 1,
          source: "sdk",
          state: body.state,
          created_at: now,
        },
        { status: 201 }
      );
    }
    if (request.method === "POST" && rest === "state") {
      const body = (await request.json()) as { key: string; value: unknown };
      state.set(body.key, body.value);
      return Response.json(
        {
          run_id: runId,
          state_key: body.key,
          value: body.value,
          updated_at: now,
        },
        { status: 201 }
      );
    }
    if (request.method === "GET" && rest.startsWith("state/")) {
      const key = decodeURIComponent(rest.slice("state/".length));
      if (!state.has(key)) {
        return Response.json(
          { error: { code: "not_found", message: "no such key" } },
          { status: 404 }
        );
      }
      return Response.json({
        run_id: runId,
        state_key: key,
        value: state.get(key),
        updated_at: now,
      });
    }
    return new Response("not found", { status: 404 });
  },
});

afterAll(() => {
  fakeApi.stop(true);
});

// ---------------------------------------------------------------------------------------------------------------
// Signed calls, as Strait's dispatcher sends them: HMAC-SHA256 over timestamp.run_id.body, on WebCrypto.
// ---------------------------------------------------------------------------------------------------------------

const signV1 = async (timestamp: string, runId: string, body: string) => {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const mac = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(`${timestamp}.${runId}.${body}`)
  );
  const hex = Array.from(new Uint8Array(mac), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
  return `v1=${hex}`;
};

interface CallOptions {
  readonly deadline?: Date;
  readonly headers?: Record<string, string>;
  readonly path?: string;
  readonly runId?: string;
  readonly signed?: boolean;
}

let calls = 0;

const signedCall = async (
  body: string,
  options: CallOptions = {}
): Promise<Request> => {
  calls += 1;
  const runId = options.runId ?? `run_conformance_${calls}`;
  const timestamp = String(Math.floor(Date.now() / 1000));
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-run-id": runId,
    "x-attempt": "1",
    "x-strait-timestamp": timestamp,
    "x-run-token": "run_token_conformance",
    "strait-idempotency-key": `idem_${runId}`,
    ...options.headers,
  };
  if (options.deadline !== undefined) {
    headers["strait-deadline"] = options.deadline.toISOString();
  }
  if (options.signed !== false) {
    headers["x-strait-signature"] = await signV1(timestamp, runId, body);
  }
  return new Request(`http://localhost${options.path ?? "/api/strait"}`, {
    method: "POST",
    headers,
    body,
  });
};

const jobCall = (slug: string, input: unknown, options: CallOptions = {}) =>
  signedCall(JSON.stringify(input), {
    ...options,
    path: `/api/strait?strait_job=${slug}`,
  });

const appFetch = (codeVersion: CodeVersion = "v1") =>
  makeFetch(
    readConfig({
      STRAIT_CONFORMANCE_MODE: "serve",
      STRAIT_CODE_VERSION: codeVersion,
      STRAIT_SIGNING_SECRET: SECRET,
      STRAIT_API_URL: `http://localhost:${fakeApi.port}`,
      PORT: "3000",
    }),
    () => undefined
  );

// ---------------------------------------------------------------------------------------------------------------
// Jobs through serve()
// ---------------------------------------------------------------------------------------------------------------

describe("conformance app jobs through serve()", () => {
  const fetch = appFetch();

  test("conformance app: conformance-echo answers 200 with its message", async () => {
    const response = await fetch(
      await jobCall("conformance-echo", { message: "hello" })
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(await response.json()).toEqual({ echo: "hello" });
  });

  test("conformance app: conformance-decline answers 422 with the declared error conformance_declined, not retried", async () => {
    const response = await fetch(
      await jobCall("conformance-decline", { reason: "card" })
    );
    expect(response.status).toBe(422);
    expect(response.headers.get("content-type")).toBe(
      "application/vnd.strait.error+json"
    );
    expect(await response.json()).toMatchObject({
      type: "conformance_declined",
      message: "declined: card",
      retry: false,
      data: { reason: "card" },
    });
  });

  test("conformance app: conformance-context sends a heartbeat, saves a checkpoint and writes and reads run data with the run token", async () => {
    seen.length = 0;
    const runId = "run_conformance_context";
    const response = await fetch(
      await jobCall(
        "conformance-context",
        { key: "cursor", value: { n: 1 } },
        { runId }
      )
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      attempt: 1,
      previousCheckpoint: null,
      stored: { n: 1 },
    });
    expect(seen).toEqual([
      `POST /v2/sdk/runs/${runId}/heartbeat`,
      `POST /v2/sdk/runs/${runId}/checkpoints`,
      `POST /v2/sdk/runs/${runId}/state`,
      `GET /v2/sdk/runs/${runId}/state/cursor`,
    ]);
  });

  test("conformance app: conformance-context on attempt 2 returns the checkpoint Strait sent with X-Last-Checkpoint", async () => {
    const response = await fetch(
      await jobCall(
        "conformance-context",
        { key: "cursor", value: 2 },
        {
          headers: {
            "x-attempt": "2",
            "x-last-checkpoint": JSON.stringify({ attempt: 1, key: "cursor" }),
          },
        }
      )
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      attempt: 2,
      previousCheckpoint: { attempt: 1, key: "cursor" },
      stored: 2,
    });
  });

  test("conformance app: conformance-context without X-Run-Token fails strait.missing_run_token, not retried", async () => {
    const request = await jobCall(
      "conformance-context",
      { key: "cursor", value: 1 },
      { headers: { "x-run-token": "" } }
    );
    request.headers.delete("x-run-token");
    const response = await fetch(request);
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      type: "strait.missing_run_token",
      retry: false,
    });
  });

  test("conformance app: conformance-slow returns after its wait, and ends strait.deadline_exceeded past a short deadline", async () => {
    const done = await fetch(await jobCall("conformance-slow", { ms: 10 }));
    expect(done.status).toBe(200);
    expect(await done.json()).toEqual({ slept: 10 });

    const started = Date.now();
    const late = await fetch(
      await jobCall(
        "conformance-slow",
        { ms: 30_000 },
        { deadline: new Date(Date.now() + 200) }
      )
    );
    expect(late.status).toBe(503);
    expect(await late.json()).toMatchObject({
      type: "strait.deadline_exceeded",
      retry: true,
    });
    expect(Date.now() - started).toBeLessThan(5000);
  });

  test("conformance app: conformance-flaky fails retryably on attempt 1 and returns its attempt on attempt 2", async () => {
    const runId = "run_conformance_flaky";
    const first = await fetch(
      await jobCall("conformance-flaky", {}, { runId })
    );
    expect(first.status).toBe(500);
    expect(await first.json()).toMatchObject({
      error: { code: "strait.job_failed" },
    });
    const second = await fetch(
      await jobCall(
        "conformance-flaky",
        {},
        { runId, headers: { "x-attempt": "2" } }
      )
    );
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ attempt: 2 });
  });

  test("conformance app: an unsigned call gets 401 and runs no job", async () => {
    const response = await fetch(
      await jobCall("conformance-echo", { message: "x" }, { signed: false })
    );
    expect(response.status).toBe(401);
  });

  test("conformance app: the describe call lists every job and workflow with the code version of the process", async () => {
    for (const codeVersion of ["v1", "v2"] as const) {
      // biome-ignore lint/performance/noAwaitInLoops: one version after the other
      const response = await appFetch(codeVersion)(
        await signedCall('{"type":"describe"}', {
          runId: "dsc_01JF8Z3V6Q7RX2K9M4N5P6Q7R8",
          headers: { "x-strait-call": "describe" },
        })
      );
      expect(response.status).toBe(200);
      const described = (await response.json()) as {
        code_version: string;
        jobs: { slug: string }[];
        workflows: { slug: string }[];
      };
      expect(described.code_version).toBe(codeVersion);
      expect(described.jobs.map((job) => job.slug).sort()).toEqual(
        jobs.map((job) => job.slug).sort()
      );
      expect(described.workflows.map((flow) => flow.slug).sort()).toEqual(
        [...workflowSlugs].sort()
      );
    }
  });

  test("conformance app: GET /healthz answers with the mode and code version, and other paths are 404", async () => {
    const health = await appFetch("v2")(
      new Request("http://localhost/healthz")
    );
    expect(await health.json()).toEqual({
      ok: true,
      mode: "serve",
      codeVersion: "v2",
    });
    expect(
      (await appFetch()(new Request("http://localhost/other"))).status
    ).toBe(404);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Workflows on @strait/ts/testing
// ---------------------------------------------------------------------------------------------------------------

type Flavor = "promise" | "effect";

const flowOf = (
  flavor: Flavor,
  codeVersion: CodeVersion,
  onSaved: (step: string) => void = () => undefined
) =>
  flavor === "promise"
    ? makeFlow(codeVersion, onSaved)
    : makeFlowEffect(codeVersion, onSaved);

const childOf = (flavor: Flavor) =>
  flavor === "promise" ? childFlow : childFlowEffect;

/** What the child workflow and the job give for the order, from their own runs. */
const childOutputs = async (flavor: Flavor) => {
  const child = await testWorkflow(childOf(flavor), {
    input: { orderId: ORDER },
    now: T0,
  }).drive();
  expect(child).toMatchObject({
    status: "completed",
    output: { child: ORDER },
  });
  const job = await testJob(echoJob, { message: ORDER });
  expect(job).toMatchObject({ status: "completed", output: { echo: ORDER } });
  return { child: { child: ORDER }, job: { echo: ORDER } };
};

/** Drives a run of the flow to its end: the sleep, the event (or its timeout), the child and the job. */
const driveFlow = async (
  flow: ReturnType<typeof flowOf>,
  flavor: Flavor,
  options: { readonly event?: JsonValue; readonly input?: FlowInput } = {}
) => {
  const outputs = await childOutputs(flavor);
  const run = testWorkflow(flow, {
    input: options.input ?? { orderId: ORDER },
    now: T0,
  });
  expect(await run.drive()).toMatchObject({
    status: "waiting",
    waits: [{ kind: "sleep" }],
  });
  expect(await run.advance("2s")).toMatchObject({
    status: "waiting",
    waits: [{ kind: "event", event: shippedEvent(ORDER) }],
  });
  const afterEvent =
    options.event === undefined
      ? await run.advance("10s")
      : await run.sendEvent({ event: shippedEvent(ORDER) }, options.event);
  expect(afterEvent).toMatchObject({
    status: "waiting",
    waits: [
      {
        kind: "invoke",
        step: "child",
        target: { kind: "workflow", slug: childOf(flavor).slug },
        input: { orderId: ORDER },
      },
    ],
  });
  expect(
    await run.resolveInvoke("child", childOf(flavor), { output: outputs.child })
  ).toMatchObject({
    status: "waiting",
    waits: [
      {
        kind: "invoke",
        step: "job",
        target: { kind: "job", slug: "conformance-echo" },
        input: { message: ORDER },
      },
    ],
  });
  const outcome = await run.resolveInvoke("job", echoJob, {
    output: outputs.job,
  });
  return { run, outcome };
};

const expectedOutput = (
  flavor: Flavor,
  codeVersion: CodeVersion,
  ship: "v1" | "v2",
  shipped: unknown
) => ({
  flavor,
  orderId: ORDER,
  charge: { charged: ORDER },
  shipped,
  child: { child: ORDER },
  job: { echo: ORDER },
  checks: { caught: "conformance_declined", data: { reason: "conformance" } },
  ship,
  codeVersion,
});

for (const flavor of ["promise", "effect"] as const) {
  describe(`conformance app workflow, ${flavor} flavor`, () => {
    test(`conformance app: the ${flavor} flow on v1 runs, sleeps, takes the event, invokes the child and the job, catches the declared error of step.all and runs its cleanup`, async () => {
      const { run, outcome } = await driveFlow(flowOf(flavor, "v1"), flavor, {
        event: { carrier: "conformance" },
      });
      expect(outcome).toMatchObject({
        status: "completed",
        output: expectedOutput(flavor, "v1", "v1", { carrier: "conformance" }),
        cleanup: { status: "completed" },
      });
      expect(run.journal().map((row) => `${row.type}:${row.name}`)).toEqual([
        "defer:release",
        "run:charge",
        "sleep:cool-off",
        "wait_for_event:shipped",
        "invoke:child",
        "invoke:job",
        "run:ok",
        "run:decline",
        "run:ship",
      ]);
    });

    test(`conformance app: the ${flavor} flow gives null for the event after its timeout`, async () => {
      const { outcome } = await driveFlow(flowOf(flavor, "v1"), flavor);
      expect(outcome).toMatchObject({
        status: "completed",
        output: expectedOutput(flavor, "v1", "v1", null),
      });
    });

    test(`conformance app: a new run of the ${flavor} flow on v2 takes the patched way ship-v2`, async () => {
      const { run, outcome } = await driveFlow(flowOf(flavor, "v2"), flavor, {
        event: { carrier: "conformance" },
      });
      expect(outcome).toMatchObject({
        status: "completed",
        output: expectedOutput(flavor, "v2", "v2", { carrier: "conformance" }),
      });
      expect(run.journal().slice(-2)).toMatchObject([
        { type: "patched", name: "v2-shipping" },
        { type: "run", name: "ship-v2", result: { path: "v2" } },
      ]);
    });

    test(`conformance app: a run of the ${flavor} flow started on v1 and retraced on v2 keeps its saved steps; one that reaches the change on v2 takes ship-v2`, async () => {
      const done = await driveFlow(flowOf(flavor, "v1"), flavor, {
        event: { carrier: "conformance" },
      });
      const retraced = testWorkflow(flowOf(flavor, "v2"), {
        input: { orderId: ORDER },
        journal: done.run.journal(),
        now: T0,
      });
      const outcome = await retraced.drive();
      expect(outcome).toMatchObject({
        status: "completed",
        output: expectedOutput(flavor, "v2", "v1", { carrier: "conformance" }),
      });
      expect(retraced.journal()).toEqual(done.run.journal());

      const outputs = await childOutputs(flavor);
      const moved = testWorkflow(flowOf(flavor, "v1"), {
        input: { orderId: ORDER },
        now: T0,
      });
      await moved.drive();
      await moved.advance("2s");
      moved.replaceCode(flowOf(flavor, "v2"));
      await moved.sendEvent(
        { event: shippedEvent(ORDER) },
        { carrier: "conformance" }
      );
      await moved.resolveInvoke("child", childOf(flavor), {
        output: outputs.child,
      });
      expect(
        await moved.resolveInvoke("job", echoJob, { output: outputs.job })
      ).toMatchObject({
        status: "completed",
        output: expectedOutput(flavor, "v2", "v2", { carrier: "conformance" }),
      });
    });

    test(`conformance app: the crash switch of the ${flavor} flow fires once, after the save of the named step, and never on a replay`, async () => {
      for (const target of ["charge", "ship"]) {
        const fired: string[] = [];
        const flow = flowOf(
          flavor,
          "v1",
          crashSwitch(target, (step) => fired.push(step))
        );
        // biome-ignore lint/performance/noAwaitInLoops: one step after the other
        const { run, outcome } = await driveFlow(flow, flavor, {
          event: { carrier: "conformance" },
        });
        expect(outcome).toMatchObject({ status: "completed" });
        expect(fired).toEqual([target]);
        expect(run.journal().map((row) => row.name)).toContain(target);
      }
      const fired: string[] = [];
      const run = testWorkflow(
        flowOf(
          flavor,
          "v1",
          crashSwitch("charge", (step) => fired.push(step))
        ),
        { input: { orderId: ORDER }, now: T0 }
      );
      // The engine's crash ends the call right at the save, as the process exit does: the next call replays the
      // saved step, which neither runs it again nor fires the switch.
      run.crash({ step: "charge" });
      expect(await run.drive()).toMatchObject({
        status: "waiting",
        calls: 2,
        waits: [{ kind: "sleep" }],
      });
      expect(fired).toEqual([]);
      expect(run.journal().filter((row) => row.name === "charge")).toHaveLength(
        1
      );
    });
  });
}

test("conformance app: the child workflows end with their output on their own", async () => {
  for (const child of [childFlow, childFlowEffect]) {
    // biome-ignore lint/performance/noAwaitInLoops: one flavor after the other
    const outcome = await testWorkflow(child, {
      input: { orderId: ORDER },
      now: T0,
    }).drive();
    expect(outcome).toMatchObject({
      status: "completed",
      output: { child: ORDER },
    });
  }
});

test("conformance app: each code version serves the same workflow slugs", () => {
  for (const codeVersion of ["v1", "v2"] as const) {
    expect(
      workflowsFor(codeVersion, () => undefined).map((flow) => flow.slug)
    ).toEqual([...workflowSlugs]);
  }
});

test("conformance app: the configuration is read from the environment and refuses what it cannot run", () => {
  expect(readConfig({})).toMatchObject({
    mode: "serve",
    codeVersion: "v1",
    port: 3000,
    publicUrl: "http://localhost:3000/api/strait",
  });
  expect(
    readConfig({
      STRAIT_CONFORMANCE_MODE: "worker",
      STRAIT_CODE_VERSION: "v2",
      PORT: "4100",
      STRAIT_CONFORMANCE_CRASH_AFTER: "charge",
      STRAIT_CONFORMANCE_URL: "http://app:4100/api/strait",
    })
  ).toMatchObject({
    mode: "worker",
    codeVersion: "v2",
    port: 4100,
    crashAfter: "charge",
    publicUrl: "http://app:4100/api/strait",
  });
  expect(() => readConfig({ STRAIT_CONFORMANCE_MODE: "edge" })).toThrow(
    "STRAIT_CONFORMANCE_MODE"
  );
  expect(() => readConfig({ STRAIT_CODE_VERSION: "v3" })).toThrow(
    "STRAIT_CODE_VERSION"
  );
  expect(() => readConfig({ PORT: "http" })).toThrow("PORT");
});
