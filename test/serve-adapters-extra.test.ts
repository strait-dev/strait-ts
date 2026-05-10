import { describe, expect, test } from "bun:test";

import { computeWebhookSignatureWithTimestamp } from "../src/node/webhooks";
import { toBunHandler } from "../src/serve/bun";
import {
  type FastifyLikeReply,
  type FastifyLikeRequest,
  toFastifyHandler,
} from "../src/serve/fastify";
import { toHonoHandler } from "../src/serve/hono";
import { toSvelteKitHandler } from "../src/serve/sveltekit";

const SECRET = "extra-adapter-secret";
const echoJob = {
  slug: "echo",
  run: (payload: unknown) => ({ echoed: payload }),
};

const buildSignedFetchRequest = (body: Record<string, unknown>): Request => {
  const raw = JSON.stringify(body);
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const sig = computeWebhookSignatureWithTimestamp(timestamp, raw, SECRET);
  return new Request("https://example.com/api/strait", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-strait-signature": sig,
      "x-strait-timestamp": timestamp,
    },
    body: raw,
  });
};

describe("extra serve adapters (signed happy-path)", () => {
  test("toBunHandler", async () => {
    const handler = toBunHandler({ jobs: [echoJob], signingSecret: SECRET });
    const req = buildSignedFetchRequest({
      job_slug: "echo",
      run_id: "r1",
      payload: { hello: "bun" },
    });
    const res = await handler(req);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      output: { echoed: { hello: "bun" } },
    });
  });

  test("toHonoHandler", async () => {
    const handler = toHonoHandler({ jobs: [echoJob], signingSecret: SECRET });
    const raw = buildSignedFetchRequest({
      job_slug: "echo",
      run_id: "r1",
      payload: { hello: "hono" },
    });
    const res = await handler({ req: { raw } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      output: { echoed: { hello: "hono" } },
    });
  });

  test("toSvelteKitHandler", async () => {
    const handler = toSvelteKitHandler({
      jobs: [echoJob],
      signingSecret: SECRET,
    });
    const request = buildSignedFetchRequest({
      job_slug: "echo",
      run_id: "r1",
      payload: { hello: "sveltekit" },
    });
    const res = await handler({ request });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      output: { echoed: { hello: "sveltekit" } },
    });
  });

  test("toFastifyHandler", async () => {
    const handler = toFastifyHandler({
      jobs: [echoJob],
      signingSecret: SECRET,
    });

    const raw = JSON.stringify({
      job_slug: "echo",
      run_id: "r1",
      payload: { hello: "fastify" },
    });
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const sig = computeWebhookSignatureWithTimestamp(timestamp, raw, SECRET);

    const req: FastifyLikeRequest = {
      method: "POST",
      url: "/api/strait",
      headers: {
        "content-type": "application/json",
        "x-strait-signature": sig,
        "x-strait-timestamp": timestamp,
      },
      rawBody: raw,
    };

    let status = 0;
    let sent = "";
    const headers: Record<string, string> = {};
    const reply: FastifyLikeReply = {
      status: (code: number) => {
        status = code;
        return reply;
      },
      header: (name: string, value: string) => {
        headers[name] = value;
        return reply;
      },
      send: (body: string) => {
        sent = body;
        return reply;
      },
    };

    await handler(req, reply);
    expect(status).toBe(200);
    expect(JSON.parse(sent)).toMatchObject({
      output: { echoed: { hello: "fastify" } },
    });
    expect(headers["content-type"]).toBe("application/json");
  });
});
