import { describe, expect, test } from "bun:test";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";

import { computeWebhookSignatureWithTimestamp } from "../src/node/webhooks";
import type { ExpressRequest, ExpressResponse } from "../src/serve/express";
import { toExpressHandler } from "../src/serve/express";

const SECRET = "chunked-secret";

type CapturedRun = {
  readonly payload: unknown;
  readonly headers: Record<string, string>;
};

const buildHandler = (captured: CapturedRun[]) =>
  toExpressHandler({
    jobs: [
      {
        slug: "echo",
        run: (payload: unknown) => ({ echoed: payload }),
      },
    ],
    signingSecret: SECRET,
    onError: (err) => {
      captured.push({ payload: err, headers: {} });
    },
  });

/**
 * Spins a minimal `http.createServer` that mounts the express adapter
 * by hand: collect chunks → expose as `req.rawBody` → invoke handler.
 * This mirrors what `express.raw({ type: "application/json" })` does.
 */
const startServer = (
  captured: CapturedRun[]
): Promise<{ port: number; close: () => Promise<void> }> => {
  const handler = buildHandler(captured);
  const collectRaw = (
    req: import("node:http").IncomingMessage
  ): Promise<Buffer> =>
    new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => resolve(Buffer.concat(chunks)));
      req.on("error", reject);
    });

  const server = createServer((nodeReq, nodeRes) => {
    collectRaw(nodeReq)
      .then((rawBody) => {
        const exReq: ExpressRequest = {
          method: nodeReq.method ?? "POST",
          originalUrl: nodeReq.url ?? "/",
          headers: nodeReq.headers as Record<
            string,
            string | string[] | undefined
          >,
          rawBody,
        };
        const exRes: ExpressResponse = {
          status(code) {
            nodeRes.statusCode = code;
            return exRes;
          },
          setHeader(name, value) {
            nodeRes.setHeader(name, value);
          },
          send(body) {
            nodeRes.end(body);
          },
        };
        return handler(exReq, exRes, (err) => {
          if (err) {
            nodeRes.statusCode = 500;
            nodeRes.end("internal error");
          }
        });
      })
      .catch(() => {
        nodeRes.statusCode = 500;
        nodeRes.end("read failed");
      });
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        port,
        close: () =>
          new Promise((r) => {
            server.close(() => r());
          }),
      });
    });
  });
};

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
        headers: {
          ...headers,
          // No Content-Length: forces Transfer-Encoding: chunked
        },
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

describe("toExpressHandler — chunked request body", () => {
  test("happy path: multi-chunk Transfer-Encoding: chunked POST verifies signature and runs", async () => {
    const captured: CapturedRun[] = [];
    const server = await startServer(captured);

    try {
      const raw = JSON.stringify({ hello: "world", n: 42 });
      const timestamp = Math.floor(Date.now() / 1000).toString();
      const sig = computeWebhookSignatureWithTimestamp(timestamp, raw, SECRET);

      // Split the body into two chunks so the server sees the full
      // chunked encoding path on the wire.
      const mid = Math.floor(raw.length / 2);
      const reply = await postChunked(
        server.port,
        [raw.slice(0, mid), raw.slice(mid)],
        {
          "content-type": "application/json",
          "x-run-id": "r1",
          "x-job-slug": "echo",
          "x-strait-signature": sig,
          "x-strait-timestamp": timestamp,
        }
      );

      expect(reply.status).toBe(200);
      expect(JSON.parse(reply.body)).toMatchObject({
        output: { echoed: { hello: "world", n: 42 } },
      });
      expect(captured.length).toBe(0);
    } finally {
      await server.close();
    }
  });

  test("oversized chunked POST returns 413", async () => {
    // Drop maxBodyBytes to 1 KiB for a fast assertion.
    const tinyHandler = toExpressHandler({
      jobs: [
        {
          slug: "echo",
          run: (payload: unknown) => ({ echoed: payload }),
        },
      ],
      signingSecret: SECRET,
      maxBodyBytes: 1024,
    });

    const server = createServer((nodeReq, nodeRes) => {
      const chunks: Buffer[] = [];
      nodeReq.on("data", (c: Buffer) => chunks.push(c));
      nodeReq.on("end", () => {
        const raw = Buffer.concat(chunks);
        const exReq: ExpressRequest = {
          method: nodeReq.method ?? "POST",
          originalUrl: nodeReq.url ?? "/",
          headers: nodeReq.headers as Record<
            string,
            string | string[] | undefined
          >,
          rawBody: raw,
        };
        const exRes: ExpressResponse = {
          status(code) {
            nodeRes.statusCode = code;
            return exRes;
          },
          setHeader(name, value) {
            nodeRes.setHeader(name, value);
          },
          send(body) {
            nodeRes.end(body);
          },
        };
        tinyHandler(exReq, exRes, () => undefined);
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", () => resolve())
    );
    const { port } = server.address() as AddressInfo;

    try {
      const big = "x".repeat(2048);
      const timestamp = Math.floor(Date.now() / 1000).toString();
      const sig = computeWebhookSignatureWithTimestamp(timestamp, big, SECRET);
      const reply = await postChunked(
        port,
        [big.slice(0, 1024), big.slice(1024)],
        {
          "content-type": "application/json",
          "x-run-id": "r1",
          "x-job-slug": "echo",
          "x-strait-signature": sig,
          "x-strait-timestamp": timestamp,
        }
      );
      expect(reply.status).toBe(413);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
