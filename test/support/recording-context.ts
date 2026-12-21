/**
 * A Promise run context on the in-memory run API, and what it sent, for tests of code that takes a `RunContext`.
 */
import { Effect } from "effect";
import type { SDKRunEvent } from "../../src/client/_generated/types";
import { RunId } from "../../src/client/ids";
import {
  makeAttemptGuard,
  makeLogBuffer,
  makeRunContext,
} from "../../src/job/context";
import type { RunContext } from "../../src/job/promise";
import { toPromiseContext } from "../../src/job/promise";
import type { RunApiCall } from "../../src/job/run-api";
import { makeMemoryRunApi } from "../../src/job/run-api";

/** What a recording context sent, with the log buffer flushed. */
export interface Recorded {
  readonly calls: readonly RunApiCall[];
  readonly events: readonly SDKRunEvent[];
  readonly named: (name: RunApiCall["name"]) => readonly unknown[];
}

export const recordingContext = (
  runId = "run_test"
): { readonly ctx: RunContext; readonly record: () => Promise<Recorded> } => {
  const memory = Effect.runSync(makeMemoryRunApi({ runId: RunId(runId) }));
  const attempt = Effect.runSync(makeAttemptGuard);
  const logs = makeLogBuffer(memory.api, attempt);
  const ctx = toPromiseContext(
    makeRunContext(
      memory.api,
      { runId: RunId(runId), attempt: 1 },
      attempt,
      logs
    ),
    new AbortController().signal
  );
  const record = async (): Promise<Recorded> => {
    await Effect.runPromise(logs.flush);
    const calls = await Effect.runPromise(memory.calls);
    return {
      calls,
      events: calls
        .filter((call) => call.name === "events")
        .flatMap((call) => call.input as readonly SDKRunEvent[]),
      named: (name) =>
        calls.filter((call) => call.name === name).map((call) => call.input),
    };
  };
  return { ctx, record };
};
