/**
 * The core suite every runtime runs (SDK-040 to 044, SDK-047, SDK-048, and the code version of SDK-152). It uses only the Web platform and
 * the SDK, never `bun:test` or a Node module, so the same bundle runs on Node, Bun, Deno, workerd and
 * edge-runtime. The workflow cases run the step API on the production core through `testWorkflow`, with Strait in
 * memory and a clock that moves only when the case says so. `runCoreSuite()` runs each case and reports `{ name, ok, error? }`; the runner in each
 * `test/runtimes/<runtime>.test.ts` turns the reports into one test per case.
 */
import { Clock, Duration, Effect, Fiber, ManagedRuntime, Schema } from "effect";
import vectors from "../../contracts/testdata/signing-vectors.json" with {
  type: "json",
};
import { createClient } from "../../src/client/promise";
import type { ServeJob } from "../../src/serve";
import { serve } from "../../src/serve";
import { testWorkflow } from "../../src/testing/index";
import type { SignatureInput } from "../../src/verify";
import { VerifierLive, verifySignature } from "../../src/verify";
import { defineError, defineWorkflow } from "../../src/workflow/index";

/** What one case reports. */
export type CaseReport = {
  readonly name: string;
  readonly ok: boolean;
  readonly error?: string;
};

const encoder = new TextEncoder();
const bytes = (text: string) => encoder.encode(text);

const check = (condition: boolean, message: string) => {
  if (!condition) {
    throw new Error(message);
  }
};

const toHex = (buffer: ArrayBuffer) =>
  Array.from(new Uint8Array(buffer), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");

const hmacKey = (secret: string, usages: KeyUsage[]) =>
  crypto.subtle.importKey(
    "raw",
    bytes(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    usages
  );

/** Signs a v2 job call straight on `crypto.subtle`, as the server's dispatcher does. */
const signV1 = async (
  secret: string,
  timestamp: string,
  runId: string,
  body: string
) =>
  `v1=${toHex(
    await crypto.subtle.sign(
      "HMAC",
      await hmacKey(secret, ["sign"]),
      bytes(`${timestamp}.${runId}.${body}`)
    )
  )}`;

const verifier = ManagedRuntime.make(VerifierLive);

const verify = (input: SignatureInput) =>
  verifier.runPromise(verifySignature(input));

const refusal = (input: SignatureInput) =>
  verifier
    .runPromise(Effect.flip(verifySignature(input)))
    .then((error) => error.reason);

const SECRET = "whsec_runtime_suite_secret";
const ENDPOINT = "https://app.example.com/api/strait?strait_job=echo";

/** A signed v2 job call, signed now. */
const signedCall = async (
  body: string,
  options: { readonly idempotencyKey?: string; readonly signed?: boolean } = {}
) => {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const runId = "run_runtime_suite";
  const headers = new Headers({
    "content-type": "application/json",
    "x-run-id": runId,
    "x-job-id": "job_runtime_suite",
    "x-attempt": "1",
    "strait-idempotency-key": options.idempotencyKey ?? "idem_runtime_suite",
    "x-strait-timestamp": timestamp,
  });
  if (options.signed !== false) {
    headers.set(
      "x-strait-signature",
      await signV1(SECRET, timestamp, runId, body)
    );
  }
  return new Request(ENDPOINT, { method: "POST", headers, body });
};

/** A signed describe call, as Strait sends it to ask what a deploy runs. */
const describeCall = async (options: { readonly signed?: boolean } = {}) => {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const runId = "dsc_01JF8Z3V6Q7RX2K9M4N5P6Q7R8";
  const body = '{"type":"describe"}';
  const headers = new Headers({
    "content-type": "application/json",
    "x-strait-call": "describe",
    "x-run-id": runId,
    "x-strait-timestamp": timestamp,
  });
  if (options.signed !== false) {
    headers.set(
      "x-strait-signature",
      await signV1(SECRET, timestamp, runId, body)
    );
  }
  return new Request(ENDPOINT, { method: "POST", headers, body });
};

type Seen = { readonly input: unknown; readonly idempotencyKey: string };

const echoJob = (seen: Seen[]): ServeJob<unknown, unknown> => ({
  slug: "echo",
  run: (input, ctx) => {
    seen.push({ input, idempotencyKey: ctx.idempotencyKey });
    return { echoed: input };
  },
});

const Order = Schema.Struct({
  sku: Schema.String,
  quantity: Schema.Number,
});

const cases: readonly {
  readonly name: string;
  readonly run: () => Promise<void>;
}[] = [
  {
    name: "createClient() takes its key as an option or from the environment, and says so without one",
    run: async () => {
      let url = "";
      const client = createClient({
        apiKey: "strait_runtime_suite",
        apiUrl: "https://api.example.com",
        fetch: (input) => {
          url = input instanceof Request ? input.url : String(input);
          return Promise.resolve(Response.json({ data: [], has_more: false }));
        },
      });
      await client.runs.list();
      check(url === "https://api.example.com/v2/runs", `it called ${url}`);
      const environment = (
        globalThis as {
          readonly process?: {
            readonly env?: Readonly<Record<string, string | undefined>>;
          };
        }
      ).process?.env;
      if (environment?.STRAIT_API_KEY !== undefined) {
        return;
      }
      let message = "";
      try {
        createClient();
      } catch (error) {
        message = String(error);
      }
      check(
        message.includes("apiKey option") && message.includes("STRAIT_API_KEY"),
        `without a key it said: ${message}`
      );
    },
  },
  {
    name: "signing: every vector of signing-vectors.json is accepted and every rejected entry is refused with its error",
    run: async () => {
      for (const vector of vectors.vectors) {
        // biome-ignore lint/performance/noAwaitInLoops: one vector at a time keeps the failure readable
        const verified = await verify({
          secrets: [vector.secret],
          timestamp: vector.timestamp,
          body: bytes(vector.body),
          signatures: [vector.signature_v1],
          now: Number(vector.timestamp),
        });
        check(
          verified.timestamp === Number(vector.timestamp),
          `vector ${vector.name}`
        );
      }
      for (const vector of vectors.run_vectors) {
        // biome-ignore lint/performance/noAwaitInLoops: one vector at a time keeps the failure readable
        const verified = await verify({
          secrets: [vector.secret],
          timestamp: vector.timestamp,
          runId: vector.run_id,
          body: bytes(vector.body),
          signatures: [vector.signature_v1],
          now: Number(vector.timestamp),
        });
        check(verified.runId === vector.run_id, `run vector ${vector.name}`);
        check(
          (await signV1(
            vector.secret,
            vector.timestamp,
            vector.run_id,
            vector.body
          )) === vector.signature_v1,
          `crypto.subtle signs run vector ${vector.name} as the server does`
        );
      }
      const rejected: readonly (SignatureInput & {
        readonly name: string;
        readonly error: string;
      })[] = [
        ...vectors.rejected.map((vector) => ({
          name: vector.name,
          error: vector.error,
          secrets: [vector.secret],
          timestamp: vector.timestamp,
          body: bytes(vector.body),
          signatures: [vector.signature_v1],
          now: vector.now,
        })),
        ...vectors.run_rejected.map((vector) => ({
          name: vector.name,
          error: vector.error,
          secrets: [vector.secret],
          timestamp: vector.timestamp,
          runId: vector.run_id,
          body: bytes(vector.body),
          signatures: [vector.signature_v1],
          now: vector.now,
        })),
      ];
      for (const vector of rejected) {
        // biome-ignore lint/performance/noAwaitInLoops: one vector at a time keeps the failure readable
        const reason = await refusal(vector);
        check(
          reason === vector.error,
          `rejected ${vector.name}: got ${reason}, want ${vector.error}`
        );
      }
    },
  },
  {
    name: "SDK-047: crypto.subtle HMAC-SHA256 signs and verifies, and the verifier refuses a one-byte change",
    run: async () => {
      check(
        typeof globalThis.crypto?.subtle?.verify === "function",
        "crypto.subtle.verify is missing"
      );
      const key = await hmacKey(SECRET, ["sign", "verify"]);
      const tag = await crypto.subtle.sign("HMAC", key, bytes("payload"));
      check(
        await crypto.subtle.verify("HMAC", key, tag, bytes("payload")),
        "verify refused its own tag"
      );
      check(
        !(await crypto.subtle.verify("HMAC", key, tag, bytes("payloaD"))),
        "verify accepted a changed message"
      );
      const timestamp = "1700000000";
      const body = '{"hello":"world"}';
      const signature = await signV1(SECRET, timestamp, "run_1", body);
      const reason = await refusal({
        secrets: [SECRET],
        timestamp,
        runId: "run_1",
        body: bytes('{"hello":"World"}'),
        signatures: [signature],
        now: 1_700_000_000,
      });
      check(reason === "bad_signature", `got ${reason}`);
    },
  },
  {
    name: "replay: the same signed call verifies again inside the window (no nonce store)",
    run: async () => {
      const timestamp = "1700000000";
      const body = '{"n":1}';
      const input = {
        secrets: [SECRET],
        timestamp,
        runId: "run_1",
        body: bytes(body),
        signatures: [await signV1(SECRET, timestamp, "run_1", body)],
        now: 1_700_000_100,
      } satisfies SignatureInput;
      await verify(input);
      await verify(input);
      check(
        (await refusal({ ...input, now: 1_700_000_301 })) === "stale",
        "a call past the window was not refused as stale"
      );
    },
  },
  {
    name: "serve: a signed job call runs the job once and answers its output; an unsigned call gets 401 and runs nothing",
    run: async () => {
      const seen: Seen[] = [];
      const handler = serve({ jobs: [echoJob(seen)], signingSecret: SECRET });
      const answer = await handler(await signedCall('{"sku":"abc"}'));
      check(answer.status === 200, `status ${answer.status}`);
      check(
        (await answer.text()) === '{"echoed":{"sku":"abc"}}',
        "the answer is not the job output"
      );
      check(seen.length === 1, `the job ran ${seen.length} times`);
      const refused = await handler(
        await signedCall('{"sku":"abc"}', { signed: false })
      );
      check(refused.status === 401, `unsigned status ${refused.status}`);
      check(seen.length === 1, "the job ran for an unsigned call");
    },
  },
  {
    name: "serve: the same signed call sent twice runs twice with the same idempotency key",
    run: async () => {
      const seen: Seen[] = [];
      const handler = serve({ jobs: [echoJob(seen)], signingSecret: SECRET });
      const call = await signedCall('{"n":1}', { idempotencyKey: "idem_same" });
      const first = await handler(call.clone());
      const second = await handler(call);
      check(
        first.status === 200 && second.status === 200,
        `statuses ${first.status} and ${second.status}`
      );
      check(
        seen.length === 2 &&
          seen.every((entry) => entry.idempotencyKey === "idem_same"),
        "the two runs did not share the idempotency key"
      );
    },
  },
  {
    name: "schemas: a Standard Schema made from an Effect Schema passes good input to the job and refuses bad input with strait.invalid_input",
    run: async () => {
      const seen: unknown[] = [];
      const job: ServeJob<
        { readonly sku: string; readonly quantity: number },
        null
      > = {
        slug: "echo",
        input: Schema.toStandardSchemaV1(Order),
        run: (input) => {
          seen.push(input);
          return null;
        },
      };
      const handler = serve({ jobs: [job], signingSecret: SECRET });
      const good = await handler(
        await signedCall('{"sku":"abc","quantity":2}')
      );
      check(good.status === 200, `good input status ${good.status}`);
      const bad = await handler(
        await signedCall('{"sku":"abc","quantity":"two"}')
      );
      check(bad.status === 422, `bad input status ${bad.status}`);
      check(
        (await bad.text()).includes("strait.invalid_input"),
        "bad input was not refused as strait.invalid_input"
      );
      check(seen.length === 1, `the job ran ${seen.length} times`);
    },
  },
  {
    name: "SDK-152: serve() answers a signed describe call with sha256 of the canonical JSON of its definitions, no file read",
    run: async () => {
      const order: ServeJob<unknown, null> = {
        slug: "order",
        input: Schema.toStandardSchemaV1(Order),
        run: () => null,
      };
      // env: {} so the host the suite runs on gives no commit and no URL.
      const plain = serve({
        jobs: [echoJob([])],
        workflows: [defineWorkflow({ slug: "checkout" }, () => null)],
        signingSecret: SECRET,
        apiUrl: "https://api.example.com",
        env: {},
      });
      const answer = (await (await plain(await describeCall())).json()) as {
        readonly code_version: string;
        readonly url: unknown;
      };
      const canonical =
        '{"jobs":[{"input_schema":null,"result_schema":null,"slug":"echo"}],"workflows":[{"slug":"checkout"}]}';
      const expected = `sha256:${toHex(
        await crypto.subtle.digest("SHA-256", bytes(canonical))
      )}`;
      check(
        answer.code_version === expected,
        `code_version ${answer.code_version}, want ${expected}`
      );
      check(answer.url === null, `url ${String(answer.url)}`);
      const typed = serve({ jobs: [order], signingSecret: SECRET, env: {} });
      const described = (await (await typed(await describeCall())).json()) as {
        readonly jobs: readonly { readonly input_schema: { type?: string } }[];
      };
      check(
        described.jobs[0]?.input_schema.type === "object",
        "the job's input schema is not in the answer"
      );
      const unsigned = await typed(await describeCall({ signed: false }));
      check(unsigned.status === 401, `unsigned status ${unsigned.status}`);
    },
  },
  {
    name: "workflow steps: step.run runs once and step.sleep waits on the fake clock, with an input of an Effect Schema",
    run: async () => {
      let ran = 0;
      const flow = defineWorkflow(
        {
          slug: "charge",
          input: Schema.Struct({ total: Schema.NumberFromString }),
        },
        async (order, step) => {
          const fee = await step.run("fee", () => {
            ran += 1;
            return order.total + 1;
          });
          await step.sleep("cool-off", "10m");
          return { fee };
        }
      );
      const run = testWorkflow(flow, { total: "41" });
      const first = await run.drive();
      check(first.status === "waiting", `first call ${first.status}`);
      const early = await run.advance("9m");
      check(early.status === "waiting", `after 9m ${early.status}`);
      const done = await run.advance("1m");
      check(
        done.status === "completed" && done.output?.fee === 42,
        `after 10m ${done.status} ${JSON.stringify(done.output)}`
      );
      check(ran === 1, `the step ran ${ran} times`);
      const bad = await testWorkflow(flow, { total: 41 } as unknown as {
        readonly total: string;
      }).drive();
      check(
        bad.status === "dead_letter" &&
          bad.error?.type === "strait.invalid_input",
        `a bad input ended ${bad.status} ${bad.error?.type}`
      );
    },
  },
  {
    name: "workflow steps: step.waitForEvent gives null once the fake clock passes its timeout, and the payload of an event",
    run: async () => {
      const flow = defineWorkflow(
        { slug: "wait" },
        async (_input: unknown, step) => {
          const paid = await step.waitForEvent("paid", {
            event: "order.paid:ord_1",
            schema: Schema.Struct({ amount: Schema.Number }),
            timeout: "1h",
          });
          const shipped = await step.waitForEvent("shipped", {
            event: "order.shipped:ord_1",
            timeout: "1h",
          });
          return { amount: paid?.amount ?? null, shipped };
        }
      );
      const run = testWorkflow(flow);
      check((await run.drive()).status === "waiting", "the run did not wait");
      const paid = await run.sendEvent(
        { event: "order.paid:ord_1" },
        { amount: 5 }
      );
      check(paid.status === "waiting", `after the event ${paid.status}`);
      const timedOut = await run.advance("1h");
      check(
        timedOut.status === "completed" &&
          JSON.stringify(timedOut.output) === '{"amount":5,"shipped":null}',
        `after the timeout ${timedOut.status} ${JSON.stringify(timedOut.output)}`
      );
    },
  },
  {
    name: "workflow steps: a branch of step.all that throws a declared error with retry false ends the run failed with its type and data",
    run: async () => {
      const Declined = defineError("card_declined", {
        data: Schema.Struct({ code: Schema.String }),
        retry: false,
      });
      let tries = 0;
      const flow = defineWorkflow(
        { slug: "checks", errors: [Declined] },
        async (_input: unknown, step) =>
          step.all("checks", {
            ok: (branch) => branch.run("ok", () => true),
            declined: (branch) =>
              branch.run("decline", () => {
                tries += 1;
                throw new Declined({ code: "fraud" });
              }),
          })
      );
      const outcome = await testWorkflow(flow).drive();
      check(
        outcome.status === "failed" && outcome.reason === "non_retryable",
        `the run ended ${outcome.status} ${outcome.reason}`
      );
      check(
        outcome.error?.type === "card_declined" &&
          JSON.stringify(outcome.error.data) === '{"code":"fraud"}',
        `the error ${JSON.stringify(outcome.error)}`
      );
      check(tries === 1, `the branch ran ${tries} times`);
    },
  },
  {
    name: "SDK-048: fibers run concurrently, join, and interrupt",
    run: () =>
      Effect.runPromise(
        Effect.gen(function* () {
          // Counted, not timed, so a slow machine cannot fail it: when the first sleep ends, all three must have begun.
          let begun = 0;
          const begunAtEnd: number[] = [];
          const sleeper = (result: number) =>
            Effect.gen(function* () {
              begun += 1;
              yield* Effect.sleep(Duration.millis(40));
              begunAtEnd.push(begun);
              return result;
            });
          const results = yield* Effect.all(
            [sleeper(1), sleeper(2), sleeper(3)],
            { concurrency: "unbounded" }
          );
          check(results.join() === "1,2,3", `results ${results.join()}`);
          check(
            begunAtEnd.join() === "3,3,3",
            `three sleeps did not overlap: ${begunAtEnd.join()} had begun when each ended`
          );
          const fiber = yield* Effect.forkChild(
            Effect.as(Effect.sleep(Duration.millis(5)), "joined")
          );
          check((yield* Fiber.join(fiber)) === "joined", "join lost the value");
          const forever = yield* Effect.forkChild(Effect.never);
          yield* Fiber.interrupt(forever);
        })
      ),
  },
  {
    name: "SDK-048: Clock reads the runtime's time and Effect.sleep waits on it",
    run: () => {
      const wall = Date.now();
      return Effect.runPromise(
        Effect.gen(function* () {
          const before = yield* Clock.currentTimeMillis;
          check(
            Math.abs(before - wall) < 1000,
            "Clock is not the runtime's time"
          );
          yield* Effect.sleep(Duration.millis(25));
          const after = yield* Clock.currentTimeMillis;
          check(after - before >= 20, `slept ${after - before} ms, want 25`);
        })
      );
    },
  },
  {
    name: "SDK-048: Schema decodes, encodes and reports a failure the same way",
    run: () =>
      Effect.runPromise(
        Effect.gen(function* () {
          const decoded = yield* Schema.decodeUnknownEffect(
            Schema.fromJsonString(Order)
          )('{"sku":"abc","quantity":2}');
          check(
            decoded.sku === "abc" && decoded.quantity === 2,
            "decode changed the value"
          );
          const encoded = yield* Schema.encodeEffect(
            Schema.fromJsonString(Order)
          )(decoded);
          check(encoded === '{"sku":"abc","quantity":2}', `encoded ${encoded}`);
          const failure = yield* Effect.flip(
            Schema.decodeUnknownEffect(Order)({ sku: "abc", quantity: "two" })
          );
          check(
            failure.message.includes("quantity"),
            `the failure does not name the path: ${failure.message}`
          );
        })
      ),
  },
];

/** The case names, in order, so a runner can declare its tests before the suite runs. */
export const CASE_NAMES: readonly string[] = cases.map((entry) => entry.name);

/** Runs every case in order and reports each one; never rejects. */
export const runCoreSuite = async (): Promise<readonly CaseReport[]> => {
  const reports: CaseReport[] = [];
  for (const entry of cases) {
    try {
      // biome-ignore lint/performance/noAwaitInLoops: the cases share the runtime's clock, so they run one at a time
      await entry.run();
      reports.push({ name: entry.name, ok: true });
    } catch (error) {
      reports.push({
        name: entry.name,
        ok: false,
        error:
          error instanceof Error
            ? `${error.name}: ${error.message}`
            : String(error),
      });
    }
  }
  return reports;
};
