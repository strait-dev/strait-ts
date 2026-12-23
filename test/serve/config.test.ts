/** What stops `serve()` from starting, and `verifyRequest` for a route that is not served by it. */
import { describe, expect, test } from "bun:test";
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
