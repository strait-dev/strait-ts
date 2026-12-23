/**
 * WFL-232: the versions of the workflow protocol. Version 1.0 is the only one, so there is no previous version that
 * still works yet; this client runs a call of 1.0, refuses a call of any other version with the versions it speaks,
 * and a save that Strait refuses as too old ends the call and says to update @strait/ts.
 */
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import signatures from "../../contracts/protocol/workflow/v1/testdata/vectors/signatures.json";
import { serve } from "../../src/serve";
import { defineWorkflow } from "../../src/workflow/index";
import type * as Wire from "../../src/workflow/protocol/wire";
import { baseCall, Drive, WORKFLOW_SECRET } from "./drive";
import { STRAIT_API } from "./http-strait";

const flow = defineWorkflow({ name: "flow" }, async (_input: unknown, step) =>
  step.run("charge", () => ({ charged: true }))
);

const handlerOf = () =>
  serve({
    workflows: [flow],
    signingSecret: WORKFLOW_SECRET,
    apiUrl: STRAIT_API,
    codeVersion: baseCall.code_version,
  });

describe("WFL-232: An SDK on the previous protocol version", () => {
  test("WFL-232: a call of protocol 1.0, the version this client speaks, runs", async () => {
    const drive = new Drive();
    const response = await handlerOf()(await drive.request(drive.nextCall()));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      protocol: "1.0",
      outcome: "completed",
      output: { charged: true },
    });
  });

  for (const [protocol, fix] of [
    ["0.9", "Update the Strait server"],
    ["2.0", "Update @strait/ts to a version that speaks protocol 2.0"],
    ["1.1", "Update @strait/ts to a version that speaks protocol 1.1"],
  ] as const) {
    test(`WFL-232: a call of protocol ${protocol} is refused protocol_unsupported with the versions this client speaks, and no code runs`, async () => {
      let ran = 0;
      const counted = defineWorkflow(
        { name: "flow" },
        async (_input: unknown, step) =>
          step.run("charge", () => {
            ran += 1;
            return null;
          })
      );
      const drive = new Drive();
      const call = { ...drive.nextCall(), protocol } as Wire.Call;
      const response = await serve({
        workflows: [counted],
        signingSecret: WORKFLOW_SECRET,
        apiUrl: STRAIT_API,
        codeVersion: baseCall.code_version,
      })(await drive.request(call));
      expect(response.status).toBe(400);
      expect(response.headers.get("strait-refusal")).toBe(
        "protocol_unsupported"
      );
      const body = (await response.json()) as Record<string, string>;
      expect(body).toMatchObject({
        protocol: "1.0",
        refusal: "protocol_unsupported",
        minimum_version: "1.0",
        maximum_version: "1.0",
      });
      expect(body.message).toContain(fix);
      expect(ran).toBe(0);
      expect(drive.strait.requests).toHaveLength(0);
    });
  }

  for (const intake of ["direct", "http", "stream"] as const) {
    test(`WFL-232: a save that Strait answers upgrade_required ends the call failed with strait.protocol_error and says to update @strait/ts (${intake} intake)`, async () => {
      const drive = new Drive({
        intake,
        script: {
          errors: [{ request: 1, status: 400, code: "upgrade_required" }],
        },
      });
      const outcome = await drive.call(flow);
      expect(outcome.outcome).toBe("failed");
      expect(outcome.error?.type).toBe("strait.protocol_error");
      expect(outcome.error?.message).toContain("Update @strait/ts");
      expect(drive.strait.requests).toHaveLength(1);
    });
  }
});

interface SignatureCase {
  readonly body?: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly name: string;
  readonly now: number;
  readonly secrets: readonly { readonly secret: string }[];
  readonly want: string;
}

const checkout = defineWorkflow(
  { name: "checkout" },
  async (input: { readonly order_id: string }) => ({ order: input.order_id })
);

describe("signatures.json through serve()", () => {
  afterEach(() => {
    setSystemTime();
  });

  for (const vector of signatures.cases as readonly SignatureCase[]) {
    test(`signatures.json: ${vector.name}`, async () => {
      setSystemTime(new Date(vector.now * 1000));
      const handler = serve({
        workflows: [checkout],
        signingSecret: vector.secrets.map((each) => each.secret),
        apiUrl: STRAIT_API,
        // The code version of the calls of signatures.json.
        codeVersion: "2026-12-14.1",
      });
      const response = await handler(
        new Request("https://app.example.com/api/strait", {
          method: "POST",
          headers: {
            "content-type": "application/vnd.strait.workflow-call+json",
            ...vector.headers,
          },
          body: vector.body ?? signatures.body,
        })
      );
      if (vector.want === "ok") {
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toBe(
          "application/vnd.strait.workflow-outcome+json"
        );
        expect(response.headers.get("strait-refusal")).toBeNull();
      } else {
        expect(response.status).toBe(401);
        expect(response.headers.get("strait-refusal")).toBe(vector.want);
        expect(await response.text()).not.toContain("ord_123");
      }
    });
  }

  for (const vector of signatures.describe_cases as readonly SignatureCase[]) {
    test(`signatures.json, a describe call: ${vector.name}`, async () => {
      setSystemTime(new Date(vector.now * 1000));
      const handler = serve({
        workflows: [checkout],
        signingSecret: vector.secrets.map((each) => each.secret),
        apiUrl: STRAIT_API,
        codeVersion: "2026-12-14.1",
      });
      const response = await handler(
        new Request("https://app.example.com/api/strait", {
          method: "POST",
          headers: { "content-type": "application/json", ...vector.headers },
          body: vector.body ?? signatures.body,
        })
      );
      if (vector.want === "describe") {
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({
          code_version: "2026-12-14.1",
          workflows: [{ slug: "checkout" }],
        });
      } else if (vector.want === "invalid_signature") {
        expect(response.status).toBe(401);
        expect(await response.text()).not.toContain("checkout");
      } else {
        expect(response.status).toBe(400);
        expect(await response.text()).toContain(vector.want);
      }
    });
  }
});
