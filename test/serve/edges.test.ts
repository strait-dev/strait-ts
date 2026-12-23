import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { build, serve as bunServe, sleep } from "bun";
import { Redacted } from "effect";
import express from "express";
import { Hono } from "hono";
import { mount } from "hono/mount";
import { ServeConfigError, serve } from "../../src/serve";
import { toExpressHandler } from "../../src/serve/express";
import { callAccessOf } from "../../src/serve/job-call";
import type { LambdaEvent } from "../../src/serve/lambda";
import { toLambdaHandler } from "../../src/serve/lambda";
import { toNextPagesHandler } from "../../src/serve/next-pages";
import { DeclaredErrorTypeId } from "../../src/serve/protocol";
import {
  answerOf,
  IDEMPOTENCY_KEY,
  RUN_TOKEN,
  recordingJob,
  SECRET,
  signedCall,
  signedRequest,
} from "./harness";

const NODE_IMPORT =
  /from\s*["']node:|require\(\s*["']node:|import\(\s*["']node:/u;
const VALUES_PATH =
  /^\/v2\/sdk\/runs\/(?<runId>[^/]+)\/values(?:\/(?<valueId>[^/]+))?$/u;
const SHA256_FIELD = /"sha256":"[0-9a-f]+"/u;

const stops: (() => void)[] = [];
afterAll(() => {
  for (const stop of stops) {
    stop();
  }
});

const listen = async (
  handler: (req: IncomingMessage, res: ServerResponse) => void
) => {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  stops.push(() => server.close());
  return `http://localhost:${(server.address() as AddressInfo).port}`;
};

const resend = (base: string, request: Request) => {
  const url = new URL(request.url);
  return fetch(new Request(`${base}${url.pathname}${url.search}`, request));
};

describe("SDK-028: Express with a JSON body parser before the handler", () => {
  test("SDK-028: a body that express.json() parsed is never serialized again; the answer is 500 with the fix, and the job does not run", async () => {
    const { job, calls } = recordingJob("j", () => "ran");
    const app = express();
    app.use(express.json());
    app.post(
      "/api/strait",
      toExpressHandler({ jobs: [job], signingSecret: SECRET })
    );
    const errors = spyOn(console, "error").mockImplementation(() => undefined);
    const base = await new Promise<string>((resolve) => {
      const server = app.listen(0, () =>
        resolve(`http://localhost:${(server.address() as AddressInfo).port}`)
      );
      stops.push(() => server.close());
    });
    const answer = await answerOf(
      await resend(base, await signedRequest({ job: "j" }))
    );
    expect(answer.status).toBe(500);
    expect(JSON.parse(answer.body).error.code).toBe("strait.raw_body_missing");
    expect(JSON.parse(answer.body).error.message).toContain(
      "before express.json()"
    );
    expect(errors).toHaveBeenCalled();
    expect(calls.length).toBe(0);
    errors.mockRestore();
  });

  test("SDK-028: with express.raw() the signature is checked on the raw bytes and the job runs", async () => {
    const { job, calls } = recordingJob("j", () => "ran");
    const app = express();
    app.post(
      "/api/strait",
      express.raw({ type: "*/*" }),
      toExpressHandler({ jobs: [job], signingSecret: SECRET })
    );
    const base = await new Promise<string>((resolve) => {
      const server = app.listen(0, () =>
        resolve(`http://localhost:${(server.address() as AddressInfo).port}`)
      );
      stops.push(() => server.close());
    });
    const answer = await answerOf(
      await resend(base, await signedRequest({ job: "j" }))
    );
    expect(answer.status).toBe(200);
    expect(calls.length).toBe(1);
  });
});

describe("SDK-029: AWS Lambda event shapes", () => {
  test("SDK-029: API Gateway v1, v2, a function URL and a base64 body yield the same raw body and headers", async () => {
    const body = '{"name":"Zoë","emoji":"✓"}';
    const call = await signedCall({ body, job: "j" });
    const url = new URL(call.url);
    const { job, calls } = recordingJob("j", (input) => input);
    const handler = toLambdaHandler({ jobs: [job], signingSecret: SECRET });
    const base64 = Buffer.from(body, "utf8").toString("base64");
    const multi = Object.fromEntries(
      Object.entries(call.headers).map(([name, value]) => [name, [value]])
    );
    const events: Record<string, LambdaEvent> = {
      "API Gateway REST (v1)": {
        httpMethod: "POST",
        path: url.pathname,
        headers: call.headers,
        multiValueHeaders: multi,
        queryStringParameters: { strait_job: "j" },
        multiValueQueryStringParameters: { strait_job: ["j"] },
        body,
        isBase64Encoded: false,
      },
      "API Gateway REST (v1), base64": {
        httpMethod: "POST",
        path: url.pathname,
        headers: call.headers,
        queryStringParameters: { strait_job: "j" },
        body: base64,
        isBase64Encoded: true,
      },
      "HTTP API (v2)": {
        rawPath: url.pathname,
        rawQueryString: "strait_job=j",
        headers: call.headers,
        requestContext: {
          http: { method: "POST" },
          domainName: "abc.execute-api.us-east-1.amazonaws.com",
        },
        body,
        isBase64Encoded: false,
      },
      "function URL, base64": {
        rawPath: "/",
        rawQueryString: "strait_job=j",
        headers: call.headers,
        requestContext: {
          http: { method: "POST" },
          domainName: "abc.lambda-url.us-east-1.on.aws",
        },
        body: base64,
        isBase64Encoded: true,
      },
    };
    for (const [shape, event] of Object.entries(events)) {
      // biome-ignore lint/performance/noAwaitInLoops: sequential by design
      const result = await handler(event);
      expect({ shape, status: result.statusCode }).toEqual({
        shape,
        status: 200,
      });
      expect(JSON.parse(result.body)).toEqual({ name: "Zoë", emoji: "✓" });
    }
    expect(calls.length).toBe(4);
    for (const recorded of calls) {
      expect(recorded.input).toEqual({ name: "Zoë", emoji: "✓" });
      expect(recorded.ctx.idempotencyKey).toBe(IDEMPOTENCY_KEY);
      expect(
        Redacted.value(
          callAccessOf(recorded.ctx)?.runToken ?? Redacted.make("")
        )
      ).toBe(RUN_TOKEN);
    }
  });
});

describe("SDK-030 and SDK-037: Strait-Deadline", () => {
  const slowJob = () => {
    let aborted = false;
    const recorded = recordingJob("slow", async (_input, ctx) => {
      ctx.signal.addEventListener("abort", () => {
        aborted = true;
      });
      await sleep(3000);
      return "too late";
    });
    return { ...recorded, aborted: () => aborted };
  };

  test("SDK-030: a job longer than the host's limit ends by the deadline header with a retryable outcome", async () => {
    const { job, aborted } = slowJob();
    const started = performance.now();
    const response = await serve({ jobs: [job], signingSecret: SECRET })(
      await signedRequest({ job: "slow", deadline: new Date(Date.now() + 300) })
    );
    const elapsed = performance.now() - started;
    expect(elapsed).toBeLessThan(1500);
    expect(response.status).toBe(503);
    expect(response.headers.get("content-type")).toBe(
      "application/vnd.strait.error+json"
    );
    expect(await response.json()).toMatchObject({
      type: "strait.deadline_exceeded",
      retry: true,
    });
    expect(aborted()).toBe(true);
  });

  test("SDK-037: a deadline already past runs no job code and reports a timeout", async () => {
    const { job, calls } = slowJob();
    const response = await serve({ jobs: [job], signingSecret: SECRET })(
      await signedRequest({
        job: "slow",
        deadline: new Date(Date.now() - 1000),
      })
    );
    expect(response.status).toBe(503);
    expect((await response.json()).type).toBe("strait.deadline_exceeded");
    expect(calls.length).toBe(0);
  });

  test("SDK-037: a deadline soon aborts the work at the deadline", async () => {
    const { job, aborted, calls } = slowJob();
    const response = await serve({ jobs: [job], signingSecret: SECRET })(
      await signedRequest({ job: "slow", deadline: new Date(Date.now() + 150) })
    );
    expect(calls.length).toBe(1);
    expect(calls[0]?.ctx.deadline).toBeInstanceOf(Date);
    expect(aborted()).toBe(true);
    expect((await response.json()).type).toBe("strait.deadline_exceeded");
  });

  test("SDK-037: a deadline that is not RFC 3339 is refused before the job runs", async () => {
    const { job, calls } = slowJob();
    const request = await signedRequest({
      job: "slow",
      headers: { "strait-deadline": "tomorrow" },
    });
    const response = await serve({ jobs: [job], signingSecret: SECRET })(
      request
    );
    expect(response.status).toBe(400);
    expect(calls.length).toBe(0);
  });
});

describe("SDK-031: Cloudflare Workers and Vercel Edge get no Node APIs", () => {
  test("SDK-031: the serve(), Cloudflare and SvelteKit bundles build for the browser and import no node: module", async () => {
    const root = new URL("../../", import.meta.url).pathname;
    const result = await build({
      entrypoints: [
        `${root}src/serve/index.ts`,
        `${root}src/serve/cloudflare.ts`,
        `${root}src/serve/sveltekit.ts`,
      ],
      target: "browser",
      format: "esm",
      throw: false,
    });
    expect(result.logs.filter((log) => log.level === "error")).toEqual([]);
    expect(result.success).toBe(true);
    for (const output of result.outputs) {
      // biome-ignore lint/performance/noAwaitInLoops: sequential by design
      const code = await output.text();
      expect(code).not.toMatch(NODE_IMPORT);
      expect(code).toContain("crypto.subtle");
    }
  });
});

describe("SDK-032: Netlify functions with the Request and Response signature", () => {
  test("SDK-032: the handler returns a Response whose status and headers are preserved", async () => {
    const { job } = recordingJob("j", () => {
      const error = new Error("slow down");
      Object.assign(error, {
        [DeclaredErrorTypeId]: { type: "rate_limited", retryAfterMs: 4000 },
      });
      throw error;
    });
    const netlify: (request: Request, context: unknown) => Promise<Response> =
      serve({ jobs: [job], signingSecret: SECRET });
    const response = await netlify(await signedRequest({ job: "j" }), {
      site: { id: "s" },
    });
    expect(response).toBeInstanceOf(Response);
    expect(response.status).toBe(503);
    expect(response.headers.get("content-type")).toBe(
      "application/vnd.strait.error+json"
    );
    expect(response.headers.get("retry-after")).toBe("4");
  });
});

describe("SDK-033: Next.js App Router and Pages", () => {
  test("SDK-033: App Router mounts serve() with one export", async () => {
    const { job, calls } = recordingJob("j", () => ({ ok: true }));
    const POST = serve({ jobs: [job], signingSecret: SECRET });
    const response = await POST(await signedRequest({ job: "j" }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(calls.length).toBe(1);
  });

  test("SDK-033: Pages mounts toNextPagesHandler with bodyParser off, and refuses a parsed body with the fix", async () => {
    const { job, calls } = recordingJob("j", () => ({ ok: true }));
    const handler = toNextPagesHandler({ jobs: [job], signingSecret: SECRET });
    // bodyParser: false: Next hands the unread request to the route.
    const raw = await listen((req, res) => void handler(req, res));
    const ok = await answerOf(
      await resend(raw, await signedRequest({ job: "j" }))
    );
    expect(ok.status).toBe(200);
    expect(JSON.parse(ok.body)).toEqual({ ok: true });
    expect(calls.length).toBe(1);

    // bodyParser on (the default): Next has read the body and set req.body to the parsed object.
    const errors = spyOn(console, "error").mockImplementation(() => undefined);
    const parsed = await listen(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(chunk as Buffer);
      }
      Object.assign(req, {
        body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
      });
      await handler(req, res);
    });
    const refused = await answerOf(
      await resend(parsed, await signedRequest({ job: "j" }))
    );
    expect(refused.status).toBe(500);
    expect(JSON.parse(refused.body).error.message).toContain(
      "bodyParser: false"
    );
    expect(calls.length).toBe(1);
    errors.mockRestore();
  });
});

describe("SDK-034 and SDK-035: native servers and frameworks", () => {
  test("SDK-034: the handler works with Bun.serve and with a framework in front", async () => {
    const { job, calls } = recordingJob("j", () => "ok");
    const handler = serve({ jobs: [job], signingSecret: SECRET });
    const native = bunServe({ port: 0, fetch: handler });
    const app = new Hono();
    app.post("/api/strait", (c) => handler(c.req.raw));
    const framed = bunServe({ port: 0, fetch: app.fetch });
    stops.push(
      () => native.stop(true),
      () => framed.stop(true)
    );
    for (const port of [native.port, framed.port]) {
      // biome-ignore lint/performance/noAwaitInLoops: sequential by design
      const answer = await answerOf(
        await resend(
          `http://localhost:${port}`,
          await signedRequest({ job: "j" })
        )
      );
      expect(answer.status).toBe(200);
    }
    expect(calls.length).toBe(2);
  });

  test("SDK-035: Hono's mount (app.mount in Hono 4, the mount middleware in Hono 5) works on Bun", async () => {
    const { job, calls } = recordingJob("j", () => "mounted");
    const app = new Hono();
    app.all(
      "/api/strait",
      mount(serve({ jobs: [job], signingSecret: SECRET }))
    );
    const server = bunServe({ port: 0, fetch: app.fetch });
    stops.push(() => server.stop(true));
    const answer = await answerOf(
      await resend(
        `http://localhost:${server.port}`,
        await signedRequest({ job: "j" })
      )
    );
    expect(answer.status).toBe(200);
    expect(JSON.parse(answer.body)).toBe("mounted");
    expect(calls.length).toBe(1);
  });
});

describe("SDK-036: serve() with no signing secret", () => {
  const saved = {
    NODE_ENV: process.env.NODE_ENV,
    STRAIT_SIGNING_SECRET: process.env.STRAIT_SIGNING_SECRET,
  };
  afterEach(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
  });

  test("SDK-036: in production serve() fails at startup with strait.missing_secret and the fix", () => {
    process.env.NODE_ENV = "production";
    delete process.env.STRAIT_SIGNING_SECRET;
    let thrown: unknown;
    try {
      serve({ jobs: [] });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ServeConfigError);
    expect((thrown as ServeConfigError).code).toBe("strait.missing_secret");
    expect((thrown as ServeConfigError).message).toContain(
      "STRAIT_SIGNING_SECRET"
    );
    expect(() => serve({ jobs: [], signingSecret: "" })).toThrow(
      ServeConfigError
    );
    expect(() => serve({ jobs: [], signingSecret: [] })).toThrow(
      ServeConfigError
    );
    expect(() => serve({ jobs: [], signingSecret: [" ", "a"] })).toThrow(
      ServeConfigError
    );
    process.env.STRAIT_SIGNING_SECRET = "\n";
    expect(() => serve({ jobs: [] })).toThrow(ServeConfigError);
  });

  test("SDK-036: in development serve() logs a loud warning and skips verification", async () => {
    process.env.NODE_ENV = "development";
    delete process.env.STRAIT_SIGNING_SECRET;
    const logs: string[] = [];
    const spies = (["log", "warn", "error", "info"] as const).map((method) =>
      spyOn(console, method).mockImplementation((...args: unknown[]) => {
        logs.push(args.map(String).join(" "));
      })
    );
    const { job, calls } = recordingJob("j", () => "dev");
    const handler = serve({ jobs: [job] });
    for (const spy of spies) {
      spy.mockRestore();
    }
    expect(logs.join("\n")).toContain("STRAIT SIGNATURE CHECK IS OFF");
    const response = await handler(
      await signedRequest({ job: "j", signature: null })
    );
    expect(response.status).toBe(200);
    expect(calls.length).toBe(1);
  });

  test("SDK-036: STRAIT_SIGNING_SECRET is read when serve() is given no secret", async () => {
    process.env.NODE_ENV = "production";
    process.env.STRAIT_SIGNING_SECRET = SECRET;
    const { job, calls } = recordingJob("j", () => "env");
    const handler = serve({ jobs: [job] });
    expect((await handler(await signedRequest({ job: "j" }))).status).toBe(200);
    expect(
      (await handler(await signedRequest({ job: "j", signature: null }))).status
    ).toBe(401);
    expect(calls.length).toBe(1);
  });
});

describe("SDK-039: large values", () => {
  const values = new Map<string, Uint8Array>();
  const seen: { method: string; path: string; authorization: string | null }[] =
    [];
  const api = bunServe({
    port: 0,
    fetch: async (request) => {
      const url = new URL(request.url);
      seen.push({
        method: request.method,
        path: url.pathname,
        authorization: request.headers.get("authorization"),
      });
      if (request.headers.get("authorization") !== `Bearer ${RUN_TOKEN}`) {
        return Response.json(
          { error: { code: "authentication_required" } },
          { status: 401 }
        );
      }
      const match = VALUES_PATH.exec(url.pathname);
      if (match === null) {
        return new Response(null, { status: 404 });
      }
      if (request.method === "POST") {
        const bytes = new Uint8Array(await request.arrayBuffer());
        const sha256 = createHash("sha256").update(bytes).digest("hex");
        if (request.headers.get("strait-value-sha256") !== sha256) {
          return Response.json(
            { error: { code: "bad_request" } },
            { status: 400 }
          );
        }
        const id = `val_${values.size + 1}`;
        values.set(id, bytes);
        return Response.json(
          {
            key: `runs/${match.groups?.runId}/values/${id}`,
            size: bytes.length,
            sha256,
          },
          { status: 201 }
        );
      }
      const stored = values.get(match.groups?.valueId ?? "");
      return stored === undefined
        ? new Response(null, { status: 404 })
        : new Response(stored as BodyInit);
    },
  });
  stops.push(() => api.stop(true));
  const apiUrl = `http://localhost:${api.port}`;

  test("SDK-039: an output over the 1 MiB answer limit is uploaded and answered as a value reference", async () => {
    const big = { blob: "x".repeat(1_200_000) };
    const { job } = recordingJob("j", () => big);
    const response = await serve({
      jobs: [job],
      signingSecret: SECRET,
      apiUrl,
    })(await signedRequest({ job: "j" }));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe(
      "application/vnd.strait.value-ref+json"
    );
    const ref = await response.json();
    expect(ref.size).toBe(JSON.stringify(big).length);
    expect(ref.sha256).toBe(
      createHash("sha256").update(JSON.stringify(big)).digest("hex")
    );
    const stored = values.get(String(ref.key).split("/").at(-1) ?? "");
    expect(new TextDecoder().decode(stored)).toBe(JSON.stringify(big));
    expect(seen.at(-1)).toEqual({
      method: "POST",
      path: "/v2/sdk/runs/run_01J9Z3V6Q7RUN/values",
      authorization: `Bearer ${RUN_TOKEN}`,
    });
  });

  test("SDK-039: an output over the 10 MiB cap fails with the declared error strait.value_too_large, not retried", async () => {
    const { job } = recordingJob("j", () => "y".repeat(10 * 1024 * 1024 + 1));
    const before = values.size;
    const response = await serve({
      jobs: [job],
      signingSecret: SECRET,
      apiUrl,
    })(await signedRequest({ job: "j" }));
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      type: "strait.value_too_large",
      retry: false,
    });
    expect(values.size).toBe(before);
  });

  test("SDK-039: a payload sent as a value reference is read with the run token and checked before the job runs", async () => {
    const payload = new TextEncoder().encode(
      JSON.stringify({ rows: Array.from({ length: 1000 }, (_, i) => i) })
    );
    values.set("val_payload", payload);
    const ref = JSON.stringify({
      key: "runs/run_01J9Z3V6Q7RUN/values/val_payload",
      size: payload.length,
      sha256: createHash("sha256").update(payload).digest("hex"),
    });
    const { job, calls } = recordingJob(
      "j",
      (input) => (input as { rows: number[] }).rows.length
    );
    const handler = serve({ jobs: [job], signingSecret: SECRET, apiUrl });
    const response = await handler(
      await signedRequest({
        job: "j",
        body: ref,
        contentType: "application/vnd.strait.value-ref+json",
      })
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toBe(1000);
    expect(calls.length).toBe(1);

    const wrongHash = ref.replace(SHA256_FIELD, `"sha256":"${"0".repeat(64)}"`);
    const refused = await handler(
      await signedRequest({
        job: "j",
        body: wrongHash,
        contentType: "application/vnd.strait.value-ref+json",
      })
    );
    expect(refused.status).toBe(503);
    expect(await refused.json()).toMatchObject({
      type: "strait.value_unavailable",
      retry: true,
    });
    expect(calls.length).toBe(1);
  });
});
