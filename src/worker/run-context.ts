/**
 * The run API of a worker call. The run API module owns `RunContext`; this file is the one place the
 * worker builds it, from the call's run token and the API URL.
 *
 * @module
 */
import { timestampDate } from "@bufbuild/protobuf/wkt";
import { Option, Schema } from "effect";
import { createClient } from "../client/promise";
import type { RunContext } from "../job/promise";
import { createRunContextFromClient } from "../job/promise";
import type { TaskAssignment } from "./_generated/worker/v1/worker_pb";

const DECODER = new TextDecoder();
const decodeJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Unknown)
);

/** The JSON value of these bytes. As over HTTP, a checkpoint that cannot be read is none. */
const jsonOrNone = (bytes: Uint8Array): unknown =>
  Option.getOrUndefined(decodeJson(DECODER.decode(bytes)));

/** What the attempts before this one left: the server sends it from the second attempt on. */
const earlierOf = ({
  checkpointAt,
  lastCheckpointJson,
  previousError,
}: TaskAssignment) => ({
  lastCheckpoint: jsonOrNone(lastCheckpointJson),
  lastCheckpointAt:
    checkpointAt === undefined
      ? undefined
      : timestampDate(checkpointAt).toISOString(),
  previousError: previousError === "" ? undefined : previousError,
});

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
        ...earlierOf(assignment),
        attempt: assignment.attempt,
        idempotencyKey: assignment.idempotencyKey,
        deadline,
        signal,
      }
    );
