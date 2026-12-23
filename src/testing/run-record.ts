/**
 * What a job asked of Strait in a test, read from the in-memory run API.
 *
 * @module
 * @internal
 */
import { Effect } from "effect";
import type {
  JobRun,
  SDKRunEvent,
  SDKSpawnRequest,
  SDKStreamChunkRequest,
} from "../client/_generated/types";
import { JobId, ProjectId, RunId } from "../client/ids";
import type { MemoryRunApi, RunApiCall, RunApiShape } from "../job/run-api";
import type { LogLevel } from "../job/types";
import type { TestJobRecord, TestLogLine } from "./types";

const inputsOf = (
  calls: readonly RunApiCall[],
  name: RunApiCall["name"]
): readonly unknown[] =>
  calls.filter((call) => call.name === name).map((call) => call.input);

const logsOf = (calls: readonly RunApiCall[]): readonly TestLogLine[] =>
  (inputsOf(calls, "events") as readonly (readonly SDKRunEvent[])[])
    .flat()
    .filter((event) => event.type === "log")
    .map(({ data, level, message }) => ({
      level: level as LogLevel,
      message: message ?? "",
      ...(data === undefined ? {} : { data }),
    }));

/** What the job asked of Strait until now. */
export const recordOf = (memory: MemoryRunApi): Effect.Effect<TestJobRecord> =>
  Effect.all([memory.calls, memory.data, memory.memory]).pipe(
    Effect.map(([calls, data, kept]) => {
      const seen = new Map<string, number>();
      return {
        calls,
        logs: logsOf(calls),
        streamed: (inputsOf(calls, "chunk") as readonly SDKStreamChunkRequest[])
          .map(({ chunk }) => chunk)
          .join(""),
        spawned: (inputsOf(calls, "spawn") as readonly SDKSpawnRequest[]).map(
          ({ job_slug: slug, payload }) => {
            const nth = (seen.get(slug) ?? 0) + 1;
            seen.set(slug, nth);
            return { slug, input: payload };
          }
        ),
        data,
        memory: kept,
      };
    })
  );

/** The run that `ctx.continueAsNew` starts. */
const continuationOf = (api: RunApiShape, payload: unknown): JobRun => ({
  id: RunId("run_continued"),
  job_id: JobId("job_test"),
  project_id: ProjectId("proj_test"),
  continuation_of: api.runId,
  payload,
  status: "queued",
  triggered_by: "manual",
  attempt: 1,
  created_at: "1970-01-01T00:00:00.000Z",
  debug_mode: false,
  job_version: 1,
  lineage_depth: 1,
  priority: 0,
});

/** The run API of a test: `ctx.continueAsNew` gets a run, as in Strait, and this one goes on. */
export const testApiOf = ({ api }: MemoryRunApi): RunApiShape => ({
  ...api,
  continue: (body) =>
    api.continue(body).pipe(
      Effect.catchIf(
        (error) => error.code === "not_supported_for_kind",
        () => Effect.succeed(continuationOf(api, body.payload))
      )
    ),
});
