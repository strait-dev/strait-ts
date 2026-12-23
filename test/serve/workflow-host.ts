/**
 * The workflow call every host makes (SDK-010 to SDK-018): a signed call whose journal holds the result of a step
 * that ran, through the host as its own test mounts `serve()`, against the fake Strait API of
 * `test/workflow/http-strait.ts`.
 */
import { describe, expect, test } from "bun:test";
import type { ServeOptions } from "../../src/serve";
import { defineWorkflow } from "../../src/workflow/index";
import type * as Wire from "../../src/workflow/protocol/wire";
import { baseCall, Drive, WORKFLOW_SECRET } from "../workflow/drive";
import { STRAIT_API } from "../workflow/http-strait";
import type { HostSend } from "./harness";

/** Mounts `serve()` with these options on a host and says how to send it a request. */
export type WorkflowMount = (
  options: ServeOptions
) => Promise<HostSend> | HostSend;

/** The step that ran before this call, as the journal of the call holds it. */
const CHARGED: Wire.Row = {
  name: "charge",
  type: "run",
  state: "completed",
  attempt: 1,
  result: { charge_id: "ch_1" },
};

/** The most bytes of the one save the call sends: a short request, without the journal. */
const SHORT_SAVE_BYTES = 512;

/**
 * SDK-010 to SDK-018: workflow step replay on a host. The step whose result was sent does not run again, the next one
 * runs, the call sends one short save, and the answer is the outcome.
 */
export const workflowHostSuite = (
  host: string,
  row: string,
  mount: WorkflowMount
) => {
  describe(`serve() runs a workflow on ${host}`, () => {
    test(`${row}: Workflow step replay on ${host}: the saved step is skipped, the next step runs, one short request, and the answer carries the outcome`, async () => {
      const ran: string[] = [];
      const checkout = defineWorkflow(
        { name: "flow" },
        async (input: { readonly order: string }, step) => {
          const charge = await step.run("charge", () => {
            ran.push("charge");
            return { charge_id: "ch_new" };
          });
          const shipped = await step.run("ship", () => {
            ran.push("ship");
            return { order: input.order, charge: charge.charge_id };
          });
          return { shipped };
        }
      );
      const drive = new Drive({
        journal: [CHARGED],
        call: { input: { order: "ord_1" } },
      });
      const send = await mount({
        workflows: [checkout],
        signingSecret: WORKFLOW_SECRET,
        apiUrl: STRAIT_API,
        codeVersion: baseCall.code_version,
      });
      const answer = await send(await drive.request(drive.nextCall()));

      expect(ran).toEqual(["ship"]);
      expect(drive.seen.map((each) => `${each.method} ${each.path}`)).toEqual([
        `POST /v2/sdk/runs/${drive.nextCall().run_id}/steps`,
      ]);
      const [save] = drive.strait.requests;
      expect(drive.strait.requests).toHaveLength(1);
      expect(new TextEncoder().encode(save ?? "").length).toBeLessThan(
        SHORT_SAVE_BYTES
      );
      expect(JSON.parse(save ?? "{}")).toMatchObject({
        met: 1,
        steps: [
          {
            name: "ship",
            type: "run",
            state: "completed",
            result: { order: "ord_1", charge: "ch_1" },
          },
        ],
      });
      expect(answer.status).toBe(200);
      expect(answer.contentType).toBe(
        "application/vnd.strait.workflow-outcome+json"
      );
      expect(JSON.parse(answer.body)).toEqual({
        protocol: "1.0",
        outcome: "completed",
        met: 2,
        output: { shipped: { order: "ord_1", charge: "ch_1" } },
      });
    });
  });
};
