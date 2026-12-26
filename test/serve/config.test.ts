/** What stops `serve()` from starting, and `verifyRequest` for a route that is not served by it. */
import { describe, expect, test } from "bun:test";
import { serve as listen } from "bun";
import { z } from "zod";
import { defineJob } from "../../src/job/define";
import { SignatureRefusal, serve, verifyRequest } from "../../src/serve";
import { defineWorkflow } from "../../src/workflow/index";
import { rejection } from "../client/flavors";
import { endlessRequest, SECRET, signedRequest } from "./harness";

const thrown = (run: () => unknown): { code?: string; message?: string } => {
  try {
    run();
  } catch (error) {
    return error as { code?: string; message?: string };
  }
  throw new Error("serve() started");
};

describe("serve() does not start", () => {
  const flow = defineWorkflow({ slug: "flow" }, () => 1);

  test("with two workflows of one name", () => {
    expect(
      thrown(() => serve({ workflows: [flow, flow], signingSecret: SECRET }))
    ).toMatchObject({
      code: "strait.duplicate_workflow",
      message: expect.stringContaining('"flow"'),
    });
  });

  test("with a workflow Strait cannot register", () => {
    expect(
      thrown(() =>
        serve({
          workflows: [defineWorkflow({ slug: "no spaces" }, () => null)],
          signingSecret: SECRET,
        })
      )
    ).toMatchObject({
      code: "strait.invalid_workflow",
      message: expect.stringContaining('"no spaces"'),
    });
  });

  test("with a workflow that is not one of defineWorkflow, as 0.7 took it", () => {
    const plain = { slug: "checkout", versionGonePolicy: "hold" };
    expect(
      thrown(() =>
        serve({ workflows: [plain] as never, signingSecret: SECRET })
      )
    ).toMatchObject({
      code: "strait.invalid_workflow",
      message: expect.stringContaining("options of defineWorkflow"),
    });
  });

  test("with an empty secret: it never turns the signature check off", () => {
    const before = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      expect(thrown(() => serve({ jobs: [], signingSecret: "" })).code).toBe(
        "strait.missing_secret"
      );
    } finally {
      if (before === undefined) {
        delete process.env.NODE_ENV;
      } else {
        process.env.NODE_ENV = before;
      }
    }
  });
});

describe("the run API over plain http", () => {
  test("a host that is not local needs allowHttp, or STRAIT_ALLOW_HTTP in env", async () => {
    const paths: string[] = [];
    const api = listen({
      port: 0,
      fetch: (request) => {
        paths.push(new URL(request.url).pathname);
        return new Response(null, { status: 204 });
      },
    });
    // This machine, under a name that is not one of the local ones.
    const apiUrl = `http://0.0.0.0:${api.port}`;
    const job = defineJob({ slug: "j", input: z.unknown() }, async (_, ctx) => {
      await ctx.heartbeat();
      return null;
    });
    try {
      const answers = [
        serve({ jobs: [job], signingSecret: SECRET, apiUrl, logger: false }),
        serve({
          jobs: [job],
          signingSecret: SECRET,
          apiUrl,
          allowHttp: true,
          logger: false,
        }),
        serve({
          jobs: [job],
          signingSecret: SECRET,
          apiUrl,
          env: { STRAIT_ALLOW_HTTP: "true" },
          logger: false,
        }),
      ].map(async (handler) => {
        const response = await handler(await signedRequest({ job: "j" }));
        return { status: response.status, text: await response.text() };
      });
      const [refused, allowed, byEnv] = await Promise.all(answers);
      expect(refused?.status).not.toBe(200);
      expect(refused?.text).toContain("STRAIT_ALLOW_HTTP=true");
      expect([allowed?.status, byEnv?.status]).toEqual([200, 200]);
      expect(paths).toHaveLength(2);
    } finally {
      await api.stop(true);
    }
  });
});

describe("verifyRequest", () => {
  test.each([" ", "\n"])(
    "takes the blank secret %j for none, also when the call is signed with it",
    async (blank) => {
      const forged = await signedRequest({
        job: "j",
        runId: "run_1",
        body: "{}",
        secret: blank,
      });
      expect(await rejection(verifyRequest(forged, [blank]))).toMatchObject({
        code: "strait.missing_secret",
      });
    }
  );

  test("does not read a body past the size of a call", async () => {
    const { request: endless, sent } = endlessRequest();
    expect(await rejection(verifyRequest(endless, SECRET))).toMatchObject({
      code: "strait.bad_signature",
    });
    expect(sent()).toBeLessThan(6 * 1024 * 1024);
  });

  const request = () => signedRequest({ job: "j", runId: "run_1", body: "{}" });

  test("accepts a signed request, with the old and the new secret while one rotates", async () => {
    expect(await verifyRequest(await request(), SECRET)).toBeDefined();
    expect(
      await verifyRequest(await request(), ["whsec_new", SECRET])
    ).toBeDefined();
  });

  test("refuses another secret, no secret, a changed body and an unsigned request", async () => {
    const changed = await request();
    const cases: readonly (readonly [Request, string | readonly string[]])[] = [
      [await request(), "whsec_other"],
      [await request(), ""],
      [await request(), []],
      [
        new Request(changed.url, {
          method: "POST",
          headers: changed.headers,
          body: '{"a":1}',
        }),
        SECRET,
      ],
      [new Request(changed.url, { method: "POST", body: "{}" }), SECRET],
    ];
    for (const [given, secret] of cases) {
      // biome-ignore lint/performance/noAwaitInLoops: one refusal after the other
      expect(await rejection(verifyRequest(given, secret))).toBeInstanceOf(
        SignatureRefusal
      );
    }
  });

  test("refuses a request whose body was read before: it cannot be checked", async () => {
    const read = await request();
    await read.text();
    expect(await rejection(verifyRequest(read, SECRET))).toBeInstanceOf(
      SignatureRefusal
    );
  });
});
