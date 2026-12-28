/**
 * Signed workflow calls: every case of the server's `signed-calls.json` on a whole worker, and what a worker with the
 * secret must hold to besides: no code of the customer runs for a call it refuses, one call runs once, a secret can
 * rotate, jobs keep their own secret, and no secret is in what it says.
 */
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { MessageInitShape } from "@bufbuild/protobuf";
import { create, fromBinary, toBinary } from "@bufbuild/protobuf";
import { Code } from "@connectrpc/connect";
import { CryptoHasher, sleep } from "bun";
import { Effect, Redacted } from "effect";
import { VerifierLive } from "../../src/verify/index";
import type { LogEntry, WorkerHandle, WorkerOptions } from "../../src/worker";
import { createWorker } from "../../src/worker";
import type { TaskAssignment } from "../../src/worker/_generated/worker/v1/worker_pb";
import {
  FailureReason,
  RunKind,
  TaskAssignmentSchema,
} from "../../src/worker/_generated/worker/v1/worker_pb";
import { signedCalls } from "../../src/worker/signed-call";
import { defineWorkflow } from "../../src/workflow";
import { rejection } from "../client/flavors";
import type { FakeStream } from "./fake-gateway";
import { goldenServer, makeFakeGateway, server } from "./fake-gateway";

interface Vector {
  readonly answer: string;
  readonly assignment: string;
  readonly body?: string;
  readonly name: string;
  readonly now: number;
  readonly secrets: readonly string[];
}

const { cases } = JSON.parse(
  readFileSync(
    join(
      import.meta.dir,
      "../../contracts/protocol/worker/v1/testdata/signed-calls.json"
    ),
    "utf8"
  )
) as { readonly cases: readonly Vector[] };

const bytesOf = (base64: string) =>
  new Uint8Array(Buffer.from(base64, "base64"));
const assignmentIn = (base64: string): TaskAssignment =>
  fromBinary(TaskAssignmentSchema, bytesOf(base64));

const SECRET = "whsec_of_the_workers_5b1d7c0e92a84f36";
const OLD = "whsec_of_the_workers_before_71e0c4d2a9";
const JOBS = "whsec_of_the_jobs_c3a8f6e1204b7d95";
const VARIABLE = "STRAIT_WORKER_SIGNING_SECRET";
const RUN = "run_01h455vb4pex5vsknk084sn02q";

const workers: WorkerHandle[] = [];
const before = process.env[VARIABLE];
afterEach(async () => {
  setSystemTime();
  if (before === undefined) {
    delete process.env[VARIABLE];
  } else {
    process.env[VARIABLE] = before;
  }
  await Promise.all(workers.splice(0).map((worker) => worker.stop()));
});

/** A connected worker that serves the workflow of the vectors, and what ran, was logged and was noticed on it. */
const connected = async (options: Partial<WorkerOptions> = {}) => {
  const gateway = makeFakeGateway();
  const ran: unknown[] = [];
  const said: string[] = [];
  const entries: LogEntry[] = [];
  const worker = createWorker({
    apiKey: "sk_test_worker",
    transport: gateway.transport,
    apiUrl: "http://127.0.0.1:1",
    reconnect: { initialDelay: 1, maxDelay: 1, jitter: 0 },
    codeVersion: "9f2c1ab",
    workflows: [
      defineWorkflow({ slug: "send-invoice" }, (input: unknown) => {
        ran.push(input);
        return { sent: true };
      }),
    ],
    logger: (entry) => {
      entries.push(entry);
      said.push(JSON.stringify(entry));
    },
    onNotice: (notice) => said.push(JSON.stringify(notice)),
    ...options,
  });
  workers.push(worker);
  const starting = worker.start();
  const stream = await gateway.nextStream();
  const registration = await stream.next("registration");
  stream.connect();
  await starting;
  return { entries, gateway, ran, registration, said, stream, worker };
};

const send = (stream: FakeStream, value: TaskAssignment) =>
  stream.send(server({ payload: { case: "taskAssignment", value } }));

type Init = MessageInitShape<typeof TaskAssignmentSchema>;

/** The call of a run of `send-invoice`, not signed. */
const callOf = (over: Init = {}): TaskAssignment =>
  create(TaskAssignmentSchema, {
    runId: RUN,
    assignmentId: "a-1",
    attempt: 1,
    claimGeneration: 1n,
    runKind: RunKind.WORKFLOW,
    idempotencyKey: "run-key",
    runTokenJwt: "run-token-0123456789",
    payloadJson: new TextEncoder().encode('{"customer":"c_1"}'),
    timeoutMs: 60_000n,
    workflowCall: {
      workflow: "send-invoice",
      codeVersion: "9f2c1ab",
      budgetMs: 30_000n,
      limits: { inlineBytes: 32_768, steps: 1000, branches: 200 },
    },
    ...over,
  } as Init);

/** `v1=` and the HMAC-SHA256 of the timestamp, the run id and the bytes, with dots between. */
const signV1 = (
  secret: string,
  timestamp: string,
  runId: string,
  body: Uint8Array
): string =>
  `v1=${new CryptoHasher("sha256", secret).update(`${timestamp}.${runId}.`).update(body).digest("hex")}`;

/** What Strait sends of a call: its ids, and its bytes with a signature of each secret. */
const signed = (
  call: TaskAssignment,
  secrets: readonly string[] = [SECRET],
  over: Init = {}
): TaskAssignment => {
  const body = toBinary(TaskAssignmentSchema, call);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const [now = "", old = ""] = secrets.map((secret) =>
    signV1(secret, timestamp, call.runId, body)
  );
  const { assignmentId, attempt, claimGeneration, runId, runKind } = call;
  return create(TaskAssignmentSchema, {
    runId,
    assignmentId,
    attempt,
    claimGeneration,
    runKind,
    signedCall: { body, timestamp, signature: now, previousSignature: old },
    ...over,
  } as Init);
};

const UNSIGNED = /^unsigned: /u;
const CUSTOMER = { customer: "c_1" };

describe("signed-calls.json", () => {
  test("has the cases this SDK knows", () => {
    expect(cases).toHaveLength(19);
  });

  for (const { answer, assignment, body, name, now, secrets } of cases) {
    test(`${name}: ${answer}`, async () => {
      setSystemTime(new Date(now * 1000));
      const got: unknown[] = [];
      const { entries, stream } = await connected({
        workerSigningSecret: secrets,
        workflows: [
          defineWorkflow(
            { slug: "send-invoice" },
            async (input: unknown, step) => {
              // The journal of the calls has this step, so its function does not run.
              const invoice = await step.run("create-invoice", () => "ran");
              got.push({ input, invoice });
              return { sent: true };
            }
          ),
        ],
      });
      const sent = assignmentIn(assignment);
      send(stream, sent);
      const result = await stream.next("taskResult");
      expect(result).toMatchObject({
        runId: sent.runId,
        assignmentId: sent.assignmentId,
        attempt: sent.attempt,
        claimGeneration: sent.claimGeneration,
      });
      if (answer === "run") {
        expect(result.workflowOutcome?.outcome).toBe("completed");
        expect(JSON.parse(new TextDecoder().decode(result.outputJson))).toEqual(
          {
            sent: true,
          }
        );
        expect(got).toEqual([
          { input: { customer: "héllo ✓" }, invoice: { id: "in_1" } },
        ]);
        return;
      }
      expect(result.status).toBe("failed");
      expect(result.failureReason).toBe(FailureReason.JOB_ERROR);
      expect(result.errorMessage).toStartWith(`${answer}: `);
      expect(result.workflowOutcome).toBeUndefined();
      expect(stream.all("stepSave")).toEqual([]);
      expect(got).toEqual([]);
      expect(entries.at(-1)).toMatchObject({
        level: "error",
        event: "attempt_failed",
        code: `strait.${answer}`,
        runId: sent.runId,
      });
    });

    if (body !== undefined) {
      test(`${name}: what runs is the body, whole`, async () => {
        setSystemTime(new Date(now * 1000));
        const read = signedCalls(secrets.map((each) => Redacted.make(each)));
        const call = await Effect.runPromise(
          read(assignmentIn(assignment)).pipe(Effect.provide(VerifierLive))
        );
        expect(call).toEqual(assignmentIn(body));
      });
    }
  }
});

describe("what a worker with the secret refuses besides", () => {
  const refusals: readonly (readonly [string, TaskAssignment, string])[] = [
    [
      "a workflow call that says it is a job",
      callOf({ runKind: RunKind.JOB }),
      "unsigned",
    ],
    [
      "a workflow call without its call",
      callOf({ workflowCall: undefined, jobSlug: "send-receipt" }),
      "unsigned",
    ],
    [
      "signed bytes of a workflow run that hold a job",
      signed(callOf({ workflowCall: undefined, jobSlug: "send-receipt" })),
      "invalid_call",
    ],
    [
      "a call with the secret of the jobs",
      signed(callOf(), [JOBS]),
      "invalid_signature",
    ],
    [
      "a signed call beside a job",
      signed(callOf(), ["whsec_other"], {
        jobSlug: "send-receipt",
        runKind: RunKind.JOB,
      }),
      "invalid_signature",
    ],
  ];
  for (const [what, call, reason] of refusals) {
    test(`${what}: ${reason}`, async () => {
      const { ran, stream } = await connected({
        workerSigningSecret: SECRET,
        signingSecret: JOBS,
        jobs: [{ slug: "send-receipt", run: () => ran.push("job") }],
      });
      send(stream, call);
      const result = await stream.next("taskResult");
      expect(result.errorMessage).toStartWith(`${reason}: `);
      expect(ran).toEqual([]);
    });
  }

  test("a timestamp that is no number, though it was signed: stale_signature", async () => {
    const { ran, stream } = await connected({ workerSigningSecret: SECRET });
    const call = callOf();
    const body = toBinary(TaskAssignmentSchema, call);
    const signature = signV1(SECRET, "soon", RUN, body);
    send(
      stream,
      signed(call, [SECRET], {
        signedCall: { body, timestamp: "soon", signature },
      })
    );
    const result = await stream.next("taskResult");
    expect(result.errorMessage).toStartWith("stale_signature: ");
    expect(ran).toEqual([]);
  });

  test("an unsigned call says what to do about it", async () => {
    const { stream } = await connected({ workerSigningSecret: SECRET });
    send(stream, callOf());
    const { errorMessage } = await stream.next("taskResult");
    expect(errorMessage).toContain("make the signing secret of workers");
    expect(errorMessage).toContain(VARIABLE);
    expect(errorMessage).toContain("workerSigningSecret");
  });
});

describe("one call runs once", () => {
  test("the same call under another assignment id is a duplicate_call, and a new claim runs", async () => {
    const { ran, stream } = await connected({ workerSigningSecret: SECRET });
    const call = signed(callOf());
    send(stream, call);
    await stream.next("taskResult");
    send(
      stream,
      create(TaskAssignmentSchema, { ...call, assignmentId: "a-2" })
    );
    const again = await stream.next("taskResult");
    expect(again.assignmentId).toBe("a-2");
    expect(again.errorMessage).toStartWith("duplicate_call: ");
    expect(ran).toHaveLength(1);
    send(stream, signed(callOf({ assignmentId: "a-3", claimGeneration: 2n })));
    expect((await stream.next("taskResult")).status).toBe("success");
    expect(ran).toHaveLength(2);
  });

  test("a call that the gateway sends again while the worker holds it is acked and gets one answer", async () => {
    const { ran, stream } = await connected({ workerSigningSecret: SECRET });
    send(stream, signed(callOf()));
    send(stream, signed(callOf()));
    await stream.next("taskResult");
    await sleep(20);
    expect(stream.all("ack")).toHaveLength(2);
    expect(stream.all("taskResult")).toHaveLength(1);
    expect(ran).toHaveLength(1);
  });

  test("a refused call is not remembered: the true one with its claim still runs", async () => {
    const { ran, stream } = await connected({ workerSigningSecret: SECRET });
    send(stream, signed(callOf({ assignmentId: "a-0" }), ["whsec_other"]));
    expect((await stream.next("taskResult")).status).toBe("failed");
    send(stream, signed(callOf()));
    expect((await stream.next("taskResult")).status).toBe("success");
    expect(ran).toEqual([CUSTOMER]);
  });

  test("a call signed 300 s ahead stays a duplicate until its signature is too old", async () => {
    const start = 1_800_000_000_900;
    setSystemTime(new Date(start + 299_100));
    const call = signed(callOf());
    const read = signedCalls([Redacted.make(SECRET)]);
    const codeAt = (ms: number) => {
      setSystemTime(new Date(ms));
      return Effect.runPromise(
        read(call).pipe(
          Effect.match({
            onFailure: ({ code }) => code,
            onSuccess: () => "run",
          }),
          Effect.provide(VerifierLive)
        )
      );
    };
    expect(await codeAt(start)).toBe("run");
    // 10 minutes later the second of the timestamp has not passed yet.
    expect(await codeAt(start + 600_050)).toBe("strait.duplicate_call");
    expect(await codeAt(start + 601_100)).toBe("strait.stale_signature");
  });
});

describe("beside the check", () => {
  test("a refusal takes no slot: it is answered while every slot is busy", async () => {
    const done = Promise.withResolvers<void>();
    const { stream } = await connected({
      workerSigningSecret: SECRET,
      signingSecret: JOBS,
      slots: 1,
      workflows: [
        defineWorkflow({ slug: "send-invoice" }, async () => {
          await done.promise;
        }),
      ],
    });
    send(stream, signed(callOf()));
    send(stream, callOf({ assignmentId: "a-2" }));
    const refused = await stream.next("taskResult");
    expect(refused.assignmentId).toBe("a-2");
    done.resolve();
    expect((await stream.next("taskResult")).assignmentId).toBe("a-1");
  });

  test("a refusal whose stream broke is reported on the next one", async () => {
    const { gateway, stream } = await connected({
      workerSigningSecret: SECRET,
    });
    send(stream, callOf());
    await stream.next("taskResult");
    stream.end({ code: Code.Unavailable });
    const next = await gateway.nextStream();
    const { inFlightTasks } = await next.next("registration");
    expect(inFlightTasks).toHaveLength(1);
    expect(inFlightTasks[0]).toMatchObject({
      assignmentId: "a-1",
      status: "failed",
      failureReason: FailureReason.JOB_ERROR,
      errorMessage: expect.stringMatching(UNSIGNED),
    });
  });

  test("a worker with both secrets runs signed jobs and signed workflow calls", async () => {
    const { ran, stream } = await connected({
      signingSecret: JOBS,
      workerSigningSecret: SECRET,
      jobs: [{ slug: "send-receipt", run: () => "job" }],
    });
    const golden = goldenServer("task_assignment_job").payload
      .value as TaskAssignment;
    const timestamp = String(Math.floor(Date.now() / 1000));
    const job = (secret: string, assignmentId: string) =>
      create(TaskAssignmentSchema, {
        ...golden,
        assignmentId,
        hmacTimestamp: timestamp,
        hmacSignature: signV1(
          secret,
          timestamp,
          golden.runId,
          golden.payloadJson
        ),
      });
    send(stream, job(JOBS, "job-1"));
    expect((await stream.next("taskResult")).status).toBe("success");
    send(stream, signed(callOf()));
    expect((await stream.next("taskResult")).status).toBe("success");
    expect(ran).toEqual([CUSTOMER]);
    // Each secret is for its own calls.
    send(stream, job(SECRET, "job-2"));
    expect((await stream.next("taskResult")).status).toBe("failed");
  });
});

describe("a rotation", () => {
  const rotation = [
    ["the worker still has the old secret", OLD, [SECRET, OLD]],
    ["the worker has the new secret", SECRET, [SECRET, OLD]],
    ["the worker has both, Strait only the new one", [SECRET, OLD], [SECRET]],
    ["the worker has both, Strait only the old one", [SECRET, OLD], [OLD]],
  ] as const;
  for (const [what, held, signs] of rotation) {
    test(what, async () => {
      const { ran, stream } = await connected({ workerSigningSecret: held });
      send(stream, signed(callOf(), signs));
      expect((await stream.next("taskResult")).status).toBe("success");
      expect(ran).toEqual([CUSTOMER]);
    });
  }

  test("the old secret is refused once Strait signs with the new one only", async () => {
    const { ran, stream } = await connected({ workerSigningSecret: OLD });
    send(stream, signed(callOf()));
    const { errorMessage } = await stream.next("taskResult");
    expect(errorMessage).toStartWith("invalid_signature: ");
    expect(ran).toEqual([]);
  });
});

describe("the setting", () => {
  test("without a secret the worker does not ask for signed calls, and runs them as before", async () => {
    delete process.env[VARIABLE];
    const { ran, registration, stream } = await connected();
    expect(registration.readsSignedCalls).toBe(false);
    send(stream, callOf());
    expect((await stream.next("taskResult")).status).toBe("success");
    expect(ran).toEqual([CUSTOMER]);
  });

  test("the variable turns the check on, and the option comes before it", async () => {
    process.env[VARIABLE] = SECRET;
    const fromEnv = await connected();
    expect(fromEnv.registration.readsSignedCalls).toBe(true);
    send(fromEnv.stream, callOf());
    expect((await fromEnv.stream.next("taskResult")).errorMessage).toStartWith(
      "unsigned: "
    );
    const fromOption = await connected({ workerSigningSecret: OLD });
    send(fromOption.stream, signed(callOf(), [SECRET]));
    expect(
      (await fromOption.stream.next("taskResult")).errorMessage
    ).toStartWith("invalid_signature: ");
  });

  for (const [what, given] of [
    ["an empty text", ""],
    ["blanks", "  "],
    ["an empty list", []],
    ["a list of blanks", ["", " "]],
  ] as const) {
    test(`${what} does not turn the check off without a word`, async () => {
      const worker = createWorker({
        apiKey: "sk_test_worker",
        apiUrl: "http://127.0.0.1:1",
        transport: makeFakeGateway().transport,
        workerSigningSecret: given,
      });
      const error = await rejection(worker.start());
      expect(error).toMatchObject({ code: "worker_config_invalid" });
      expect(String(error)).toContain("workerSigningSecret");
      expect(String(error)).toContain(VARIABLE);
    });
  }

  test("a blank beside a secret is no secret", async () => {
    const { ran, stream } = await connected({
      workerSigningSecret: [SECRET, " "],
    });
    send(stream, signed(callOf(), [" "]));
    expect((await stream.next("taskResult")).errorMessage).toStartWith(
      "invalid_signature: "
    );
    expect(ran).toEqual([]);
  });

  test("the warning of unchecked calls is for jobs only once workflow calls are checked", async () => {
    const warned = async (options: Partial<WorkerOptions>) => {
      const { entries } = await connected(options);
      return entries.some(({ event }) => event === "unsigned_calls");
    };
    const jobs = [{ slug: "send-receipt", run: () => 1 }];
    expect(await warned({ workerSigningSecret: SECRET })).toBe(false);
    expect(await warned({ workerSigningSecret: SECRET, jobs })).toBe(true);
    expect(
      await warned({ workerSigningSecret: SECRET, jobs, signingSecret: JOBS })
    ).toBe(false);
  });

  test("no secret is in a log line, a notice or an answer, also when the code of the customer throws it", async () => {
    // Without the prefix of Strait, by which any secret is cut.
    const held = SECRET.slice(6);
    const inEnv = OLD.slice(6);
    process.env[VARIABLE] = inEnv;
    const { said, stream } = await connected({
      workerSigningSecret: held,
      workflows: [
        defineWorkflow({ slug: "send-invoice" }, () => {
          throw new Error(`upstream got ${held} and ${inEnv}`);
        }),
      ],
    });
    send(stream, callOf({ assignmentId: "a-0" }));
    send(stream, signed(callOf({ assignmentId: "a-1" }), ["whsec_other"]));
    send(stream, signed(callOf({ assignmentId: "a-2" }), [held]));
    const refused = [
      await stream.next("taskResult"),
      await stream.next("taskResult"),
    ];
    await stream.next("taskResult");
    expect(said.length).toBeGreaterThan(4);
    const text = `${said.join("\n")}${refused.map((each) => each.errorMessage).join("\n")}`;
    for (const part of [held, inEnv]) {
      expect(text).not.toContain(part);
    }
  });
});
