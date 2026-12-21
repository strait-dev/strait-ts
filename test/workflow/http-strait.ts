/**
 * The in-memory Strait behind a small HTTP server: the routes under `/v2/sdk/runs/{run_id}` that `serve()` calls,
 * with the run token of each run. So "the in-memory Strait behaves like the wire" is a test, not a hope.
 */
import { serve as bunServe } from "bun";
import { Effect, Layer } from "effect";
import { Digest } from "effect/crypto";
import type { InMemoryStrait } from "../../src/workflow/adapters/in-memory-strait";
import type { SaveAnswer } from "../../src/workflow/ports/run-link";
import { RunLink } from "../../src/workflow/ports/run-link";
import { ValueStore } from "../../src/workflow/ports/value-store";

/** What the server saw of one request: its route and the headers that matter. */
export interface SeenRequest {
  readonly authorization: string | null;
  readonly method: string;
  readonly path: string;
  readonly protocol: string | null;
}

interface Registered {
  readonly link: RunLink["Service"];
  readonly seen: SeenRequest[];
  readonly store: ValueStore["Service"];
}

const runs = new Map<string, Registered>();
const ROUTE =
  /^\/v2\/sdk\/runs\/(?<run>[^/]+)\/(?<kind>steps|values)(?:\/(?<id>[^/]+))?$/u;

const answer = (registered: Registered, request: Request, url: URL) =>
  Effect.gen(function* () {
    const route = ROUTE.exec(url.pathname)?.groups;
    if (route === undefined) {
      return new Response("not found", { status: 404 });
    }
    if (route.kind === "steps" && request.method === "POST") {
      const body = yield* Effect.promise(() => request.text());
      const saved = yield* registered.link.save(body);
      return new Response(saved.body, {
        status: saved.status,
        headers: { "content-type": "application/json" },
      });
    }
    if (route.kind === "steps") {
      const seen = url.searchParams.get("seen");
      const page = yield* registered.link.steps({
        ...(url.searchParams.has("after")
          ? { after: url.searchParams.get("after") ?? "" }
          : {}),
        ...(url.searchParams.get("of") === "parent"
          ? { of: "parent" as const }
          : {}),
        ...(seen === null ? {} : { seen: Number(seen) }),
      });
      return Response.json(page);
    }
    if (request.method === "POST") {
      const bytes = new Uint8Array(
        yield* Effect.promise(() => request.arrayBuffer())
      );
      const ref = yield* registered.store.upload(bytes);
      return Response.json(ref, { status: 201 });
    }
    const bytes = yield* registered.store.download({
      key: `values/${route.id ?? ""}`,
      size: 1,
      sha256: "0".repeat(64),
    });
    return new Response(new Uint8Array(bytes), {
      headers: { "content-type": "application/octet-stream" },
    });
  }).pipe(
    Effect.catch((error) =>
      Effect.succeed(
        new Response(error.message, { status: error.status ?? 500 })
      )
    )
  );

const server = bunServe({
  port: 0,
  fetch: (request) => {
    const url = new URL(request.url);
    const token = (request.headers.get("authorization") ?? "").replace(
      "Bearer ",
      ""
    );
    const registered = runs.get(token);
    if (registered === undefined) {
      return new Response("unknown run token", { status: 401 });
    }
    registered.seen.push({
      method: request.method,
      path: url.pathname,
      authorization: request.headers.get("authorization"),
      protocol: request.headers.get("strait-protocol"),
    });
    return Effect.runPromise(answer(registered, request, url));
  },
});

/** The address of the fake Strait API. */
export const STRAIT_API = `http://localhost:${server.port}`;

let tokens = 0;

/** What {@link exposeStrait} gives: the run token, what the server saw, and the save route for a test gateway. */
export interface ExposedStrait {
  /** Saves as the route does, for a test gateway that carries saves on the worker stream. */
  readonly save: (body: string) => Promise<SaveAnswer>;
  readonly seen: SeenRequest[];
  readonly token: string;
}

/** Puts this Strait behind the server, under a run token of its own, and returns the token and what it sees. */
export const exposeStrait = async (
  strait: InMemoryStrait
): Promise<ExposedStrait> => {
  tokens += 1;
  const token = `rt_test_${tokens}`;
  const services = await Effect.runPromise(
    Effect.gen(function* () {
      return { link: yield* RunLink, store: yield* ValueStore };
    }).pipe(
      Effect.provide(
        strait.layer.pipe(Layer.provideMerge(Digest.layerWebCrypto))
      )
    )
  );
  const seen: SeenRequest[] = [];
  runs.set(token, { ...services, seen });
  return {
    token,
    seen,
    save: (body) =>
      Effect.runPromise(services.link.save(body).pipe(Effect.orDie)),
  };
};
