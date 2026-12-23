/**
 * An error of the Promise API starts its stack at the line of the user that made the call.
 */
import { describe, expect, test } from "bun:test";
import { inspect } from "bun";
import { atCaller, callerOf } from "../../src/client/caller";
import { StraitError } from "../../src/client/errors";
import { JobId, RunId } from "../../src/client/ids";
import { createClient } from "../../src/client/promise";
import {
  register,
  registerWorkflows,
  resolveCodeVersion,
  syncJobs,
} from "../../src/register/index";
import { recordingContext } from "../support/recording-context";
import { collect } from "./flavors";

const RUN_ID = RunId("run_1");
const client = createClient({
  baseUrl: "https://api.test",
  apiKey: "k",
  fetch: () => Promise.reject(new Error("no network")),
  retry: { attempts: 0 },
});

const TRIGGER = { path: { job_id: JobId("job_1") }, body: {} };
const HANDLER = { url: "https://shop.test/api", codeVersion: "v1" };

/** Each call of the Promise API, in a function whose name must be the first line of the stack. */
const CALLS: Readonly<Record<string, () => Promise<unknown>>> = {
  operation: async function userCode() {
    await client.runs.get({ path: { run_id: RUN_ID } });
  },
  waitForRun: async function userCode() {
    await client.waitForRun(RUN_ID);
  },
  triggerAndWait: async function userCode() {
    await client.triggerAndWait(TRIGGER);
  },
  subscribe: async function userCode() {
    const messages = client.subscribe(RUN_ID);
    await collect(messages);
  },
  paginate: async function userCode() {
    const runs = client.paginate(client.runs.list);
    await collect(runs);
  },
  createClient: async function userCode() {
    const wrong = createClient({ baseUrl: "nowhere", apiKey: "k" });
    await wrong.runs.list();
  },
  registerWorkflows: async function userCode() {
    await registerWorkflows(client, {
      ...HANDLER,
      workflows: [{ slug: "a" }],
    });
  },
  register: async function userCode() {
    await register(client, { ...HANDLER, workflows: [{ slug: "a" }] });
  },
  syncJobs: async function userCode() {
    await syncJobs(client, { url: "not a url", jobs: [] });
  },
  "ctx.reportCost": async function userCode() {
    await recordingContext("run_1").ctx.reportCost(-1);
  },
  "ctx.data.set": async function userCode() {
    await recordingContext("run_1").ctx.data.set("", 1);
  },
  resolveCodeVersion: async function userCode() {
    await resolveCodeVersion({ codeVersion: "not valid \n" });
  },
};

describe("the stack of an error", () => {
  for (const [name, call] of Object.entries(CALLS)) {
    test(`${name} starts at the line of the user, and shows no Effect`, async () => {
      const error: unknown = await call().catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(StraitError);
      const { stack = "", message } = error as Error;
      expect(stack).toStartWith(`StraitError: ${message}\n`);
      const [first] = stack
        .slice(stack.indexOf(message) + message.length + 1)
        .split("\n");
      expect(first).toContain("userCode");
      expect(first).toContain("caller.test.ts");
      expect(stack).not.toContain("node_modules/effect");
      expect(stack).not.toContain("/src/");
      // What the console prints has the same line.
      expect(inspect(error)).toContain("caller.test.ts");
    });
  }

  test("works in a runtime that has no Error.captureStackTrace", () => {
    const { captureStackTrace } = Error;
    Reflect.deleteProperty(Error, "captureStackTrace");
    try {
      const boundary = () => callerOf(boundary);
      const error = atCaller(new Error("late"), boundary());
      expect(error.stack).toStartWith("Error: late\n");
      expect(error.stack).toContain("caller.test.ts");
    } finally {
      Error.captureStackTrace = captureStackTrace;
    }
  });

  test("a value that is no error, and a caller without a stack, change nothing", () => {
    expect(atCaller("text", {})).toBe("text");
    const error = new Error("own");
    const { stack } = error;
    expect(atCaller(error, {}).stack).toBe(stack);
  });
});
