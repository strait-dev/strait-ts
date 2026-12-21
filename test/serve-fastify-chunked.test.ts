import { describe, expect, test } from "bun:test";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import Fastify from "fastify";

import { computeWebhookSignatureWithTimestamp } from "../src/node/webhooks";
import type {
  FastifyLikeReply,
  FastifyLikeRequest,
} from "../src/serve/fastify";
import { toFastifyHandler } from "../src/serve/fastify";

const SECRET = "fastify-chunked-secret";

type ChunkedReply = { readonly status: number; readonly body: string };

const postChunked = (
  port: number,
  bodyChunks: readonly string[],
  headers: Record<string, string>
): Promise<ChunkedReply> =>
  new Promise((resolve, reject) => {
    const req = request(
      {
        hostname: "127.0.0.1",
        port,
        method: "POST",
        path: "/api/strait",
        headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf-8"),
          })
        );
      }
    );
    req.on("error", reject);
    for (const c of bodyChunks) {
      req.write(c);
    }
    req.end();
  });

const buildApp = async (
  jobsHandler: ReturnType<typeof toFastifyHandler>
): Promise<{ port: number; close: () => Promise<void> }> => {
  const app = Fastify({ logger: false });

  // Capture the raw body before JSON parsing so HMAC verification sees
  // the unmodified bytes — same pattern the SDK docs recommend.
  app.addContentTypeParser(
    "application/json",
    { parseAs: "string" },
    (_req, body, done) => {
      done(null, body);
    }
  );

  app.post("/api/strait", (req, reply) => {
    const fReq: FastifyLikeRequest = {
      method: req.method,
      url: req.url,
      headers: req.headers as Record<string, string | string[] | undefined>,
      rawBody: typeof req.body === "string" ? req.body : "",
    };
    const fReply: FastifyLikeReply = {
      status(code) {
        reply.status(code);
        return fReply;
      },
      header(name, value) {
        reply.header(name, value);
        return fReply;
      },
      send(body) {
        return reply.send(body);
      },
    };
    return jobsHandler(fReq, fReply);
  });

  await app.listen({ host: "127.0.0.1", port: 0 });
  const { port } = app.server.address() as AddressInfo;
  return {
    port,
    close: () => app.close(),
  };
};

describe("toFastifyHandler — chunked request body", () => {
  test("happy path: chunked POST runs through Fastify + signature passes", async () => {
    const handler = toFastifyHandler({
      jobs: [
        {
          slug: "echo",
          run: (payload: unknown) => ({ echoed: payload }),
        },
      ],
      signingSecret: SECRET,
    });
    const server = await buildApp(handler);

    try {
      const raw = JSON.stringify({ hello: "fastify" });
      const ts = Math.floor(Date.now() / 1000).toString();
      const sig = computeWebhookSignatureWithTimestamp(ts, raw, SECRET);
      const mid = Math.floor(raw.length / 2);
      const reply = await postChunked(
        server.port,
        [raw.slice(0, mid), raw.slice(mid)],
        {
          "content-type": "application/json",
          "x-run-id": "r1",
          "x-job-slug": "echo",
          "x-strait-signature": sig,
          "x-strait-timestamp": ts,
        }
      );
      expect(reply.status).toBe(200);
      expect(JSON.parse(reply.body)).toMatchObject({
        output: { echoed: { hello: "fastify" } },
      });
    } finally {
      await server.close();
    }
  });

  test("oversized chunked POST returns 413", async () => {
    const handler = toFastifyHandler({
      jobs: [
        {
          slug: "echo",
          run: (payload: unknown) => ({ echoed: payload }),
        },
      ],
      signingSecret: SECRET,
      maxBodyBytes: 1024,
    });
    const server = await buildApp(handler);

    try {
      const big = "x".repeat(2048);
      const ts = Math.floor(Date.now() / 1000).toString();
      const sig = computeWebhookSignatureWithTimestamp(ts, big, SECRET);
      const reply = await postChunked(
        server.port,
        [big.slice(0, 1024), big.slice(1024)],
        {
          "content-type": "application/json",
          "x-run-id": "r1",
          "x-job-slug": "echo",
          "x-strait-signature": sig,
          "x-strait-timestamp": ts,
        }
      );
      expect(reply.status).toBe(413);
    } finally {
      await server.close();
    }
  });
});
