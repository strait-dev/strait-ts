/**
 * Registration as Effects over the few calls it makes, so the Effect client and the Promise client share it. Jobs
 * are kept in step one by one on `/v2/jobs` (there is no bulk sync route): a job that is not there is created, one
 * that differs from the code is updated, and one that matches is left alone, so a second run with the same code
 * sends no write. Workflows and the code version go in one `POST /v2/workflows/register`, which the server answers
 * `unchanged` for the same code version with the same definitions.
 *
 * @module
 */
import { Effect } from "effect";
import type {
  CreateJobRequest,
  Job,
  RegisterWorkflowsRequest,
  RegisterWorkflowsResponse,
  UpdateJobRequest,
} from "../client/_generated/types";
import type { StraitError } from "../client/errors";
import { straitError } from "../client/errors";
import type { EnvironmentId, JobId } from "../client/ids";
import { isStraitError } from "../job/context";
import { codeVersionFor } from "./code-version";
import type { JobFields, RegisteredJobLike } from "./request";
import type {
  RegisterOptions,
  RegisterResult,
  RegisterWorkflowsOptions,
  SyncedJob,
  SyncJobsOptions,
} from "./types";
import {
  checkSlugs,
  createJobBody,
  handlerUrl,
  jobFields,
  registerWorkflowsBody,
} from "./request";

/** The calls registration makes. */
export interface RegistrationApi {
  readonly createJob: (
    body: CreateJobRequest
  ) => Effect.Effect<Job, StraitError>;
  /** The job with this slug in the environment of the key, or `undefined`. */
  readonly findJob: (
    slug: string
  ) => Effect.Effect<Job | undefined, StraitError>;
  readonly registerWorkflows: (
    body: RegisterWorkflowsRequest
  ) => Effect.Effect<RegisterWorkflowsResponse, StraitError>;
  readonly updateJob: (
    id: JobId,
    body: UpdateJobRequest
  ) => Effect.Effect<Job, StraitError>;
}

/** Runs a builder of `./request`, which throws a `StraitError`, as an Effect. */
const build = <A>(make: () => A): Effect.Effect<A, StraitError> =>
  Effect.try({
    try: make,
    catch: (cause) =>
      isStraitError(cause)
        ? cause
        : straitError("strait.invalid_config", String(cause)),
  });

/** Whether two JSON values are the same, whatever the order of their keys. */
const sameJson = (a: unknown, b: unknown): boolean => {
  if (a === b) {
    return true;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, index) => sameJson(item, b[index]))
    );
  }
  if (
    a === null ||
    b === null ||
    typeof a !== "object" ||
    typeof b !== "object"
  ) {
    return false;
  }
  const left = Object.entries(a);
  const right = b as Record<string, unknown>;
  return (
    left.length === Object.keys(right).length &&
    left.every(([key, value]) => key in right && sameJson(value, right[key]))
  );
};

/** The fields of the code that the job on the server does not have yet. */
const changedFields = (job: Job, fields: JobFields): UpdateJobRequest => {
  const changed: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    const current = (job as unknown as Record<string, unknown>)[key];
    if (!sameJson(current, value)) {
      changed[key] = value;
    }
  }
  return changed as UpdateJobRequest;
};

const syncJob = Effect.fn("strait.register.syncJob")(function* (
  api: RegistrationApi,
  job: RegisteredJobLike,
  options: SyncJobsOptions
) {
  const fields = yield* build(() => jobFields(job, options.url));
  const existing = yield* api.findJob(job.slug);
  if (existing === undefined) {
    const body = yield* build(() => createJobBody(job, options));
    const created = yield* api.createJob(body);
    return { slug: job.slug, id: created.id, status: "created" } as const;
  }
  const changed = changedFields(existing, fields);
  if (Object.keys(changed).length === 0) {
    return {
      slug: job.slug,
      id: existing.id,
      status: "unchanged",
    } as const;
  }
  const updated = yield* api.updateJob(existing.id, changed);
  return { slug: job.slug, id: updated.id, status: "updated" } as const;
});

/** Keeps the jobs of one handler in step with the code, one by one. */
export const syncJobsWith = Effect.fn("strait.register.syncJobs")(function* (
  api: RegistrationApi,
  options: SyncJobsOptions
) {
  yield* build(() => {
    handlerUrl(options.url);
    checkSlugs(options.jobs, "jobs");
  });
  const synced: SyncedJob[] = [];
  for (const job of options.jobs) {
    synced.push(yield* syncJob(api, job, options));
  }
  return synced as readonly SyncedJob[];
});

/** Registers the workflows of one handler and its code version. */
export const registerWorkflowsWith = Effect.fn(
  "strait.register.registerWorkflows"
)(function* (api: RegistrationApi, options: RegisterWorkflowsOptions) {
  const body = yield* build(() => registerWorkflowsBody(options));
  return yield* api.registerWorkflows(body);
});

/** Registers the jobs, then the workflows, of one handler. */
export const registerWith = Effect.fn("strait.register.register")(function* (
  api: RegistrationApi,
  options: RegisterOptions
) {
  const workflows = options.workflows ?? [];
  // The version the running code reports: the option, STRAIT_CODE_VERSION, the host's commit or the definitions hash.
  const codeVersion =
    workflows.length === 0
      ? ""
      : yield* codeVersionFor({
          codeVersion: options.codeVersion,
          jobs: options.jobs,
          workflows,
        });
  const jobs = yield* syncJobsWith(api, {
    url: options.url,
    jobs: options.jobs ?? [],
    environmentId: options.environmentId,
    signingSecret: options.signingSecret,
  });
  if (workflows.length === 0) {
    return { jobs } satisfies RegisterResult;
  }
  const registered = yield* registerWorkflowsWith(api, {
    url: options.url,
    codeVersion,
    workflows,
    signingSecret: options.signingSecret,
    activate: options.activate,
  });
  return { jobs, workflows: registered } satisfies RegisterResult;
});

/** Finds the job of a slug in a page of `GET /v2/jobs?slug=`. */
export const pickJob = (
  page: { readonly data: readonly Job[] | null },
  slug: string,
  environmentId: EnvironmentId | undefined
): Job | undefined =>
  (page.data ?? []).find(
    (job) =>
      job.slug === slug &&
      (environmentId === undefined || job.environment_id === environmentId)
  );
