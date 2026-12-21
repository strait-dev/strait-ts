import { describe, expect, test } from "bun:test";

import type { StraitClientLike } from "../src/authoring/create-run-context-from-client";
import { computeWebhookSignatureWithTimestamp } from "../src/node/webhooks";
import type { AnyWorkerJob, TaskHandle } from "../src/worker/dispatch";
import { createDispatcher } from "../src/worker/dispatch";
import type {
  TaskAssignment,
  WorkerMessage,
  WorkerTransport,
} from "../src/worker/types";

const SECRET = "FAKE_TEST_SECRET_worker";
const SIG_INVALID_RE = /signature_invalid/u;
const REPLAY_RE = /replay window/u;
const MALFORMED_RE = /malformed_run_token/u;
const RUN_ID_MISMATCH_RE = /run_id_mismatch/u;
const stubResolved = () => Promise.resolve(undefined);

const pickSignature = (
  options: { missingSig?: boolean | undefined; badSig?: boolean | undefined },
  sig: string
): string => {
  if (options.missingSig) {
    return "";
  }
  if (options.badSig) {
    return "deadbeef";
  }
  return sig;
};

const dummyClient: StraitClientLike = {
  domainsPromise: {
    sdk: {
      checkpointRun: stubResolved,
      heartbeatRun: stubResolved,
      progressRun: stubResolved,
      logRun: stubResolved,
      usageRun: stubResolved,
      toolCallRun: stubResolved,
      outputRun: stubResolved,
      waitForEventRun: stubResolved,
      spawnRun: stubResolved,
      continueRun: stubResolved,
      annotateRun: stubResolved,
      completeRun: stubResolved,
      failRun: stubResolved,
      stateRun: stubResolved,
      getStateByRunId: stubResolved,
      getStateByRunIdAndKey: stubResolved,
      deleteState: stubResolved,
      streamRun: stubResolved,
      memoryRun: stubResolved,
      getMemory: stubResolved,
      getMemoryByRunIdAndKey: stubResolved,
    },
  },
};

const makeJwt = (runId: string): string => {
  const header = Buffer.from(JSON.stringify({ alg: "none" })).toString(
    "base64url"
  );
  const body = Buffer.from(JSON.stringify({ run_id: runId })).toString(
    "base64url"
  );
  return `${header}.${body}.sig`;
};

type Captured = WorkerMessage[];

const makeTransport = (captured: Captured): WorkerTransport => {
  const emptyIterable: AsyncIterable<never> = {
    [Symbol.asyncIterator]: () => ({
      next: () => Promise.resolve({ value: undefined as never, done: true }),
    }),
  };
  return {
    send: (message) => {
      captured.push(message);
      return Promise.resolve();
    },
    receive: () => emptyIterable,
    close: () => Promise.resolve(),
  };
};

const okJob: AnyWorkerJob = {
  slug: "ok",
  run: () => ({ ran: true }),
};

const buildAssignment = (
  payload: unknown,
  options: {
    runId?: string | undefined;
    secret?: string | undefined;
    skewSeconds?: number | undefined;
    badSig?: boolean | undefined;
    missingSig?: boolean | undefined;
    badJwt?: boolean | undefined;
    runIdMismatch?: boolean | undefined;
  } = {}
): TaskAssignment => {
  const runId = options.runId ?? "run_1";
  const payloadJson = new TextEncoder().encode(JSON.stringify(payload));
  const timestamp = Math.floor(
    Date.now() / 1000 + (options.skewSeconds ?? 0)
  ).toString();
  const secret = options.secret ?? SECRET;
  const sig = computeWebhookSignatureWithTimestamp(
    timestamp,
    Buffer.from(payloadJson),
    secret
  );
  return {
    runId,
    jobSlug: "ok",
    queue: "q",
    payloadJson,
    timeoutSecs: 30,
    runTokenJwt: options.badJwt
      ? "not.a.jwt 💥"
      : makeJwt(options.runIdMismatch ? "run_DIFFERENT" : runId),
    hmacSignature: pickSignature(options, sig),
    hmacTimestamp: options.missingSig ? "" : timestamp,
    metadata: {},
    assignmentId: "asn_default",
    attempt: 1,
  };
};

const drain = async (handle: TaskHandle): Promise<void> => {
  await handle.promise;
};

describe("worker dispatcher HMAC verification", () => {
  test("accepts a correctly-signed assignment", async () => {
    const captured: Captured = [];
    const transport = makeTransport(captured);
    const dispatch = createDispatcher(
      new Map([["ok", okJob]]),
      () => dummyClient,
      transport,
      undefined,
      { taskSigningSecret: SECRET }
    );
    const handle = dispatch(buildAssignment({ x: 1 }));
    await drain(handle);
    expect(captured).toHaveLength(1);
    const result = captured[0]?.value as { status: string };
    expect(result.status).toBe("success");
  });

  test("rejects an unsigned assignment when secret is set", async () => {
    const captured: Captured = [];
    const transport = makeTransport(captured);
    const dispatch = createDispatcher(
      new Map([["ok", okJob]]),
      () => dummyClient,
      transport,
      undefined,
      { taskSigningSecret: SECRET }
    );
    const handle = dispatch(buildAssignment({ x: 1 }, { missingSig: true }));
    await drain(handle);
    const result = captured[0]?.value as {
      status: string;
      errorMessage: string;
    };
    expect(result.status).toBe("failed");
    expect(result.errorMessage).toMatch(SIG_INVALID_RE);
  });

  test("rejects a wrong-signature assignment", async () => {
    const captured: Captured = [];
    const transport = makeTransport(captured);
    const dispatch = createDispatcher(
      new Map([["ok", okJob]]),
      () => dummyClient,
      transport,
      undefined,
      { taskSigningSecret: SECRET }
    );
    const handle = dispatch(buildAssignment({ x: 1 }, { badSig: true }));
    await drain(handle);
    const result = captured[0]?.value as {
      status: string;
      errorMessage: string;
    };
    expect(result.status).toBe("failed");
    expect(result.errorMessage).toMatch(SIG_INVALID_RE);
  });

  test("rejects a replayed (stale) assignment", async () => {
    const captured: Captured = [];
    const transport = makeTransport(captured);
    const dispatch = createDispatcher(
      new Map([["ok", okJob]]),
      () => dummyClient,
      transport,
      undefined,
      { taskSigningSecret: SECRET }
    );
    const handle = dispatch(
      buildAssignment({ x: 1 }, { skewSeconds: -10 * 60 })
    );
    await drain(handle);
    const result = captured[0]?.value as {
      status: string;
      errorMessage: string;
    };
    expect(result.status).toBe("failed");
    expect(result.errorMessage).toMatch(REPLAY_RE);
  });

  test("rejects an assignment signed with a different secret", async () => {
    const captured: Captured = [];
    const transport = makeTransport(captured);
    const dispatch = createDispatcher(
      new Map([["ok", okJob]]),
      () => dummyClient,
      transport,
      undefined,
      { taskSigningSecret: SECRET }
    );
    const handle = dispatch(
      buildAssignment({ x: 1 }, { secret: "different-secret" })
    );
    await drain(handle);
    const result = captured[0]?.value as { status: string };
    expect(result.status).toBe("failed");
  });

  test("rejects a malformed JWT in runTokenJwt", async () => {
    const captured: Captured = [];
    const transport = makeTransport(captured);
    const dispatch = createDispatcher(
      new Map([["ok", okJob]]),
      () => dummyClient,
      transport,
      undefined,
      { taskSigningSecret: SECRET }
    );
    const handle = dispatch(buildAssignment({ x: 1 }, { badJwt: true }));
    await drain(handle);
    const result = captured[0]?.value as {
      status: string;
      errorMessage: string;
    };
    expect(result.status).toBe("failed");
    expect(result.errorMessage).toMatch(MALFORMED_RE);
  });

  test("rejects when JWT run_id claim does not match assignment", async () => {
    const captured: Captured = [];
    const transport = makeTransport(captured);
    const dispatch = createDispatcher(
      new Map([["ok", okJob]]),
      () => dummyClient,
      transport,
      undefined,
      { taskSigningSecret: SECRET }
    );
    const handle = dispatch(buildAssignment({ x: 1 }, { runIdMismatch: true }));
    await drain(handle);
    const result = captured[0]?.value as {
      status: string;
      errorMessage: string;
    };
    expect(result.status).toBe("failed");
    expect(result.errorMessage).toMatch(RUN_ID_MISMATCH_RE);
  });

  test("skips verification when no secret is configured (back-compat)", async () => {
    const captured: Captured = [];
    const transport = makeTransport(captured);
    const dispatch = createDispatcher(
      new Map([["ok", okJob]]),
      () => dummyClient,
      transport
    );
    const handle = dispatch(buildAssignment({ x: 1 }, { missingSig: true }));
    await drain(handle);
    const result = captured[0]?.value as { status: string };
    expect(result.status).toBe("success");
  });
});
