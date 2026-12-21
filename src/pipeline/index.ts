/**
 * Pipelines: a graph of steps that the server runs, each step a job or a step type of the server, created on
 * `/v2/pipelines`. `definePipeline` checks the graph where it is written; `registerPipeline` creates it.
 *
 * @module
 */
import type {
  CreatePipelineRequest,
  Operations,
  PipelineStepRequest,
} from "../client/_generated/types";
import { straitError } from "../client/errors";
import type { JobId } from "../client/ids";
import type { StraitClient } from "../client/promise";
import type { AnyJob } from "../job/types";

/**
 * One step of a pipeline: a job to run, the steps it waits for, and the other settings of the server.
 *
 * @example
 * ```ts
 * import type { PipelineStep } from "@strait/ts";
 * import { chargeOrder } from "./jobs";
 *
 * const step: PipelineStep = { job: chargeOrder, dependsOn: ["reserve"], settings: { retry_max_attempts: 3 } };
 * ```
 */
export interface PipelineStep {
  /** The steps that must end before this one starts. */
  readonly dependsOn?: readonly string[] | undefined;
  /** The job the step runs: a job made by `defineJob`, or the id of a job. Left out for a step type without a job. */
  readonly job?: AnyJob | JobId | undefined;
  /** The other settings of the step, as the API takes them. */
  readonly settings?:
    | Omit<PipelineStepRequest, "step_ref" | "depends_on" | "job_id">
    | undefined;
}

/**
 * What a pipeline is: its slug, its steps by name, and the other settings of the server.
 *
 * @example
 * ```ts
 * import type { PipelineDefinition } from "@strait/ts";
 * import { reserveStock } from "./jobs";
 *
 * const definition: PipelineDefinition = { slug: "fulfil-order", steps: { reserve: { job: reserveStock } } };
 * ```
 */
export interface PipelineDefinition {
  /** What the pipeline does. */
  readonly description?: string | undefined;
  /** A name for people. Default: the slug. */
  readonly name?: string | undefined;
  /** The other settings of the pipeline, as the API takes them. */
  readonly settings?:
    | Omit<CreatePipelineRequest, "slug" | "name" | "description" | "steps">
    | undefined;
  /** The slug: letters, digits, dots, underscores and dashes, starting with a letter or a digit. */
  readonly slug: string;
  /** The steps, by their name (`step_ref`). */
  readonly steps: Readonly<Record<string, PipelineStep>>;
}

/**
 * A pipeline whose graph was checked, made by {@link definePipeline}.
 *
 * @example
 * ```ts
 * import { definePipeline, type PipelineSpec } from "@strait/ts";
 * import { reserveStock } from "./jobs";
 *
 * const pipeline: PipelineSpec = definePipeline({ slug: "fulfil-order", steps: { reserve: { job: reserveStock } } });
 * ```
 */
export interface PipelineSpec extends PipelineDefinition {
  readonly kind: "pipeline";
  /** The steps in an order where each comes after the steps it depends on. */
  readonly order: readonly string[];
}

const SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/u;

const invalid = (what: string, field: string) =>
  straitError("strait.invalid_input", what, { field });

const topologicalOrder = (
  steps: Readonly<Record<string, PipelineStep>>
): readonly string[] => {
  const order: string[] = [];
  const state = new Map<string, "visiting" | "done">();
  const visit = (ref: string, path: readonly string[]): void => {
    const seen = state.get(ref);
    if (seen === "done") {
      return;
    }
    if (seen === "visiting") {
      throw invalid(
        `The pipeline steps have a cycle: ${[...path, ref].join(" -> ")}`,
        `steps.${ref}.dependsOn`
      );
    }
    state.set(ref, "visiting");
    for (const dependency of steps[ref]?.dependsOn ?? []) {
      visit(dependency, [...path, ref]);
    }
    state.set(ref, "done");
    order.push(ref);
  };
  for (const ref of Object.keys(steps).sort()) {
    visit(ref, []);
  }
  return order;
};

/**
 * Defines a pipeline and checks its graph: at least one step, every `dependsOn` names a step, and no cycle. Throws a
 * `StraitError` with code `strait.invalid_input` when the graph is wrong.
 *
 * @example
 * ```ts
 * import { definePipeline } from "@strait/ts";
 * import { chargeOrder, reserveStock, shipOrder } from "./jobs";
 *
 * export const fulfilOrder = definePipeline({
 *   slug: "fulfil-order",
 *   steps: {
 *     reserve: { job: reserveStock },
 *     charge: { job: chargeOrder, dependsOn: ["reserve"] },
 *     ship: { job: shipOrder, dependsOn: ["charge"] },
 *   },
 * });
 * ```
 */
export const definePipeline = (
  definition: PipelineDefinition
): PipelineSpec => {
  if (!SLUG.test(definition.slug)) {
    throw invalid(
      `The pipeline slug "${definition.slug}" is not valid: start with a letter or a digit and use letters, digits, dots, underscores and dashes, at most 255 characters`,
      "slug"
    );
  }
  const refs = Object.keys(definition.steps);
  if (refs.length === 0) {
    throw invalid(`The pipeline ${definition.slug} has no steps`, "steps");
  }
  for (const ref of refs) {
    for (const dependency of definition.steps[ref]?.dependsOn ?? []) {
      if (!Object.hasOwn(definition.steps, dependency)) {
        throw invalid(
          `The step ${ref} depends on ${dependency}, which is not a step of the pipeline ${definition.slug}`,
          `steps.${ref}.dependsOn`
        );
      }
    }
  }
  return {
    ...definition,
    kind: "pipeline",
    order: topologicalOrder(definition.steps),
  };
};

/**
 * The body of `POST /v2/pipelines` for a pipeline. A step whose job was made by `defineJob` takes its id from
 * `jobIds`, by slug; a missing one throws a `StraitError` with code `strait.invalid_input`.
 *
 * @example
 * ```ts
 * import { createPipelineRequest, definePipeline, JobId } from "@strait/ts";
 * import { reserveStock } from "./jobs";
 *
 * const fulfilOrder = definePipeline({ slug: "fulfil-order", steps: { reserve: { job: reserveStock } } });
 * const body = createPipelineRequest(fulfilOrder, { "reserve-stock": JobId("job_1") });
 * ```
 */
export const createPipelineRequest = (
  pipeline: PipelineSpec,
  jobIds: Readonly<Record<string, JobId>> = {}
): CreatePipelineRequest => {
  const steps = pipeline.order.map((ref): PipelineStepRequest => {
    const step = pipeline.steps[ref] ?? {};
    const { job } = step;
    let jobId: JobId | undefined;
    if (typeof job === "string") {
      jobId = job;
    } else if (job !== undefined) {
      jobId = jobIds[job.slug];
      if (jobId === undefined) {
        throw invalid(
          `The step ${ref} runs the job ${job.slug}, whose id is not known: register the job first and pass its id in jobIds`,
          `steps.${ref}.job`
        );
      }
    }
    return {
      ...step.settings,
      step_ref: ref,
      ...(step.dependsOn === undefined ? {} : { depends_on: step.dependsOn }),
      ...(jobId === undefined ? {} : { job_id: jobId }),
    };
  });
  return {
    ...pipeline.settings,
    slug: pipeline.slug,
    name: pipeline.name ?? pipeline.slug,
    ...(pipeline.description === undefined
      ? {}
      : { description: pipeline.description }),
    steps,
  };
};

/**
 * Creates a pipeline on the server with `POST /v2/pipelines`.
 *
 * @example
 * ```ts
 * import { createClient, definePipeline, JobId, registerPipeline } from "@strait/ts";
 * import { reserveStock } from "./jobs";
 *
 * const fulfilOrder = definePipeline({ slug: "fulfil-order", steps: { reserve: { job: reserveStock } } });
 * const client = createClient({ baseUrl: "https://api.strait.dev", apiKey: "strait_..." });
 * const created = await registerPipeline(client, fulfilOrder, { "reserve-stock": JobId("job_1") });
 * ```
 */
export const registerPipeline = (
  client: Pick<StraitClient, "pipelines">,
  pipeline: PipelineSpec,
  jobIds: Readonly<Record<string, JobId>> = {}
): Promise<Operations["create-pipeline"]["output"]> =>
  Promise.resolve(pipeline)
    .then((spec) => createPipelineRequest(spec, jobIds))
    .then((body) => client.pipelines.create({ body }));
