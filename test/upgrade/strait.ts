/**
 * Strait's side of the upgrade fixtures: it sends one call of a run to `serve()` or to a worker of an SDK, and writes
 * down everything that crosses the wire during the call, in the `exchange` format of
 * `contracts/protocol/workflow/v1/testdata/examples`. The recorder answers the client from the in-memory Strait; the
 * test answers it from the recording.
 */
import { serve as bunServe } from "bun";
import type { createWorker } from "../../src/worker/create";
import type { AnyWorkflow } from "../../src/workflow/authoring/types";
import type * as Wire from "../../src/workflow/protocol/wire";
import { signV1 } from "../serve/harness";
import { sendOnStream } from "../workflow/stream-gateway";
import type { OnRan } from "./workflows";

/** How a call reaches the code: `serve()` over HTTP, or a worker over its stream. */
export type Intake = "serve" | "worker";
export const INTAKES: readonly Intake[] = ["serve", "worker"];

/** The parts of an SDK the fixtures use. Both releases are given in this shape, so no type of one meets the other. */
export interface Sdk {
  readonly createWorker: unknown;
  readonly makeWorkflows: (ran: OnRan) => Readonly<Record<string, unknown>>;
  /** The option of `serve()` with the signing secret: `secret` in 0.7.2, `signingSecret` since 0.8.0. */
  readonly secretOption: "secret" | "signingSecret";
  readonly serve: unknown;
}

/** A step function that ran: what the code of the customer sees of its try. */
export interface Ran {
  readonly attempt: number;
  readonly idempotencyKey: string;
  readonly key: string;
  readonly name: string;
}

/** One message, or what happened between two, as the protocol examples write it. */
export interface Exchange {
  readonly body?: unknown;
  readonly from: "client" | "strait";
  readonly method?: string;
  readonly note?: string;
  readonly path?: string;
  readonly ran?: readonly Ran[];
  readonly schema?: string;
  readonly status?: number;
}

/** One call of a run: what Strait sends, what the client asks for meanwhile, and the outcome. */
export interface RecordedCall {
  readonly exchange: readonly Exchange[];
  /** What Strait did before it sent this call. */
  readonly note: string;
  /** The key of the code in `workflows-0.7.2.ts` and `workflows.ts`. */
  readonly workflow: string;
}

/** One recorded run, from its first call to its end and its cleanup. */
export interface Fixture {
  readonly calls: readonly RecordedCall[];
  readonly recorded_with: string;
  readonly title: string;
}

/** A request of the client, with its body parsed. */
export interface ClientRequest {
  readonly body?: unknown;
  readonly method: string;
  readonly path: string;
}

/** An answer of Strait, with its body as JSON. */
export interface StraitAnswer {
  readonly body: unknown;
  readonly status: number;
}

export type Answerer = (request: ClientRequest) => Promise<StraitAnswer>;

const SECRET = "whsec_upgrade_test_secret";
const PROTOCOL = "1.0";
const answerers = new Map<string, Answerer>();

const parsed = (text: string): { readonly body?: unknown } =>
  text === "" ? {} : { body: JSON.parse(text) };

const server = bunServe({
  port: 0,
  fetch: async (request) => {
    const token = (request.headers.get("authorization") ?? "").slice(
      "Bearer ".length
    );
    const answerer = answerers.get(token);
    if (answerer === undefined) {
      return new Response("unknown run token", { status: 401 });
    }
    if (request.headers.get("strait-protocol") !== PROTOCOL) {
      return new Response("the request names another protocol", {
        status: 400,
      });
    }
    const url = new URL(request.url);
    const answer = await answerer({
      method: request.method,
      path: `${url.pathname}${url.search}`,
      ...parsed(await request.text()),
    });
    return Response.json(answer.body, { status: answer.status });
  },
});
// The server must not keep a script alive.
server.unref();
const API_URL = `http://localhost:${server.port}`;

/** A save without the time its step took, the one field that differs between two runs of the same code. */
export const withoutTimes = (body: unknown): unknown => {
  const steps = (body as { readonly steps?: unknown } | undefined)?.steps;
  if (!Array.isArray(steps)) {
    return body;
  }
  return {
    ...(body as object),
    steps: steps.map(({ took_ms: took, ...step }: Record<string, unknown>) => {
      if (took !== undefined && !Number.isSafeInteger(took)) {
        throw new Error(`took_ms is ${String(took)}, not a whole number`);
      }
      return step;
    }),
  };
};

const schemasOf = (request: ClientRequest): readonly (string | undefined)[] => {
  if (request.path.includes("/values")) {
    return [undefined, undefined];
  }
  return request.method === "POST"
    ? ["save-request", "save-reply"]
    : [undefined, "steps-page"];
};

const sendToServe = async (
  sdk: Sdk,
  workflow: unknown,
  call: Wire.Call,
  token: string
): Promise<unknown> => {
  const serve = sdk.serve as (
    options: object
  ) => (request: Request) => Promise<Response>;
  const handler = serve({
    workflows: [workflow],
    [sdk.secretOption]: SECRET,
    apiUrl: API_URL,
    codeVersion: call.code_version,
  });
  const body = JSON.stringify(call);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const response = await handler(
    new Request("https://app.example.com/api/strait", {
      method: "POST",
      headers: {
        "content-type": "application/vnd.strait.workflow-call+json",
        "x-run-id": call.run_id,
        "x-strait-timestamp": timestamp,
        "x-strait-signature": await signV1(
          SECRET,
          timestamp,
          call.run_id,
          body
        ),
        "x-run-token": token,
        "strait-idempotency-key": call.idempotency_key,
      },
      body,
    })
  );
  const text = await response.text();
  if (
    response.status !== 200 ||
    response.headers.get("content-type") !==
      "application/vnd.strait.workflow-outcome+json"
  ) {
    throw new Error(`serve() answered ${response.status}: ${text}`);
  }
  return JSON.parse(text);
};

let tokens = 0;

/** Sends one call to the code of an SDK and gives what crossed the wire, with the outcome last. */
export const sendCall = async (options: {
  readonly sdk: Sdk;
  readonly intake: Intake;
  readonly workflow: string;
  readonly call: Wire.Call;
  readonly answer: Answerer;
}): Promise<readonly Exchange[]> => {
  const { sdk, call } = options;
  const ran: Ran[] = [];
  const workflow = sdk.makeWorkflows((name, info) => {
    const { attempt, idempotencyKey, key } = info;
    ran.push({ name, attempt, key, idempotencyKey });
  })[options.workflow];
  if (workflow === undefined) {
    throw new Error(`no workflow "${options.workflow}"`);
  }

  // A pair for each request, in the order they came: a request keeps its place while others are answered.
  const pairs: (readonly Exchange[])[] = [];
  const answer: Answerer = async (request) => {
    const place = pairs.push([]) - 1;
    const seen = {
      ...request,
      ...("body" in request ? { body: withoutTimes(request.body) } : {}),
    };
    const given = await options.answer(seen);
    const [asked, answered] = schemasOf(request);
    pairs[place] = [
      {
        from: "client",
        method: seen.method,
        path: seen.path,
        ...(asked === undefined ? {} : { schema: asked }),
        ...("body" in seen ? { body: seen.body } : {}),
      },
      {
        from: "strait",
        status: given.status,
        ...(answered === undefined || given.status !== 200
          ? {}
          : { schema: answered }),
        body: given.body,
      },
    ];
    return given;
  };

  tokens += 1;
  const token = `rt_upgrade_${tokens}`;
  answerers.set(token, answer);
  try {
    const outcome =
      options.intake === "serve"
        ? await sendToServe(sdk, workflow, call, token)
        : // The JSON form of protobuf leaves out a `met` of 0, which is on the wire all the same.
          {
            met: 0,
            ...(
              await sendOnStream({
                call,
                workflow: workflow as AnyWorkflow,
                token,
                apiUrl: API_URL,
                createWorker: sdk.createWorker as typeof createWorker,
                save: async (body) => {
                  const given = await answer({
                    method: "POST",
                    path: `/v2/sdk/runs/${call.run_id}/steps`,
                    body: JSON.parse(body),
                  });
                  return {
                    status: given.status,
                    body: JSON.stringify(given.body),
                  };
                },
              })
            ).outcome,
          };
    return [
      {
        from: "strait",
        method: "POST",
        path: "/api/strait",
        schema: "call",
        body: call,
      },
      ...(ran.length === 0
        ? []
        : [{ from: "client" as const, note: "Step functions that ran.", ran }]),
      ...pairs.flat(),
      { from: "client", status: 200, schema: "outcome", body: outcome },
    ];
  } finally {
    answerers.delete(token);
  }
};

/** The outcome of a recorded or observed exchange. */
export const outcomeOf = (exchange: readonly Exchange[]): Wire.Outcome =>
  exchange.at(-1)?.body as Wire.Outcome;

/**
 * An exchange as the test compares it: the texts that the SDK itself writes for people may change with a release, so
 * they are left out. These are the message of an outcome, and of an error with a type of the SDK (`strait.*`).
 */
export const comparable = (
  exchange: readonly Exchange[]
): readonly Exchange[] => {
  const last = exchange.at(-1);
  const { message, error, ...outcome } = outcomeOf(exchange);
  const { message: text, ...typed } = error ?? { message: undefined };
  const own = error?.type?.startsWith("strait.") === true;
  return [
    ...exchange.slice(0, -1),
    {
      ...last,
      from: "client",
      body: {
        ...outcome,
        ...(message === undefined ? {} : { message: "a text of the SDK" }),
        ...(error === undefined
          ? {}
          : {
              error: { ...typed, message: own ? "a text of the SDK" : text },
            }),
      },
    },
  ];
};
