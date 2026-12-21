/**
 * The run API of a worker call. The run API module owns `RunContext`; this file is the one place the
 * worker builds it, from the call's run token and the API URL.
 *
 * @module
 */
import { createRunContextFromClient } from "../authoring/create-run-context-from-client";
import type { RunContext } from "../authoring/job";
import { createClient } from "../client";
import type { TaskAssignment } from "./_generated/worker/v1/worker_pb";

/** Builds the `RunContext` of a call on the run API at `apiUrl`, with the call's run token. */
export const runContextFor =
  (apiUrl: string) =>
  (assignment: TaskAssignment, signal: AbortSignal): RunContext =>
    createRunContextFromClient(
      createClient({
        baseUrl: apiUrl,
        auth: { type: "runToken", token: assignment.runTokenJwt },
      }),
      assignment.runId,
      { attempt: assignment.attempt, signal }
    );
