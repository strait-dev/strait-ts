/**
 * Runs one surface of the SDK with planted secrets, as a process of its own: `bun surface.ts <surface> <report file>`.
 * The process prints nothing itself, so all of its output is what the SDK printed. What reached the other sinks goes to
 * the report file.
 */
import { writeFileSync } from "node:fs";
import { inspect } from "node:util";
import { create } from "@bufbuild/protobuf";
import { Code } from "@connectrpc/connect";
import { serve as bunServe } from "bun";
import { Effect, Logger, References, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { FetchHttpClient } from "effect/http";
import { withStrait } from "../../src/ai/index";
import { makeClient } from "../../src/effect/index";
import type { JobId, RunId } from "../../src/index";
import {
  createClient,
  defineError,
  defineJob,
  defineTool,
  defineWorkflow,
} from "../../src/index";
import { serve } from "../../src/serve/index";
import { toNextPagesHandler } from "../../src/serve/next-pages";
import type { TaskAssignment } from "../../src/worker/_generated/worker/v1/worker_pb";
import {
  ErrorCode,
  TaskAssignmentSchema,
} from "../../src/worker/_generated/worker/v1/worker_pb";
import { createWorker } from "../../src/worker/index";
import type * as Wire from "../../src/workflow/protocol/wire";
import type { CallOptions } from "../serve/harness";
import { signedRequest } from "../serve/harness";
import { goldenServer, makeFakeGateway, server } from "../worker/fake-gateway";
import { sendOnStream } from "../workflow/stream-gateway";
import type { Sink } from "./planted";
import { PLANTED, SINKS } from "./planted";

const [, , surface = "", reportFile = ""] = process.argv;

const ran: string[] = [];
const sinks: Record<Sink, string[]> = {
  "run logs": [],
  notices: [],
  "debug log": [],
  errors: [],
};

const RUN = "run_01h455vb4pex5vsknk084sn02q";
const { input, output, header } = PLANTED;

/** The answer to a save: each step got in, in the state it was sent. */
const savedAs = (body: string): string => {
  const { steps = [] } = JSON.parse(body) as {
    readonly steps?: readonly { readonly state: string }[];
  };
  return JSON.stringify({
    saved: steps.map(({ state }) => ({ fresh: true, state })),
  });
};

/** Strait's API: takes everything a run sends, and keeps the log lines. */
const api = bunServe({
  port: 0,
  fetch: async (request) => {
    const text = await request.text();
    const { pathname } = new URL(request.url);
    if (pathname.endsWith("/steps")) {
      return new Response(savedAs(text));
    }
    if (pathname.startsWith("/v2/sdk/") && text !== "") {
      const { events = [] } = JSON.parse(text) as {
        readonly events?: readonly { readonly type?: string }[];
      };
      for (const event of events) {
        if (event.type === "log") {
          sinks["run logs"].push(JSON.stringify(event));
        }
      }
    }
    return Response.json({ status: "ok" });
  },
});
api.unref();
const apiUrl = `http://localhost:${api.port}`;

/** Runs one thing the SDK does, and keeps the error it gives to the customer as `console.log` would show it. */
const doing = async (what: string, act: () => unknown): Promise<void> => {
  try {
    await act();
  } catch (error) {
    sinks.errors.push(inspect(error, { depth: 10 }));
  }
  ran.push(what);
};

const Input = Schema.Struct({
  text: Schema.String,
  count: Schema.optionalKey(Schema.Number),
});
const Refused = defineError("refused", {
  data: Schema.Struct({ text: Schema.String }),
  retry: false,
});

/** An error of a library the job calls, which names the credentials that the SDK knows. */
const leaky = (...known: readonly string[]) =>
  new Error(`401 from upstream, sent ${known.join(" and ")}`);

/** The jobs of a customer: each ends in another way, and none logs or prints by itself. */
const jobsWith = (known: readonly string[]) => [
  defineJob({ slug: "works", input: Input }, async () => ({ text: output })),
  defineJob({ slug: "throws", input: Input }, () => {
    throw leaky(...known);
  }),
  defineJob({ slug: "throws-an-object", input: Input }, () => {
    // biome-ignore lint/style/useThrowOnlyError: customers do, and the SDK must cope
    throw { headers: { authorization: known[0] } };
  }),
  defineJob({ slug: "declares", input: Input }, (given) => {
    throw new Refused({ text: given.text });
  }),
  defineJob(
    {
      slug: "bad-output",
      input: Input,
      output: Schema.Struct({ count: Schema.Number }),
    },
    async () => ({ count: output }) as unknown as { count: number }
  ),
  defineJob({ slug: "not-json", input: Input }, async () => ({
    text: output,
    big: 1n,
  })),
];
const ENDS = [
  "works",
  "throws",
  "throws-an-object",
  "declares",
  "bad-output",
  "not-json",
] as const;

const workflowsWith = (known: readonly string[]) => [
  defineWorkflow({ slug: "flow" }, async (given: { text: string }, step) => {
    await step
      .run("caught", () => {
        throw leaky(...known);
      })
      .catch(() => undefined);
    await step.run("saved", () => ({ text: output, given }));
    throw leaky(...known, given.text);
  }),
];

/** The first call of a run of {@link workflowsWith}. */
const FLOW_CALL: Wire.Call = {
  protocol: "1.0",
  run_id: RUN,
  workflow: "flow",
  code_version: "v1",
  claim: 1,
  attempt: 1,
  idempotency_key: "ik_flow",
  budget_ms: 20_000,
  timeout_ms: 60_000,
  input: { text: input },
  journal: [],
  steps: 0,
  limits: { inline_bytes: 32_768, steps: 1000, branches: 200 },
};

const worker = async (hearsNotices: boolean): Promise<void> => {
  const known = [
    PLANTED["API key"],
    PLANTED["signing secret"],
    PLANTED["worker signing secret"],
    PLANTED["run token"],
  ];
  const gateway = makeFakeGateway();
  const options = {
    apiKey: PLANTED["API key"],
    apiUrl,
    workerId: "worker-1",
    hostname: "test",
    metadata: { team: header },
    reconnect: { initialDelay: 1, maxDelay: 2, jitter: 0, maxAttempts: 2 },
    // Left out, a notice goes where the SDK sends it by itself.
    onNotice: hearsNotices
      ? (notice: unknown) => {
          sinks.notices.push(inspect(notice, { depth: 10 }));
        }
      : undefined,
  };
  const handle = createWorker({
    ...options,
    transport: gateway.transport,
    jobs: jobsWith(known),
    workflows: workflowsWith(known),
    codeVersion: "v1",
    tools: [
      defineTool(
        {
          name: "look-up",
          input: Input,
          output: Schema.Struct({ count: Schema.Number }),
        },
        () => ({ count: output }) as unknown as { count: number }
      ),
    ],
  });
  const started = handle.start();
  const stream = await gateway.nextStream();
  await stream.next("registration");
  stream.connect(goldenServer("connected_workflows"));
  await started;

  const golden = goldenServer("task_assignment_job").payload
    .value as TaskAssignment;
  let calls = 0;
  const call = async (jobSlug: string, payload: unknown): Promise<void> => {
    calls += 1;
    stream.send(
      server({
        payload: {
          case: "taskAssignment",
          value: create(TaskAssignmentSchema, {
            ...golden,
            jobSlug,
            assignmentId: `019b1c5e-7d3a-7c21-9f00-${String(calls).padStart(12, "0")}`,
            runTokenJwt: PLANTED["run token"],
            payloadJson: new TextEncoder().encode(JSON.stringify(payload)),
            metadata: { source: header },
            hmacSignature: "",
            hmacTimestamp: "",
          }),
        },
      })
    );
    const result = await stream.next("taskResult");
    ran.push(`${jobSlug}: ${result.status}`);
  };
  for (const slug of ENDS) {
    // biome-ignore lint/performance/noAwaitInLoops: one call at a time, so each result is of its call
    await call(slug, { text: input });
  }
  await call("works", { text: input, count: input });
  await call("no-such-job", { text: input });
  await call("look-up", { text: input });
  await call("look-up", { text: input, count: input });
  stream.send(goldenServer("error"));
  stream.send(goldenServer("drain"));
  await handle.stop();

  const [flow] = workflowsWith(known);
  if (flow !== undefined) {
    const { outcome } = await sendOnStream({
      call: FLOW_CALL,
      workflow: flow,
      token: PLANTED["run token"],
      apiUrl,
      save: (body) => Promise.resolve({ status: 200, body: savedAs(body) }),
      createWorker: (given) => createWorker({ ...given, ...options }),
    });
    ran.push(`workflow: ${outcome.outcome}`);
  }

  await doing("a call with a bad signature", async () => {
    const other = makeFakeGateway();
    const signed = createWorker({
      ...options,
      transport: other.transport,
      signingSecret: PLANTED["signing secret"],
      jobs: jobsWith(known),
    });
    const starting = signed.start();
    const line = await other.nextStream();
    await line.next("registration");
    line.connect();
    await starting;
    line.send(
      server({
        payload: {
          case: "taskAssignment",
          value: create(TaskAssignmentSchema, {
            ...golden,
            jobSlug: "works",
            runTokenJwt: PLANTED["run token"],
            payloadJson: new TextEncoder().encode(
              JSON.stringify({ text: input })
            ),
          }),
        },
      })
    );
    await line.next("taskResult");
    await signed.stop();
  });
  await doing("an unsigned workflow call", async () => {
    const other = makeFakeGateway();
    const checks = createWorker({
      ...options,
      transport: other.transport,
      workerSigningSecret: PLANTED["worker signing secret"],
      workflows: workflowsWith(known),
      codeVersion: "v1",
    });
    const starting = checks.start();
    const line = await other.nextStream();
    await line.next("registration");
    line.connect();
    await starting;
    line.send(goldenServer("task_assignment_workflow_call"));
    const { errorMessage } = await line.next("taskResult");
    sinks.errors.push(errorMessage);
    ran.push(`unsigned: ${errorMessage.split(":")[0]}`);
    await checks.stop();
  });
  await doing("a key the gateway refuses", async () => {
    const other = makeFakeGateway();
    const refused = createWorker({ ...options, transport: other.transport });
    const starting = refused.start();
    const line = await other.nextStream();
    line.end({
      code: Code.Unauthenticated,
      detail: { code: ErrorCode.AUTH_FAILED, message: "the key is not known" },
    });
    await starting;
  });
  await doing("a gateway that does not answer", async () => {
    const lost = createWorker({
      ...options,
      address: "http://127.0.0.1:1",
      signingSecret: PLANTED["signing secret"],
    });
    await lost.start();
  });
  await doing("options that cannot be read", () =>
    createWorker({ ...options, slots: -1 }).start()
  );
};

const serveSurface = async (): Promise<void> => {
  const known = [
    PLANTED["signing secret"],
    PLANTED["run token"],
    PLANTED["job secret"],
    header,
  ];
  const options = {
    signingSecret: PLANTED["signing secret"],
    apiUrl,
    env: { STRAIT_API_KEY: PLANTED["API key"] },
    jobs: jobsWith(known),
    workflows: workflowsWith(known),
    codeVersion: "v1",
  };
  const handler = serve(options);
  const send = async (
    what: string,
    sent: CallOptions,
    to = handler
  ): Promise<void> => {
    const response = await to(
      await signedRequest({
        secret: PLANTED["signing secret"],
        runToken: PLANTED["run token"],
        body: JSON.stringify({ text: input }),
        ...sent,
        headers: {
          "x-secret-upstream": PLANTED["job secret"],
          "x-previous-error": header,
          "x-custom": header,
          ...sent.headers,
        },
      })
    );
    await response.text();
    ran.push(`${what}: ${response.status}`);
  };
  for (const slug of ENDS) {
    // biome-ignore lint/performance/noAwaitInLoops: one call at a time, so the report is in order
    await send(slug, { job: slug });
  }
  await send("bad input", {
    job: "works",
    body: JSON.stringify({ text: input, count: input }),
  });
  await send("not JSON", { job: "works", body: `{"text": ${input}` });
  await send("unknown job", { job: "no-such-job" });
  await send("bad signature", { job: "works", signature: `v1=${header}` });
  await send("another secret", { job: "works", secret: "whsec_other" });
  const workflowCall = {
    runId: RUN,
    idempotencyKey: "ik_flow",
    contentType: "application/vnd.strait.workflow-call+json",
  };
  await send("workflow", { ...workflowCall, body: JSON.stringify(FLOW_CALL) });
  await send("workflow with a bad call", {
    ...workflowCall,
    body: JSON.stringify({ ...FLOW_CALL, journal: [{ name: input }] }),
  });
  await send(
    "development without a secret",
    { job: "throws", signature: null },
    serve({
      ...options,
      signingSecret: undefined,
      env: { NODE_ENV: "development" },
    })
  );
  await doing("no secret in production", () =>
    serve({ ...options, signingSecret: undefined, env: {} })
  );
  // A JSON parser took the raw body: the one place where serve() writes to the console itself.
  await toNextPagesHandler(options)(
    {
      method: "POST",
      url: "/api/strait?strait_job=works",
      headers: { "x-run-token": PLANTED["run token"], "x-custom": header },
      body: { text: input },
      readableEnded: true,
    } as never,
    { setHeader: () => undefined, end: () => undefined } as never
  );
  ran.push("a parsed body on Next.js Pages");
};

const client = async (): Promise<void> => {
  const job = { job_id: "job_1" as JobId };
  const run = { run_id: "run_1" as RunId };
  const body = { payload: { text: input } };
  const answers: Readonly<Record<string, () => Response | Promise<Response>>> =
    {
      "a refusal that repeats the input": () =>
        Response.json(
          {
            error: {
              code: "validation_error",
              message: `${input} is not valid`,
            },
            request_id: "req_1",
          },
          { status: 400 }
        ),
      "an error page": () => new Response(`<p>${output}</p>`, { status: 502 }),
      "an answer of another shape": () =>
        Response.json({
          id: "run_1",
          status: output,
          created_at: { at: output },
        }),
      "an answer that is not JSON": () => new Response(output),
      "a network failure": () =>
        Promise.reject(
          new TypeError(`fetch failed for Bearer ${PLANTED["API key"]}`)
        ),
      "a busy server": () => new Response(output, { status: 503 }),
    };
  for (const [what, answer] of Object.entries(answers)) {
    const options = {
      apiUrl: "https://api.strait.test",
      apiKey: PLANTED["API key"],
      headers: { "x-custom": header },
      retry: { maxRetries: 1, maxDelay: 1 },
    };
    const fetch = async () => answer();
    const promises = createClient({ ...options, fetch });
    // biome-ignore lint/performance/noAwaitInLoops: one call at a time, so the report is in order
    await doing(`trigger: ${what}`, () =>
      promises.jobs.trigger({ path: job, body })
    );
    await doing(`get: ${what}`, () => promises.runs.get({ path: run }));
    // Without retries, or it would try a stream that fails for a minute and more.
    const once = createClient({ ...options, retry: { maxRetries: 0 }, fetch });
    await doing(`subscribe: ${what}`, async () => {
      for await (const message of once.subscribe(run.run_id)) {
        ran.push(typeof message);
        break;
      }
    });
    // Only a program of the Effect API can turn the debug log on.
    const program = Effect.gen(function* () {
      const effects = yield* makeClient(options);
      return yield* effects.jobs.trigger({ path: job, body });
    }).pipe(
      Effect.provide([
        FetchHttpClient.layer,
        SecureRandom.layerWebCrypto,
        Logger.layer([
          Logger.map(Logger.formatJson, (line) => {
            sinks["debug log"].push(line);
          }),
        ]),
      ]),
      Effect.provideService(FetchHttpClient.Fetch, fetch as never),
      Effect.provideService(References.MinimumLogLevel, "All")
    );
    await doing(`trigger in Effect: ${what}`, () => Effect.runPromise(program));
  }
  const usable = createClient({
    apiUrl,
    apiKey: PLANTED["API key"],
    headers: { "x-custom": header },
  });
  await doing("an input the contract refuses", () =>
    usable.jobs.trigger({
      path: job,
      body: { payload: 1, priority: input } as never,
    })
  );
  await doing("a base URL that cannot be read", () =>
    createClient({ apiUrl: "not a url", apiKey: PLANTED["API key"] })
  );
};

const ai = async (): Promise<void> => {
  const usage = {
    inputTokens: { total: 1 },
    outputTokens: { total: 1 },
  };
  const model = (fails: boolean) =>
    ({
      specificationVersion: "v3",
      provider: "test",
      modelId: "test",
      supportedUrls: {},
      doGenerate: () => {
        if (fails) {
          return Promise.reject(
            leaky(PLANTED["run token"], PLANTED["job secret"])
          );
        }
        return Promise.resolve({
          content: [
            { type: "text", text: output },
            {
              type: "tool-call",
              toolCallId: "tc_1",
              toolName: "search",
              input: JSON.stringify({ query: input }),
            },
          ],
          finishReason: { unified: "tool-calls", raw: undefined },
          warnings: [],
          usage,
        });
      },
      doStream: async () => ({
        stream: new ReadableStream({
          start: (controller) => {
            controller.enqueue({ type: "text-delta", id: "1", delta: output });
            controller.close();
          },
        }),
      }),
    }) as never;
  const prompt = {
    prompt: [{ role: "user", content: [{ type: "text", text: input }] }],
    headers: { "x-custom": header },
  } as never;
  interface Model {
    readonly doGenerate: (options: never) => Promise<unknown>;
    readonly doStream: (
      options: never
    ) => Promise<{ readonly stream: ReadableStream<unknown> }>;
  }
  const job = (fails: boolean) =>
    defineJob({ slug: "ask", input: Input }, async (_input, ctx) => {
      const wrapped = withStrait(model(fails), ctx) as unknown as Model;
      const { stream } = await wrapped.doStream(prompt);
      await new Response(
        stream.pipeThrough(
          new TransformStream({
            transform: (_chunk, controller) => {
              controller.enqueue(new Uint8Array(1));
            },
          })
        ) as ReadableStream<Uint8Array>
      ).arrayBuffer();
      await wrapped.doGenerate(prompt);
      return { ok: true };
    });
  for (const fails of [false, true]) {
    const handler = serve({
      jobs: [job(fails)],
      signingSecret: PLANTED["signing secret"],
      apiUrl,
      env: {},
    });
    // biome-ignore lint/performance/noAwaitInLoops: one call at a time, so the report is in order
    const response = await handler(
      await signedRequest({
        job: "ask",
        secret: PLANTED["signing secret"],
        runToken: PLANTED["run token"],
        body: JSON.stringify({ text: input }),
        headers: { "x-secret-upstream": PLANTED["job secret"] },
      })
    );
    await response.text();
    ran.push(`ask: ${response.status}`);
  }
};

/** Prints two planted values itself: the search must find them, on both streams. */
const canary = (): Promise<void> => {
  console.log({
    deep: { headers: { authorization: `Bearer ${PLANTED["API key"]}` } },
  });
  console.error(new Error(`cut ${PLANTED["run token"].slice(5)}`));
  ran.push("canary");
  return Promise.resolve();
};

const surfaces: Readonly<Record<string, () => Promise<void>>> = {
  worker: () => worker(true),
  "worker without onNotice": () => worker(false),
  serve: serveSurface,
  client,
  ai,
  canary,
};

await surfaces[surface]?.();
// What the SDK sends or prints after its call returned.
await new Promise((resolve) => setTimeout(resolve, 200));
writeFileSync(
  reportFile,
  JSON.stringify({
    ran,
    ...Object.fromEntries(SINKS.map((sink) => [sink, sinks[sink]])),
  })
);
process.exit(0);
