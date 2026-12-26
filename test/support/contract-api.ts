/**
 * A local Strait API over real HTTP. A test scripts the answer of each operation by its id (`get-run`), and the
 * server checks both sides against `contracts/openapi.json`: the path, the query and the body the SDK sent, and the
 * status and the body the test answers with. A request or an answer that is not in the contract is a problem, and
 * {@link ContractApi.close} throws the problems, so a fake answer cannot drift from the contract.
 *
 * What the contract does not describe is named, never silent: {@link raw} sends any bytes, for tests of an answer
 * that breaks the contract, and {@link OUTSIDE} lists the statuses the server gives without a line in the contract.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import spec from "../../contracts/openapi.json";
import type { JsonSchema } from "./contract-schema";
import { problemsOf, sample } from "./contract-schema";

/** One request the server received. */
export interface SeenCall {
  readonly at: number;
  readonly body: unknown;
  readonly bytes: Uint8Array;
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly method: string;
  readonly operation: string;
  readonly path: Readonly<Record<string, string>>;
  readonly query: Readonly<Record<string, string>>;
  /** The query as it was sent, which also has a parameter that is there twice. */
  readonly search: string;
}

/** What a stream answer does with its connection. */
export interface StreamWriter {
  /** Resolves when the client closed the connection. */
  readonly closed: Promise<void>;
  /** Cuts the connection, as a proxy that restarts does. */
  readonly drop: () => void;
  /** Ends the answer, as the server does. */
  readonly end: () => void;
  /** Sends these bytes in a packet of their own. */
  readonly write: (chunk: string | Uint8Array) => Promise<void>;
}

export type Answer =
  | {
      readonly kind: "json";
      readonly status: number;
      readonly body: unknown;
      readonly headers?: Readonly<Record<string, string>> | undefined;
    }
  | {
      readonly kind: "raw";
      readonly status: number;
      readonly body: string | Uint8Array;
      readonly headers?: Readonly<Record<string, string>> | undefined;
    }
  | {
      readonly kind: "stream";
      readonly run: (writer: StreamWriter) => Promise<void> | void;
    }
  | { readonly kind: "drop" }
  | { readonly kind: "hang"; readonly headersFirst: boolean };

/** Answers an operation; `count` is how many requests of it came before. */
export type Handler = (
  call: SeenCall,
  count: number
) => Answer | Promise<Answer>;

/** A JSON answer the contract has for the operation and status. */
export const answer = (
  status: number,
  body?: unknown,
  headers?: Readonly<Record<string, string>>
): Answer => ({ kind: "json", status, body, headers });

/** An error answer with the error body of the contract. */
export const failure = (
  status: number,
  code: string,
  extra: {
    readonly details?: readonly string[];
    readonly headers?: Readonly<Record<string, string>>;
    readonly message?: string;
  } = {}
): Answer =>
  answer(
    status,
    {
      error: {
        code,
        message: extra.message ?? `the server says ${code}`,
        ...(extra.details === undefined ? {} : { details: extra.details }),
      },
      request_id: "req_1",
    },
    extra.headers
  );

/** Any bytes, not checked: for an answer that breaks the contract on purpose. */
export const raw = (
  status: number,
  body: string | Uint8Array,
  headers?: Readonly<Record<string, string>>
): Answer => ({ kind: "raw", status, body, headers });

/** An event stream. */
export const stream = (
  write: (writer: StreamWriter) => Promise<void> | void
): Answer => ({ kind: "stream", run: write });

/** Cuts the connection without an answer. */
export const drop: Answer = { kind: "drop" };

/** Never answers. With `headersFirst`, the status and the headers come and the body does not. */
export const hang = (headersFirst = false): Answer => ({
  kind: "hang",
  headersFirst,
});

/**
 * Statuses the server gives on every route from its middleware, or on the stream, that the contract does not list.
 * Their body is still the error body of the contract.
 */
const OUTSIDE: Readonly<Record<string, readonly number[]>> = {
  "*": [429, 503],
  "stream-run": [410],
};

interface Route {
  readonly bodySchema: JsonSchema | undefined;
  readonly id: string;
  readonly method: string;
  readonly names: readonly string[];
  readonly pattern: RegExp;
  readonly query: ReadonlySet<string>;
  readonly responses: Readonly<
    Record<
      string,
      {
        readonly schema: JsonSchema | undefined;
        /** The type of an answer that is text, such as `text/csv`. */
        readonly text: string | undefined;
      }
    >
  >;
}

interface SpecOperation {
  readonly operationId: string;
  readonly parameters?: readonly {
    readonly in: string;
    readonly name: string;
  }[];
  readonly requestBody?: {
    readonly content: Readonly<
      Record<string, { readonly schema?: JsonSchema }>
    >;
  };
  readonly responses: Readonly<
    Record<
      string,
      {
        readonly content?: Readonly<
          Record<string, { readonly schema?: JsonSchema }>
        >;
      }
    >
  >;
}

const PARAMETER = /\{(?<name>[^}]+)\}/gu;
const METHODS = ["get", "put", "post", "patch", "delete"] as const;

const routeOf = (
  path: string,
  method: string,
  operation: SpecOperation
): Route => {
  const names = [...path.matchAll(PARAMETER)].map(
    (match) => match.groups?.name ?? ""
  );
  return {
    id: operation.operationId,
    method: method.toUpperCase(),
    names,
    pattern: new RegExp(`^${path.replace(PARAMETER, "([^/]+)")}$`, "u"),
    query: new Set(
      (operation.parameters ?? [])
        .filter((parameter) => parameter.in === "query")
        .map((parameter) => parameter.name)
    ),
    bodySchema: operation.requestBody?.content["application/json"]?.schema,
    responses: Object.fromEntries(
      Object.entries(operation.responses).map(([status, response]) => [
        status,
        {
          schema: response.content?.["application/json"]?.schema,
          text: Object.keys(response.content ?? {}).find((type) =>
            type.startsWith("text/")
          ),
        },
      ])
    ),
  };
};

/** Every operation of the contract. A path without a parameter comes first: `/v2/runs/stats` is not a run id. */
export const ROUTES: readonly Route[] = Object.entries(
  spec.paths as unknown as Record<string, Record<string, SpecOperation>>
)
  .flatMap(([path, methods]) =>
    METHODS.flatMap((method) => {
      const operation = methods[method];
      return operation === undefined ? [] : [routeOf(path, method, operation)];
    })
  )
  .sort((a, b) => a.names.length - b.names.length);

const ERROR_SCHEMA: JsonSchema = { $ref: "#/components/schemas/ErrorResponse" };

/** Every way an answer is not what the contract says the operation gives. */
export const answerProblems = (
  route: Route,
  status: number,
  body: unknown
): readonly string[] => {
  const declared = route.responses[String(status)];
  const outside =
    OUTSIDE["*"]?.includes(status) || OUTSIDE[route.id]?.includes(status);
  if (declared === undefined && !outside) {
    return [`${route.id} never answers ${status}`];
  }
  const schema = declared === undefined ? ERROR_SCHEMA : declared.schema;
  if (schema === undefined) {
    return body === undefined
      ? []
      : [`${route.id} has no body with status ${status}`];
  }
  return problemsOf(body, schema).map(
    (problem) => `${route.id} ${status} answer ${problem}`
  );
};

const requestProblems = (
  route: Route,
  url: URL,
  body: unknown
): readonly string[] => [
  ...[...url.searchParams.keys()]
    .filter((name) => !route.query.has(name))
    .map((name) => `${route.id} takes no query parameter ${name}`),
  ...(route.bodySchema === undefined || body === undefined
    ? []
    : problemsOf(body, route.bodySchema).map(
        (problem) => `${route.id} request ${problem}`
      )),
];

export interface ContractApi {
  /** Stops the server and throws when a request or an answer was not in the contract. */
  readonly close: () => Promise<void>;
  /** The requests of one operation, in order. */
  readonly of: (operation: string) => readonly SeenCall[];
  readonly problems: readonly string[];
  readonly seen: readonly SeenCall[];
  readonly url: string;
}

const readBody = async (request: IncomingMessage): Promise<Uint8Array> => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(chunk as Buffer);
  }
  return new Uint8Array(Buffer.concat(chunks));
};

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 1));

const writerOf = (
  request: IncomingMessage,
  response: ServerResponse
): StreamWriter => ({
  closed: new Promise((resolve) => {
    response.on("close", () => resolve());
  }),
  write: async (chunk) => {
    response.write(chunk);
    await tick();
  },
  end: () => {
    response.end();
  },
  drop: () => {
    request.socket.destroy();
  },
});

const send = async (
  given: Answer,
  request: IncomingMessage,
  response: ServerResponse
): Promise<void> => {
  switch (given.kind) {
    case "json":
      response.writeHead(given.status, {
        ...(given.body === undefined
          ? {}
          : { "content-type": "application/json" }),
        ...given.headers,
      });
      response.end(
        given.body === undefined ? undefined : JSON.stringify(given.body)
      );
      return;
    case "raw":
      response.writeHead(given.status, given.headers);
      response.end(given.body);
      return;
    case "stream":
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.flushHeaders();
      await given.run(writerOf(request, response));
      return;
    case "drop":
      request.socket.destroy();
      return;
    default:
      if (given.headersFirst) {
        response.writeHead(200, { "content-type": "application/json" });
        response.write('{"id":');
      }
  }
};

/** Starts the API on a free local port. An operation without a handler answers `404`. */
export const startContractApi = async (
  handlers: Readonly<Record<string, Handler>>
): Promise<ContractApi> => {
  for (const id of Object.keys(handlers)) {
    if (!ROUTES.some((route) => route.id === id)) {
      throw new Error(`contracts/openapi.json has no operation ${id}`);
    }
  }
  const seen: SeenCall[] = [];
  const problems: string[] = [];

  const handle = async (
    request: IncomingMessage,
    response: ServerResponse
  ): Promise<void> => {
    const bytes = await readBody(request);
    const url = new URL(request.url ?? "/", "http://local");
    const route = ROUTES.find(
      (each) =>
        each.method === request.method && each.pattern.test(url.pathname)
    );
    if (route === undefined) {
      problems.push(`no operation for ${request.method} ${url.pathname}`);
      await send(failure(404, "not_found"), request, response);
      return;
    }
    const text = new TextDecoder().decode(bytes);
    const isJson = request.headers["content-type"] === "application/json";
    const body = isJson && text !== "" ? JSON.parse(text) : undefined;
    problems.push(...requestProblems(route, url, body));
    const values = route.pattern.exec(url.pathname)?.slice(1) ?? [];
    const call: SeenCall = {
      at: performance.now(),
      operation: route.id,
      method: route.method,
      path: Object.fromEntries(
        route.names.map((name, index) => [
          name,
          decodeURIComponent(values[index] ?? ""),
        ])
      ),
      query: Object.fromEntries(url.searchParams),
      search: url.search,
      headers: request.headers as SeenCall["headers"],
      body,
      bytes,
    };
    const count = seen.filter((each) => each.operation === route.id).length;
    seen.push(call);
    const handler = handlers[route.id];
    const given =
      handler === undefined
        ? failure(404, "not_found", { message: `no handler for ${route.id}` })
        : await handler(call, count);
    if (given.kind === "json") {
      problems.push(...answerProblems(route, given.status, given.body));
    }
    await send(given, request, response);
  };

  const server = createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      problems.push(`the handler threw: ${String(error)}`);
      request.socket.destroy();
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    seen,
    problems,
    of: (operation) => seen.filter((call) => call.operation === operation),
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
      if (problems.length > 0) {
        throw new Error(
          `The test API and contracts/openapi.json disagree:\n${problems.join("\n")}`
        );
      }
    },
  };
};

/** Runs `use` against an API of its own, and throws when a request or an answer was not in the contract. */
export const withApi = async <T>(
  handlers: Readonly<Record<string, Handler>>,
  use: (api: ContractApi) => Promise<T>
): Promise<T> => {
  const api = await startContractApi(handlers);
  let given: T;
  try {
    given = await use(api);
  } catch (error) {
    await api.close().catch(() => undefined);
    throw error;
  }
  await api.close();
  return given;
};

/** A run as `GET /v2/runs/{run_id}` gives it. */
export const run = (
  status: string,
  over: Readonly<Record<string, unknown>> = {}
): Answer =>
  answer(200, sample("Run", { id: "run_1", kind: "job", status, ...over }));

/** One server-sent event with a JSON message. */
export const event = (message: Readonly<Record<string, unknown>>): string =>
  `event: ${String(message.type)}\ndata: ${JSON.stringify(message)}\n\n`;

/**
 * The event of a run that has a new status, with every field the server documents and no other: the status is in `to`,
 * and there is no result.
 */
export const statusEvent = (
  to: string,
  seq: number,
  more: { readonly error?: string; readonly from?: string } = {}
): string =>
  event({
    type: "status_change",
    run_id: "run_1",
    job_id: "job_1",
    project_id: "proj_1",
    from: more.from ?? "queued",
    to,
    ...(more.error === undefined ? {} : { error: more.error }),
    seq,
    timestamp: "2026-06-01T12:00:00Z",
    event_id: `evt_${seq}`,
    version: 1,
  });
