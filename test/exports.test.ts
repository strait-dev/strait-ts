/**
 * The small public functions that no other test calls: ids, statuses, error links and the pieces of the Effect entry
 * a host uses to run a job itself. `bun run check:exports` fails when a public function has no test.
 */
import { describe, expect, test } from "bun:test";
import { Effect, Option, Schema } from "effect";
import { straitError } from "../src/client/errors";
import {
  defineJob as defineEffectJob,
  executeAttempt,
  HandlerFailed,
  inputJsonSchema,
  makeMemoryRunApi,
} from "../src/effect/index";
import {
  DeploymentId,
  ENDED_RUN_STATUSES,
  EnvironmentId,
  EventSourceId,
  errorLink,
  isRunEnded,
  PipelineId,
  ProjectId,
  RUN_STATUSES,
  RunId,
  ScheduleId,
  StraitError,
  WorkerId,
  WorkflowId,
} from "../src/index";

describe("ids", () => {
  test("a branded id is the same string, so it goes on the wire unchanged", () => {
    expect([
      DeploymentId("dep_1"),
      EnvironmentId("env_1"),
      EventSourceId("src_1"),
      PipelineId("pipe_1"),
      ProjectId("proj_1"),
      ScheduleId("sch_1"),
      WorkerId("wrk_1"),
      WorkflowId("wf_1"),
    ] as string[]).toEqual([
      "dep_1",
      "env_1",
      "src_1",
      "pipe_1",
      "proj_1",
      "sch_1",
      "wrk_1",
      "wf_1",
    ]);
  });
});

describe("isRunEnded", () => {
  test("a run that can still go on has not ended; every other status has", () => {
    expect(RUN_STATUSES.filter((status) => !isRunEnded(status))).toEqual([
      "scheduled",
      "queued",
      "running",
      "waiting",
      "paused",
    ]);
    expect(RUN_STATUSES.filter(isRunEnded)).toEqual([...ENDED_RUN_STATUSES]);
  });
});

describe("errorLink", () => {
  test("drops the SDK prefix, keeps a code of the server, and is the link in the message", () => {
    expect(errorLink("strait.timeout")).toBe(
      "https://docs.strait.dev/errors/timeout"
    );
    expect(errorLink("rate_limited")).toBe(
      "https://docs.strait.dev/errors/rate_limited"
    );
    const error = straitError("strait.timeout", "It took too long");
    expect(error).toBeInstanceOf(StraitError);
    expect(error.message).toContain(errorLink("strait.timeout"));
  });
});

describe("inputJsonSchema", () => {
  test("gives the JSON Schema of what goes in, and nothing for a library without one", async () => {
    const json = await Effect.runPromise(
      inputJsonSchema(
        Schema.Struct({ id: Schema.String, at: Schema.NumberFromString })
      )
    );
    expect(Option.getOrThrow(json)).toMatchObject({
      type: "object",
      required: ["id", "at"],
      properties: { id: { type: "string" }, at: { type: "string" } },
    });
    const bare = {
      "~standard": {
        version: 1,
        vendor: "bare",
        validate: (value: unknown) => ({ value }),
      },
    } as const;
    expect(await Effect.runPromise(inputJsonSchema(bare))).toEqual(
      Option.none()
    );
  });
});

describe("executeAttempt", () => {
  const seen: unknown[] = [];
  const job = defineEffectJob(
    {
      slug: "charge-order",
      input: Schema.Struct({ amount: Schema.Finite }),
    },
    (input) => {
      seen.push(input);
      return Effect.succeed({ charged: input.amount });
    }
  );

  test("runs the handler on an input the host already checked, without checking it again", async () => {
    const { api } = await Effect.runPromise(makeMemoryRunApi());
    const meta = { runId: RunId("run_1"), attempt: 1 };
    expect(
      await Effect.runPromise(executeAttempt(job, { amount: 5 }, api, meta))
    ).toEqual({ kind: "completed", output: { charged: 5 } });
    // runJob refuses this one.
    expect(
      await Effect.runPromise(executeAttempt(job, { amount: "5" }, api, meta))
    ).toEqual({ kind: "completed", output: { charged: "5" } });
    expect(seen).toEqual([{ amount: 5 }, { amount: "5" }]);
  });

  test("HandlerFailed is caught by its tag and keeps what the handler threw", async () => {
    const declined = new Error("card declined");
    const caught = await Effect.runPromise(
      Effect.fail(new HandlerFailed({ cause: declined })).pipe(
        Effect.catchTag("HandlerFailed", (failed) =>
          Effect.succeed(failed.cause)
        )
      )
    );
    expect(caught).toBe(declined);
  });
});
