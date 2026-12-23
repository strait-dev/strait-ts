/**
 * Fastify host adapter for {@link serve}: a plugin that serves Strait's calls at its prefix. Inside the
 * plugin every body is read as a raw `Buffer`, so the signature is checked on the exact bytes Strait sent;
 * the content type parsers of the rest of the app are not changed (Fastify keeps them per plugin).
 *
 * @module
 */
import type { ServeOptions } from "./index";
import { serve } from "./index";
import { Limit } from "./protocol";

/**
 * The part of a Fastify request the plugin reads.
 *
 * @example
 * ```ts
 * import type { FastifyRequestLike } from "@strait/ts/serve/fastify";
 *
 * const runIdOf = (request: FastifyRequestLike) => request.headers["x-run-id"];
 * ```
 */
export type FastifyRequestLike = {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<
    Record<string, string | readonly string[] | undefined>
  >;
  readonly body?: unknown;
};

/**
 * The part of a Fastify reply the plugin writes.
 *
 * @example
 * ```ts
 * import type { FastifyReplyLike } from "@strait/ts/serve/fastify";
 *
 * const busy = (reply: FastifyReplyLike) => reply.code(503).send();
 * ```
 */
export type FastifyReplyLike = {
  code: (status: number) => FastifyReplyLike;
  header: (name: string, value: string) => FastifyReplyLike;
  send: (body?: Uint8Array) => unknown;
};

/**
 * The part of a Fastify instance the plugin uses.
 *
 * @example
 * ```ts
 * import Fastify from "fastify";
 * import { toFastifyPlugin } from "@strait/ts/serve/fastify";
 *
 * const app = Fastify();
 * await app.register(toFastifyPlugin({ jobs: [] }), { prefix: "/strait" });
 * ```
 */
export type FastifyInstanceLike = {
  /** The options the app was made with; the plugin keeps a `bodyLimit` that is larger than its own. */
  readonly initialConfig?: { readonly bodyLimit?: number } | undefined;
  removeAllContentTypeParsers: () => void;
  addContentTypeParser: (
    contentType: string,
    options: { readonly parseAs: "buffer"; readonly bodyLimit?: number },
    parser: (
      request: unknown,
      body: Uint8Array,
      done: (error: null, body: Uint8Array) => void
    ) => void
  ) => void;
  post: (
    path: string,
    handler: (
      request: FastifyRequestLike,
      reply: FastifyReplyLike
    ) => Promise<unknown>
  ) => unknown;
};

const toRequest = (request: FastifyRequestLike): Request => {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (typeof value === "string") {
      headers.set(name, value);
    } else if (value !== undefined) {
      for (const each of value) {
        headers.append(name, each);
      }
    }
  }
  const body =
    request.body instanceof Uint8Array ? request.body : new Uint8Array();
  return new Request(
    new URL(request.url, `http://${headers.get("host") ?? "localhost"}`),
    {
      method: request.method,
      headers,
      body: body as BodyInit,
    }
  );
};

/**
 * A Fastify plugin that serves {@link serve} with `POST` at the prefix it is registered under.
 *
 * @example
 * ```ts
 * import Fastify from "fastify";
 * import { toFastifyPlugin } from "@strait/ts/serve/fastify";
 * import { sendEmail } from "./jobs";
 *
 * const app = Fastify();
 * await app.register(toFastifyPlugin({ jobs: [sendEmail] }), { prefix: "/api/strait" });
 * ```
 */
export const toFastifyPlugin = (options: ServeOptions) => {
  const handler = serve(options);
  return (
    instance: FastifyInstanceLike,
    _options: unknown,
    ready: () => void
  ): void => {
    instance.removeAllContentTypeParsers();
    instance.addContentTypeParser(
      "*",
      {
        parseAs: "buffer",
        // Fastify takes 1 MiB by default, and a call of Strait is up to 4 MiB.
        bodyLimit: Math.max(
          instance.initialConfig?.bodyLimit ?? 0,
          Limit.callBytes
        ),
      },
      (_request, body, done) => done(null, body)
    );
    instance.post("/", async (request, reply) => {
      const response = await handler(toRequest(request));
      reply.code(response.status);
      response.headers.forEach((value, name) => {
        reply.header(name, value);
      });
      return reply.send(new Uint8Array(await response.arrayBuffer()));
    });
    ready();
  };
};
