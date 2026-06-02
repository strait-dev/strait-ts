import { describe, expect, test } from "bun:test";

import { defineAgent } from "../src/authoring/agent";
import type { StraitClientLike } from "../src/authoring/create-run-context-from-client";
import { zodSchema } from "../src/index";
import { createDispatcher } from "../src/worker/dispatch";
import type {
  ServerMessage,
  TaskAssignment,
  WorkerMessage,
  WorkerTransport,
} from "../src/worker/types";

const passThroughSchema = zodSchema({
  parse: (input: unknown) => input as { topic: string },
  toJSON: () => ({ type: "object" }),
});

const noop = async (): Promise<unknown> => undefined;
const stubSdk = new Proxy(
  {},
  {
    get: () => noop,
  }
) as Record<string, (input?: unknown) => Promise<unknown>>;
const minimalClient: StraitClientLike = {
  domainsPromise: { sdk: stubSdk },
};

const inMemoryTransport = (sent: WorkerMessage[]): WorkerTransport => ({
  send: (message) => {
    sent.push(message);
    return Promise.resolve();
  },
  receive: () =>
    (async function* () {
      yield* [] as ServerMessage[];
    })(),
  close: () => Promise.resolve(),
});

const makeJwtForRun = (runId: string): string => {
  const header = Buffer.from(JSON.stringify({ alg: "none" })).toString(
    "base64url"
  );
  const body = Buffer.from(JSON.stringify({ run_id: runId })).toString(
    "base64url"
  );
  return `${header}.${body}.sig`;
};

const buildAssignment = (
  overrides: Partial<TaskAssignment>
): TaskAssignment => {
  const runId = overrides.runId ?? "run_agent_1";
  return {
    runId,
    jobSlug: "summarizer",
    queue: "default",
    payloadJson: new TextEncoder().encode(JSON.stringify({ topic: "ai" })),
    timeoutSecs: 60,
    runTokenJwt: makeJwtForRun(runId),
    hmacSignature: "",
    hmacTimestamp: "0",
    metadata: {},
    assignmentId: "asn_default",
    attempt: 1,
    ...overrides,
  };
};

describe("defineAgent + worker dispatch", () => {
  test("agent executes through the worker dispatcher and reports success", async () => {
    const agent = defineAgent({
      name: "Summarizer",
      slug: "summarizer",
      projectId: "proj_1",
      executionMode: "worker",
      schema: passThroughSchema,
      run: (payload) => ({ summary: `summary of ${payload.topic}` }),
    });

    const sent: WorkerMessage[] = [];
    const transport = inMemoryTransport(sent);
    const dispatch = createDispatcher(
      new Map([[agent.slug, agent]]),
      () => minimalClient,
      transport
    );

    const handle = dispatch(buildAssignment({}));
    await handle.promise;

    expect(sent).toHaveLength(1);
    const msg = sent[0];
    expect(msg.kind).toBe("task_result");
    if (msg.kind !== "task_result") {
      throw new Error("expected task_result");
    }
    expect(msg.value.runId).toBe("run_agent_1");
    expect(msg.value.status).toBe("success");
    const decoded = JSON.parse(new TextDecoder().decode(msg.value.outputJson));
    expect(decoded).toEqual({ summary: "summary of ai" });
  });

  test("agent registration carries execution_mode 'worker' and no endpoint_url", () => {
    const agent = defineAgent({
      name: "Worker Agent",
      slug: "worker-agent",
      projectId: "proj_1",
      executionMode: "worker",
      schema: passThroughSchema,
      run: () => ({}),
    });

    const body = agent.toRegistrationBody();
    expect(body.execution_mode).toBe("worker");
    expect(body.endpoint_url).toBeUndefined();
  });
});
