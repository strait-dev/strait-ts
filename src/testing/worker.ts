/**
 * `testWorker` and `testTool`: jobs and tools on the real core of the worker, against a gateway in memory. The entry
 * loads this module when a test calls one of them, since it needs the packages of a worker, which are optional peers.
 *
 * @module
 * @internal
 */
import { create } from "@bufbuild/protobuf";
import { Effect, Layer } from "effect";
import { Mac, SecureRandom } from "effect/crypto";
import { RunId } from "../client/ids";
import type { ErrorOf, OutputJsonOf } from "../definition/carried";
import { contextOn } from "../job/bridge";
import type { MemoryRunApi } from "../job/run-api";
import { makeMemoryRunApi } from "../job/run-api";
import type { AnyJob } from "../job/types";
import { makeLog } from "../log/logger";
import { checkTools } from "../tools/catalog";
import type { AnyTool } from "../tools/define";
import type { TaskAssignment } from "../worker/_generated/worker/v1/worker_pb";
import { TaskResultSchema } from "../worker/_generated/worker/v1/worker_pb";
import type { WorkerJob } from "../worker/call";
import { runJobCall } from "../worker/call";
import { workerOn } from "../worker/create";
import type { WorkerError } from "../worker/errors";
import type { AnyWorkflow } from "../workflow/authoring/types";
import { aborted, CANCELED } from "./call-options";
import { TestEngineErrorClass } from "./errors";
import { makeTestGateway } from "./gateway";
import { recordOf, testApiOf } from "./run-record";
import type {
  TestJobResult,
  TestToolOptions,
  TestToolResult,
  TestToolResultOf,
  TestWorker,
  TestWorkerOptions,
  TestWorkerRunOptions,
} from "./types";
import type { MemoryValues } from "./worker-calls";
import { assignmentOf, endOf, memoryValues } from "./worker-calls";

const SLOTS = 8;

/** Runs one call of a tool as a worker runs it, with no worker. */
export const callTool = (
  tool: AnyTool,
  input: unknown,
  options: TestToolOptions
): Effect.Effect<TestToolResult<unknown>, TestEngineErrorClass> =>
  Effect.gen(function* () {
    const { byName } = yield* checkTools([tool], new Set()).pipe(
      Effect.mapError(
        ({ message }) =>
          new TestEngineErrorClass({
            code: "strait.test_invalid_tool",
            message,
          })
      )
    );
    const values: MemoryValues = new Map();
    const assignment = yield* assignmentOf({
      slug: tool.name,
      input,
      nth: 1,
      options,
      values,
    });
    const call = runJobCall(assignment, {
      jobs: new Map(),
      tools: byName,
      secrets: [],
      knownSecrets: () => [],
      log: makeLog(false, () => []),
      // A tool gets no run API.
      runContext: () => {
        throw new Error("A tool has no run context");
      },
    }).pipe(
      // One call is one entry point: it provides the memory and WebCrypto once.
      // @effect-diagnostics-next-line strictEffectProvide:off
      Effect.provide(
        Layer.merge(
          memoryValues(values),
          Mac.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto))
        )
      )
    );
    const end = yield* Effect.raceFirst(aborted(options.signal), call);
    return end === "canceled"
      ? CANCELED
      : yield* endOf<unknown, never>(create(TaskResultSchema, end), [], values);
  });

const notOnWorker = (what: string, field: "jobs" | "tools") =>
  new TestEngineErrorClass({
    code: "strait.test_not_on_worker",
    message: `The test worker does not have ${what}. Add it to ${field} of testWorker.`,
  });

/** Starts a test worker, for {@link testWorker}. */
export const startWorker = (
  options: TestWorkerOptions
): Effect.Effect<TestWorker, WorkerError> => {
  const slots = options.slots ?? SLOTS;
  const jobs = new Map((options.jobs ?? []).map((job) => [job.slug, job]));
  const tools = new Map((options.tools ?? []).map((tool) => [tool.name, tool]));
  const values: MemoryValues = new Map();
  const gateway = makeTestGateway(slots);
  /** What the job of each call asked of Strait, by assignment. */
  const memories = new Map<string, MemoryRunApi>();
  let count = 0;

  const worker = workerOn(
    {
      apiKey: "sk_test",
      apiUrl: "https://api.strait.dev",
      jobs: (options.jobs ?? []) as readonly WorkerJob[],
      tools: options.tools,
      slots,
      drainTimeout: options.drainTimeout,
      reconnect: options.reconnect,
      logger: options.logger ?? false,
    },
    {
      link: gateway.link,
      values: memoryValues(values),
      runContext: (assignment, signal, deadline) => {
        const memory = memories.get(assignment.assignmentId);
        if (memory === undefined) {
          throw new Error(`No run API for ${assignment.assignmentId}`);
        }
        return contextOn(
          testApiOf(memory),
          {
            runId: RunId(assignment.runId),
            attempt: assignment.attempt,
            idempotencyKey: assignment.idempotencyKey,
            deadline,
          },
          signal
        );
      },
    }
  );
  const end = () => Effect.runPromise(gateway.end);
  worker.closed.then(end, end);

  const assign = (slug: string, input: unknown, callOptions: TestToolOptions) =>
    Effect.suspend(() => {
      count += 1;
      return assignmentOf({
        slug,
        input,
        nth: count,
        options: callOptions,
        values,
      });
    });
  /** The result of the call, or `"canceled"`: the race interrupts the call, and the gateway cancels it. */
  const deliver = (assignment: TaskAssignment, { signal }: TestToolOptions) =>
    Effect.raceFirst(aborted(signal), gateway.call(assignment));

  const run = Effect.fn("run")(function* (
    job: AnyJob | AnyWorkflow,
    input: unknown,
    runOptions: TestWorkerRunOptions
  ) {
    const known = jobs.get(job.slug);
    if (known === undefined) {
      return yield* notOnWorker(`the job "${job.slug}"`, "jobs");
    }
    const assignment = yield* assign(job.slug, input, runOptions);
    const id = assignment.assignmentId;
    const memory = yield* makeMemoryRunApi({
      runId: RunId(assignment.runId),
      data: runOptions.data,
      memory: runOptions.memory,
    });
    memories.set(id, memory);
    const result = yield* deliver(assignment, runOptions).pipe(
      Effect.ensuring(Effect.sync(() => memories.delete(id)))
    );
    const record = yield* recordOf(memory);
    return result === "canceled"
      ? { ...CANCELED, ...record }
      : { ...(yield* endOf(result, known.errors, values)), ...record };
  });

  const call = Effect.fn("call")(function* (
    tool: AnyTool,
    input: unknown,
    toolOptions: TestToolOptions
  ) {
    if (!tools.has(tool.name)) {
      return yield* notOnWorker(`the tool "${tool.name}"`, "tools");
    }
    const result = yield* deliver(
      yield* assign(tool.name, input, toolOptions),
      toolOptions
    );
    return result === "canceled"
      ? CANCELED
      : yield* endOf<unknown, never>(result, [], values);
  });

  const handle: TestWorker = {
    run: <J extends AnyJob | AnyWorkflow>(
      job: J,
      input: unknown,
      runOptions: TestWorkerRunOptions = {}
    ) =>
      Effect.runPromise(run(job, input, runOptions)) as Promise<
        TestJobResult<OutputJsonOf<J>, ErrorOf<J>>
      >,
    call: <T extends AnyTool>(
      tool: T,
      input: unknown,
      toolOptions: TestToolOptions = {}
    ) =>
      Effect.runPromise(call(tool, input, toolOptions)) as Promise<
        TestToolResultOf<T>
      >,
    dropConnection: () => Effect.runPromise(gateway.drop),
    drain: worker.drain,
    stop: worker.stop,
  };
  return Effect.as(
    Effect.tryPromise({
      try: () => worker.start(),
      // The one error start() rejects with.
      catch: (error) => error as WorkerError,
    }),
    handle
  );
};
