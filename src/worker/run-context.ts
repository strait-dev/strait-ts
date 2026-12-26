/**
 * The run API of a worker call. The run API module owns `RunContext`; this file is the one place the
 * worker builds it, from the call's run token and the API URL.
 *
 * @module
 */
import { createClient } from "../client/promise";
import type { RunContext } from "../job/promise";
import { createRunContextFromClient } from "../job/promise";
import type { TaskAssignment } from "./_generated/worker/v1/worker_pb";

/** Builds the `RunContext` of a call on the run API at `apiUrl`, with the call's run token. */
export const runContextFor =
  (apiUrl: string, allowHttp: boolean) =>
  (
    assignment: TaskAssignment,
    signal: AbortSignal,
    deadline: Date | undefined
  ): RunContext =>
    createRunContextFromClient(
      createClient({
        allowHttp,
        apiUrl,
        apiKey: assignment.runTokenJwt,
      }),
      assignment.runId,
      {
        attempt: assignment.attempt,
        idempotencyKey: assignment.idempotencyKey,
        deadline,
        signal,
      }
    );
