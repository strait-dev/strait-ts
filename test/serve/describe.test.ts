/**
 * The describe call of `serve()` (CLI-041, SDK half): Strait sends `POST <endpoint>` with `X-Strait-Call: describe`,
 * an `X-Run-Id` of the form `dsc_<ulid>`, the body `{"type":"describe"}` and the usual signature, and `serve()`
 * answers what the running code reports: its protocol, SDK, code version, per-build URL, workflows and jobs. The
 * code version follows the rule of SDK-152, the same on every runtime and the worker.
 */
import { describe, expect, test } from "bun:test";
import { Schema } from "effect";
import { version } from "../../package.json";
import { defineJob } from "../../src/job/define";
import { resolveCodeVersion } from "../../src/register/index";
import { toCloudflareHandler } from "../../src/serve/cloudflare";
import { serve } from "../../src/serve/index";
import { defineWorkflow } from "../../src/workflow/index";
import { Drive, WORKFLOW_SECRET } from "../workflow/drive";
import { ENDPOINT, SECRET, signedRequest } from "./harness";

const SHA256_VERSION = /^sha256:[0-9a-f]{64}$/u;
const RUN_ID = "dsc_01JF8Z3V6Q7RX2K9M4N5P6Q7R8";
const BODY = '{"type":"describe"}';

const sendEmail = defineJob(
  {
    slug: "send-email",
    input: Schema.Struct({ to: Schema.String }),
    output: Schema.Struct({ sent: Schema.String }),
  },
  async (input) => ({ sent: input.to })
);
const checkout = defineWorkflow(
  {
    slug: "checkout",
    input: Schema.Struct({ cartId: Schema.String }),
    versionGonePolicy: "hold",
  },
  () => null
);
const definitions = { jobs: [sendEmail], workflows: [checkout] };

/** A describe call as Strait sends it, signed with `SECRET` unless the options say otherwise. */
const describeCall = (
  options: Parameters<typeof signedRequest>[0] = {}
): Promise<Request> =>
  signedRequest({
    runId: RUN_ID,
    body: BODY,
    idempotencyKey: undefined,
    runToken: undefined,
    ...options,
    headers: { "x-strait-call": "describe", ...options.headers },
  });

/** `serve()` with only the variables given, so the host the tests run on does not leak in. */
const handlerWith = (
  env: Readonly<Record<string, string>>,
  extra: { readonly url?: string; readonly codeVersion?: string } = {}
) =>
  serve({
    ...definitions,
    ...extra,
    apiUrl: "https://api.example.com",
    signingSecret: [SECRET, WORKFLOW_SECRET],
    env,
  });

describe("the describe call (CLI-041)", () => {
  test("CLI-041: a signed describe call answers the protocol, the SDK, the code version, the URL, the workflows and the jobs", async () => {
    const response = await handlerWith({})(await describeCall());
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    const answer = await response.json();
    expect(Object.keys(answer).sort()).toEqual([
      "code_version",
      "jobs",
      "protocol",
      "sdk",
      "url",
      "workflows",
    ]);
    expect(answer).toMatchObject({
      protocol: "1.0",
      sdk: `@strait/ts@${version}`,
      url: null,
    });
    expect(answer.jobs).toEqual([
      {
        slug: "send-email",
        input_schema: expect.objectContaining({ type: "object" }),
        result_schema: expect.objectContaining({ type: "object" }),
      },
    ]);
    expect(answer.workflows).toEqual([
      expect.objectContaining({
        slug: "checkout",
        version_gone_policy: "hold",
        input_schema: expect.objectContaining({ type: "object" }),
      }),
    ]);
  });

  test("CLI-041: a workflow of defineWorkflow is described by its slug and runs", async () => {
    const refund = defineWorkflow({ slug: "refund" }, async () => ({
      refunded: true,
    }));
    const handler = serve({
      jobs: [sendEmail],
      workflows: [checkout, refund],
      apiUrl: "https://api.example.com",
      signingSecret: [SECRET, WORKFLOW_SECRET],
      env: {},
    });
    const answer = await (await handler(await describeCall())).json();
    expect(
      answer.workflows.map((workflow: { slug: string }) => workflow.slug)
    ).toEqual(["checkout", "refund"]);
    expect(answer.code_version).toBe(
      await resolveCodeVersion({
        jobs: [sendEmail],
        workflows: [refund, checkout],
        env: {},
      })
    );
    const drive = new Drive();
    const callOf = (workflow: string) =>
      drive.request(
        drive.nextCall({ workflow, code_version: answer.code_version })
      );
    const unknown = await handler(await callOf("other"));
    expect(unknown.status).toBe(404);
    expect(unknown.headers.get("strait-refusal")).toBe("unknown_workflow");
    // The workflow of defineWorkflow runs, and its outcome is the answer.
    const ran = await handler(await callOf("refund"));
    expect(ran.status).toBe(200);
    expect(await ran.json()).toMatchObject({
      outcome: "completed",
      output: { refunded: true },
    });
  });

  test("CLI-041: a workflow of defineWorkflow with schemas is described with input_schema and result_schema, in the hash too", async () => {
    const charge = defineWorkflow(
      {
        slug: "charge",
        input: Schema.Struct({ orderId: Schema.String }),
        output: Schema.Struct({ charged: Schema.Boolean }),
      },
      async () => ({ charged: true })
    );
    const handler = serve({
      workflows: [charge],
      apiUrl: "https://api.example.com",
      signingSecret: [SECRET, WORKFLOW_SECRET],
      env: {},
    });
    const answer = await (await handler(await describeCall())).json();
    expect(answer.workflows).toEqual([
      {
        slug: "charge",
        input_schema: expect.objectContaining({
          type: "object",
          properties: { orderId: { type: "string" } },
        }),
        result_schema: expect.objectContaining({
          type: "object",
          properties: { charged: { type: "boolean" } },
        }),
      },
    ]);
    expect(answer.code_version).toBe(
      await resolveCodeVersion({ workflows: [charge], env: {} })
    );
    expect(answer.code_version).not.toBe(
      await resolveCodeVersion({
        workflows: [defineWorkflow({ slug: "charge" }, () => null)],
        env: {},
      })
    );
  });

  test("CLI-041: the code version is what the running code reports: the hash of its definitions when nothing is set", async () => {
    const handler = handlerWith({});
    const answer = await (await handler(await describeCall())).json();
    const expected = await resolveCodeVersion({ ...definitions, env: {} });
    expect(answer.code_version).toBe(expected);
    expect(answer.code_version).toMatch(SHA256_VERSION);
    // A workflow call for another version is refused with the same version.
    const drive = new Drive();
    const gone = await handler(
      await drive.request(
        drive.nextCall({ workflow: "checkout", code_version: "sha256:0011" })
      )
    );
    expect(gone.status).toBe(410);
    expect((await gone.json()).code_version).toBe(expected);
  });

  test("CLI-041: the code version is the option, else STRAIT_CODE_VERSION, else the host's git commit", async () => {
    const versionOf = async (
      env: Readonly<Record<string, string>>,
      codeVersion?: string
    ) =>
      (
        await (
          await handlerWith(
            env,
            codeVersion === undefined ? {} : { codeVersion }
          )(await describeCall())
        ).json()
      ).code_version;
    expect(await versionOf({ VERCEL_GIT_COMMIT_SHA: "a1b2c3d" })).toBe(
      "a1b2c3d"
    );
    expect(
      await versionOf({ COMMIT_REF: "b2c3d4e", GITHUB_SHA: "c3d4e5f" })
    ).toBe("b2c3d4e");
    expect(
      await versionOf({
        STRAIT_CODE_VERSION: "2026-12-21.1",
        VERCEL_GIT_COMMIT_SHA: "a1b2c3d",
      })
    ).toBe("2026-12-21.1");
    expect(
      await versionOf({ STRAIT_CODE_VERSION: "2026-12-21.1" }, "2026-12-21.2")
    ).toBe("2026-12-21.2");
  });

  test("CLI-041: the per-build URL is the host's URL of the build with the path serve() is mounted on, or the url option", async () => {
    const urlOf = async (env: Readonly<Record<string, string>>, url?: string) =>
      (
        await (
          await handlerWith(
            env,
            url === undefined ? {} : { url }
          )(await describeCall())
        ).json()
      ).url;
    const path = new URL(ENDPOINT).pathname;
    expect(await urlOf({ VERCEL_URL: "shop-git-ab12.vercel.app" })).toBe(
      `https://shop-git-ab12.vercel.app${path}`
    );
    expect(await urlOf({ CF_PAGES_URL: "https://ab12.shop.pages.dev" })).toBe(
      `https://ab12.shop.pages.dev${path}`
    );
    expect(
      await urlOf({
        DEPLOY_URL: "https://5f6e--shop.netlify.app",
        RENDER_EXTERNAL_URL: "https://shop.onrender.com",
      })
    ).toBe(`https://5f6e--shop.netlify.app${path}`);
    expect(
      await urlOf(
        { VERCEL_URL: "shop-git-ab12.vercel.app" },
        "https://preview.shop.example.com/api/strait"
      )
    ).toBe("https://preview.shop.example.com/api/strait");
    expect(await urlOf({})).toBeNull();
  });

  test("CLI-041: an unsigned describe call or one with a bad signature is refused with 401 and says nothing", async () => {
    const handler = handlerWith({});
    const responses = await Promise.all(
      [
        describeCall({ signature: null }),
        describeCall({ secret: "whsec_someone_else" }),
      ].map(async (request) => handler(await request))
    );
    const texts = await Promise.all(
      responses.map((response) => response.text())
    );
    expect(responses.map((response) => response.status)).toEqual([401, 401]);
    for (const text of texts) {
      expect(text).not.toContain("code_version");
      expect(text).not.toContain("send-email");
    }
  });

  test("CLI-041: a signed job call sent again with the describe header, or a body that is not a describe, is refused with 400", async () => {
    const handler = handlerWith({});
    const replayed = await handler(
      await signedRequest({
        headers: { "x-strait-call": "describe" },
      })
    );
    expect(replayed.status).toBe(400);
    expect((await replayed.json()).error.code).toBe("strait.invalid_call");
    const wrongBody = await handler(
      await describeCall({ body: '{"type":"run"}' })
    );
    expect(wrongBody.status).toBe(400);
    expect((await wrongBody.json()).error.code).toBe("strait.invalid_call");
  });

  test("CLI-041: a signed describe call sent again without the describe header runs no job and is refused with 400", async () => {
    let ran = false;
    const handler = serve({
      jobs: [
        defineJob({ slug: "send-email", input: Schema.Unknown }, () => {
          ran = true;
          return Promise.resolve(null);
        }),
      ],
      signingSecret: SECRET,
      env: {},
    });
    const stripped = await signedRequest({
      runId: RUN_ID,
      body: BODY,
      job: "send-email",
    });
    const response = await handler(stripped);
    expect(response.status).toBe(400);
    expect((await response.json()).error.code).toBe("strait.invalid_call");
    expect(ran).toBe(false);
  });

  test("CLI-041: on Cloudflare the Worker's bindings give the secret, the code version and the URL of the build", async () => {
    const worker = toCloudflareHandler(() => definitions);
    const env = {
      STRAIT_SIGNING_SECRET: SECRET,
      STRAIT_API_URL: "https://api.example.com",
      CF_PAGES_COMMIT_SHA: "d4e5f6a",
      CF_PAGES_URL: "https://ab12.shop.pages.dev",
      KV: { get: () => null },
    };
    const response = await worker.fetch(await describeCall(), env);
    expect(response.status).toBe(200);
    const answer = await response.json();
    expect(answer.code_version).toBe("d4e5f6a");
    expect(answer.url).toBe(
      `https://ab12.shop.pages.dev${new URL(ENDPOINT).pathname}`
    );
  });
});
