/** What `serve()` logs of a failed attempt, and what it answers for a value that is no Error or no JSON. */
import { expect, test } from "bun:test";
import { Schema } from "effect";
import { defineJob, defineWorkflow } from "../../src/index";
import type { AnyServeJob, LogEntry } from "../../src/serve";
import { serve } from "../../src/serve";
import type { CallOptions } from "./harness";
import { RUN_TOKEN, SECRET, signedRequest } from "./harness";

const called = async (
  run: AnyServeJob["run"] | AnyServeJob,
  options: CallOptions = {}
) => {
  const entries: LogEntry[] = [];
  const job = typeof run === "function" ? { slug: "print", run } : run;
  const handler = serve({
    jobs: [job],
    signingSecret: SECRET,
    logger: (entry) => entries.push(entry),
  });
  const response = await handler(
    await signedRequest({ job: "print", ...options })
  );
  return { entries, status: response.status, body: await response.text() };
};
const throwing = (value: unknown) => () => {
  throw value;
};

test("a job that throws is one entry, with its stack", async () => {
  const { entries, status } = await called(throwing(new Error("no paper")), {
    headers: { "x-attempt": "2" },
  });
  expect(status).toBe(500);
  expect(entries).toEqual([
    {
      level: "error",
      event: "attempt_failed",
      message: 'The job "print" failed: no paper',
      runId: "run_01J9Z3V6Q7RUN",
      slug: "print",
      attempt: 2,
      code: "strait.job_failed",
      stack: expect.stringContaining("log.test.ts"),
    },
  ]);
});

test("a thrown object is readable in the log and in the answer, without the secrets", async () => {
  const secret = "job-secret-1234";
  const { entries, body } = await called(
    throwing({ why: "no paper", secret, token: RUN_TOKEN }),
    { headers: { "x-secret-printer": secret } }
  );
  for (const text of [body, JSON.stringify(entries)]) {
    expect(text).toContain("no paper");
    expect(text).not.toContain(secret);
    expect(text).not.toContain(RUN_TOKEN);
    expect(text).not.toContain("[object");
  }
});

test("the values of the input and of a header are cut, and the error of the attempt before is not", async () => {
  const { entries } = await called(
    throwing(new Error("ada@example.com sent tenant-12345: no paper left")),
    {
      headers: {
        "x-tenant": "tenant-12345",
        "x-previous-error": "no paper left",
      },
    }
  );
  expect(entries[0]?.message).toBe(
    'The job "print" failed: [input] sent [header]: no paper left'
  );
});

test("an output that is not JSON says where, and an input that does not match which field", async () => {
  const output = await called(() => ({ items: [Number.NaN] }));
  expect(output.status).toBe(422);
  expect(output.body).toContain("output.items[0]");
  expect(output.entries[0]?.code).toBe("strait.not_json");
  const input = await called(
    defineJob(
      { slug: "print", input: Schema.Struct({ to: Schema.Number }) },
      () => Promise.resolve(1)
    )
  );
  expect(input.entries[0]).toMatchObject({
    code: "strait.invalid_input",
    message: expect.stringContaining("at: to"),
  });
});

test("a call past its deadline is an entry, and a call that nobody signed is none", async () => {
  const late = await called(() => new Promise(() => undefined), {
    deadline: new Date(Date.now() + 40),
  });
  expect(late.entries.map(({ code }) => code)).toEqual([
    "strait.deadline_exceeded",
  ]);
  const unsigned = await called(() => 1, { signature: null });
  expect(unsigned.status).toBe(401);
  expect(unsigned.entries).toEqual([]);
});

test("a workflow call that fails is one entry with its name", async () => {
  const entries: LogEntry[] = [];
  const handler = serve({
    workflows: [
      defineWorkflow({ slug: "flow" }, () => {
        throw new Error("no paper");
      }),
    ],
    signingSecret: SECRET,
    apiUrl: "https://api.example.com",
    codeVersion: "v1",
    logger: (entry) => entries.push(entry),
  });
  const response = await handler(
    await signedRequest({
      runId: "run_01h455vb4pex5vsknk084sn02q",
      idempotencyKey: "ik_flow",
      contentType: "application/vnd.strait.workflow-call+json",
      body: JSON.stringify({
        protocol: "1.0",
        run_id: "run_01h455vb4pex5vsknk084sn02q",
        workflow: "flow",
        code_version: "v1",
        claim: 1,
        attempt: 1,
        idempotency_key: "ik_flow",
        budget_ms: 20_000,
        timeout_ms: 60_000,
        input: {},
        journal: [],
        steps: 0,
        limits: { inline_bytes: 32_768, steps: 1000, branches: 200 },
      }),
    })
  );
  expect(response.status).toBe(200);
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({
    message: 'The workflow "flow" failed: no paper',
    slug: "flow",
  });
});
