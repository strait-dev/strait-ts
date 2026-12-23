/**
 * T8: 300 jobs in one app typecheck in at most 1 second on the reference machine, an Apple M1 Pro. A slower machine sets its
 * own limit in `STRAIT_TYPES_LIMIT_MS`. The number of types the compiler makes is the same on every machine, so it
 * has a limit too.
 *
 * @module
 */
import { Config, Effect, FileSystem, Path } from "effect";
import { CheckTypesError, compile } from "./workspace";

const JOBS = 300;
const LIMIT_MS = 1000;
/** 1.05 times what the 300 jobs and their app take, so a type that compares each job with each other one shows here. */
const LIMIT_INSTANTIATIONS = 533_000;
const ROUNDS = 3;
const TOTAL = /^Total time:\s+(?<seconds>[\d.]+)s$/mu;
const INSTANTIATIONS = /^Instantiations:\s+(?<count>\d+)$/mu;

const job = (index: number): string => `
export const job${index} = defineJob(
  { slug: "job-${index}", input: z.object({ in${index}: z.string(), n: z.number() }), output: z.object({ out${index}: z.number() }) },
  async (input) => ({ out${index}: input.n })
);
export const run${index} = async (step: Step) => (await step.invoke("job", job${index}, { in${index}: "a", n: 1 })).out${index} + 1;
export const sent${index} = async (strait: StraitClient) => (await (await strait.trigger(job${index}, { in${index}: "a", n: 1 })).output()).out${index} + 1;
export const remote${index} = () => remote.app.jobs["job-${index}"].trigger({ in${index}: "a", n: 1 });
export const test${index} = testJob(job${index}, { in${index}: "a", n: 1 });`;

/**
 * Writes the file of 300 jobs, each with its own schemas, a workflow step that invokes it, a trigger of it with the definition and by its slug, and a test, and one app with all of them.
 *
 * @example
 * ```ts
 * yield* writeManyJobs(workspace);
 * ```
 */
export const writeManyJobs = Effect.fn("writeManyJobs")(function* (
  workspace: string
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const jobs = Array.from({ length: JOBS }, (_, index) => job(index));
  const list = jobs.map((_, index) => `job${index}`).join(", ");
  yield* fs.makeDirectory(path.join(workspace, "speed"), { recursive: true });
  yield* fs.writeFileString(
    path.join(workspace, "speed", "many.ts"),
    `import { createClient, defineApp, defineJob, type Step, type StraitClient } from "@strait/ts";
import { serve } from "@strait/ts/serve";
import { testJob } from "@strait/ts/testing";
import { z } from "zod";
${jobs.join("\n")}
export const app = defineApp({ jobs: [${list}] });
const remote = createClient<typeof app>();
export const handler = serve({ jobs: [${list}] });
`
  );
});

/**
 * Compiles the 300 jobs three times and takes the best time: the others had to share the processor.
 *
 * @example
 * ```ts
 * const { problem, summary } = yield* checkSpeed(workspace, tsc);
 * ```
 */
export const checkSpeed = Effect.fn("checkSpeed")(
  function* (workspace: string, tsc: string) {
    const limit = yield* Config.Int("STRAIT_TYPES_LIMIT_MS").pipe(
      Config.withDefault(LIMIT_MS)
    );
    const rounds = yield* Effect.forEach(Array.from({ length: ROUNDS }), () =>
      compile(workspace, tsc, "tsconfig.speed.json", ["--extendedDiagnostics"])
    );
    const wrong = rounds.find(({ diagnostics }) => diagnostics.length > 0);
    if (wrong !== undefined) {
      return yield* CheckTypesError.make({
        message: `The ${JOBS} jobs do not compile: ${wrong.diagnostics[0]?.message}`,
      });
    }
    const times = rounds.map(
      ({ output }) => Number(TOTAL.exec(output)?.groups?.seconds) * 1000
    );
    const best = Math.round(Math.min(...times));
    const count = Number(
      INSTANTIATIONS.exec(rounds[0]?.output ?? "")?.groups?.count
    );
    if (Number.isNaN(best) || Number.isNaN(count)) {
      return yield* CheckTypesError.make({
        message: "tsc --extendedDiagnostics printed no time or no count",
      });
    }
    const summary = `${JOBS} jobs typecheck in ${best} ms (limit ${limit}), with ${count} instantiations (limit ${LIMIT_INSTANTIATIONS}).`;
    return {
      summary,
      problem:
        best > limit || count > LIMIT_INSTANTIATIONS ? summary : undefined,
    };
  },
  Effect.catchTag("ConfigError", (error) =>
    CheckTypesError.make({ message: error.message })
  )
);
