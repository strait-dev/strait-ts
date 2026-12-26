/**
 * `register` as an Effect over the few calls it makes, so the Effect client and the Promise client share it. It reads
 * what Strait has, works out what differs from the code, and then writes only that. A dry run stops before the first
 * write, so its answer comes from the same plan. The same code a second time writes nothing.
 *
 * Jobs are kept in step one by one on `/v2/jobs`. The workflows of `serve()` go in one `POST /v2/workflows/register`; a
 * worker registers its own when it connects. Schedules are kept in step on `/v2/schedules` once their target exists.
 *
 * @module
 */
import { Effect, Option, Result } from "effect";
import type {
  CreateJobRequest,
  CreateScheduleRequest,
  Job,
  Me,
  RegisterWorkflowsRequest,
  RegisterWorkflowsResponse,
  RegisterWorkflowsWorkflow,
  ScheduleResponse,
  UpdateJobRequest,
  UpdateScheduleRequest,
  WorkflowResponse,
  WorkflowVersionDetail,
} from "../client/_generated/types";
import type { StraitError } from "../client/errors";
import { straitError } from "../client/errors";
import type {
  EnvironmentId,
  JobId,
  ScheduleId,
  WorkflowId,
} from "../client/ids";
import type { AnyApp } from "../definition/app";
import type { AnySchema } from "../definition/carried";
import type { ScheduleBody } from "../definition/settings";
import { SCHEDULE_PREFIX, scheduleBodies } from "../definition/settings";
import { isStraitError } from "../job/context";
import type { AnyJob } from "../job/types";
import { validate } from "../workflow/authoring/schema";
import type { AnyWorkflow } from "../workflow/authoring/types";
import { codeVersionFor, setVariable } from "./code-version";
import type { Difference } from "./diff";
import {
  jobDifference,
  nameInCode,
  scheduleDifference,
  workflowDifference,
} from "./diff";
import { handlerUrl } from "./endpoint";
import { invalid } from "./invalid";
import type { JobFields } from "./request";
import {
  checkCount,
  checkSigningSecret,
  checkSlugs,
  jobFields,
  registerWorkflowsBody,
  workflowBody,
} from "./request";
import type {
  RegisteredJob,
  RegisteredSchedule,
  RegisteredWorkflow,
  RegisterOptions,
  RegisterResult,
  RegisterServeOptions,
} from "./types";

type Call<A> = Effect.Effect<A, StraitError>;

/** The calls registration makes. */
export interface RegistrationApi {
  readonly createJob: (body: CreateJobRequest) => Call<Job>;
  readonly createSchedule: (
    body: CreateScheduleRequest
  ) => Call<ScheduleResponse>;
  readonly deleteSchedule: (id: ScheduleId) => Call<unknown>;
  /** The jobs with this slug that the key reaches. */
  readonly jobs: (slug: string) => Call<readonly Job[]>;
  /** Whether the workflow has the code version, current or not. */
  readonly knows: (id: WorkflowId, codeVersion: string) => Call<boolean>;
  readonly me: Call<Me>;
  /** Whether a run of the workflow is paused, as a run that is held is. */
  readonly paused: (id: WorkflowId) => Call<boolean>;
  readonly registerWorkflows: (
    body: RegisterWorkflowsRequest
  ) => Call<RegisterWorkflowsResponse>;
  readonly schedules: Call<readonly ScheduleResponse[]>;
  readonly updateJob: (id: JobId, body: UpdateJobRequest) => Call<Job>;
  readonly updateSchedule: (
    id: ScheduleId,
    body: UpdateScheduleRequest
  ) => Call<ScheduleResponse>;
  readonly version: (
    id: WorkflowId,
    versionId: string
  ) => Call<WorkflowVersionDetail>;
  readonly workflows: Call<readonly WorkflowResponse[]>;
}

/** How many reads go at once. */
const READS = { concurrency: 5 } as const;

/** Runs a builder that throws a `StraitError`, as an Effect. */
const build = <A>(make: () => A): Call<A> =>
  Effect.try({
    try: make,
    catch: (cause) =>
      isStraitError(cause)
        ? cause
        : straitError("strait.invalid_config", String(cause)),
  });

/**
 * The options of an app behind `serve()`, or `undefined` for one on a worker. It refuses what the types do, for
 * JavaScript.
 */
const serveOptions = (
  app: unknown,
  options: RegisterOptions | undefined
): RegisterServeOptions | undefined => {
  if (typeof app === "object" && app !== null && "url" in app) {
    throw invalid(
      "app",
      "register takes the app and its options apart since 0.8. Write register(client, defineApp({ jobs, workflows }), { url })"
    );
  }
  if (typeof app !== "object" || app === null || !("jobs" in app)) {
    throw invalid(
      "app",
      "register got no app. Pass the value of defineApp({ jobs, workflows })"
    );
  }
  if (options?.url !== undefined && options.worker !== undefined) {
    throw invalid(
      "worker",
      "register got both url and worker. Pass url for an app behind serve(), or worker: true for one on createWorker()"
    );
  }
  if (options?.worker === true) {
    return;
  }
  if (typeof options?.url !== "string") {
    throw invalid(
      "url",
      "register got no url. Pass the public URL of the serve() handler, or worker: true when the app runs on createWorker()"
    );
  }
  handlerUrl(options.url);
  return options;
};

/** A schedule of the code, with what it starts. */
interface WantedSchedule {
  readonly body: ScheduleBody;
  readonly input: AnySchema | undefined;
  readonly kind: "job" | "workflow";
  readonly slug: string;
}

const wantedSchedules = (
  kind: "job" | "workflow",
  definition: AnyJob | AnyWorkflow
): readonly WantedSchedule[] =>
  scheduleBodies(
    definition.settings.schedules,
    `${kind} "${definition.slug}"`
  ).map((body) => ({
    body,
    kind,
    slug: definition.slug,
    input: definition.input,
  }));

/** Checks the input of a schedule with the schema of its target, before anything is written. */
const checkInput = Effect.fnUntraced(function* ({
  body,
  input,
  kind,
  slug,
}: WantedSchedule) {
  if (input === undefined) {
    return;
  }
  const checked = yield* validate(input, body.payload);
  if (Result.isFailure(checked)) {
    const field = `schedules.${nameInCode(body.name)}.input`;
    return yield* invalid(
      field,
      `In the ${kind} "${slug}", ${field} does not fit the input schema: ${checked.failure}`
    );
  }
});

/** What `register` does with one job. */
interface JobPlan {
  readonly existing: Job | undefined;
  readonly fields: JobFields;
  readonly result: RegisteredJob;
  readonly slug: string;
  readonly update: UpdateJobRequest;
}

interface JobContext {
  /** Whether the path of the handler may have changed, which a job of Strait does not show. */
  readonly moved: boolean;
  readonly signingSecret: string | undefined;
}

const jobPlan = (
  slug: string,
  fields: JobFields,
  existing: Job | undefined,
  { moved, signingSecret }: JobContext
): JobPlan => {
  if (existing === undefined) {
    return {
      existing,
      fields,
      slug,
      update: {},
      result: { slug, status: "created", changes: [] },
    };
  }
  const { body, changes } = jobDifference(existing, fields, moved);
  // A job that leaves its worker is called over HTTP from now on, with the secret of the handler.
  const update =
    body.dispatch_mode === "http" && signingSecret !== undefined
      ? { ...body, endpoint_signing_secret: signingSecret }
      : body;
  return {
    existing,
    fields,
    slug,
    update,
    result: {
      slug,
      id: existing.id,
      status: changes.length === 0 ? "unchanged" : "updated",
      changes,
    },
  };
};

/**
 * Finds the job of a slug in the environment. A slug is unique in a project, so one that a job of another environment
 * has cannot be created here, and that job is not this one: it is refused.
 */
const findJob = Effect.fnUntraced(function* (
  api: RegistrationApi,
  slug: string,
  environmentId: EnvironmentId | undefined
) {
  const found = (yield* api.jobs(slug)).filter((each) => each.slug === slug);
  const [other] = found;
  const job = found.find(
    (each) =>
      environmentId === undefined || each.environment_id === environmentId
  );
  if (job !== undefined || other === undefined) {
    return job;
  }
  const owner =
    other.environment_id === undefined
      ? "belongs to no environment"
      : `belongs to the environment ${other.environment_id}`;
  return yield* straitError(
    "conflict",
    `The job "${slug}" ${owner}, and register works in the environment ${environmentId}. A slug is unique in a project, so register did not touch that job. Use another slug here, or register in the environment of that job`,
    { field: "slug" }
  );
});

/** Writes the plan of one job that is in Strait. */
const updateJob = (
  api: RegistrationApi,
  { existing, result, update }: JobPlan
): Call<RegisteredJob> =>
  existing === undefined || result.status !== "updated"
    ? Effect.succeed(result)
    : Effect.as(api.updateJob(existing.id, update), result);

/** Writes the plan of one job. */
const applyJob = Effect.fn("strait.register.job")(function* (
  api: RegistrationApi,
  plan: JobPlan,
  environmentId: EnvironmentId | undefined,
  context: JobContext
) {
  const { signingSecret } = context;
  const { fields, slug } = plan;
  if (plan.existing !== undefined) {
    return yield* updateJob(api, plan);
  }
  const { dispatch_mode, ...rest } = fields;
  return yield* api
    .createJob({
      slug,
      ...rest,
      ...(dispatch_mode === "worker" ? { dispatch_mode } : {}),
      ...(signingSecret === undefined
        ? {}
        : { endpoint_signing_secret: signingSecret }),
      ...(environmentId === undefined ? {} : { environment_id: environmentId }),
    })
    .pipe(
      Effect.map(({ id }): RegisteredJob => ({ ...plan.result, id })),
      // Another deploy may have created it since it was looked up.
      Effect.catchIf(
        (error) => error.status === 409,
        (error) =>
          Effect.flatMap(findJob(api, slug, environmentId), (found) =>
            found === undefined
              ? Effect.fail(
                  straitError(
                    "conflict",
                    `The job "${slug}" was not created, and this API key does not reach a job with that slug. A slug is unique in a project, and a job of another environment may have this one: use another slug here`,
                    { status: 409, field: "slug", cause: error }
                  )
                )
              : updateJob(api, jobPlan(slug, fields, found, context))
          )
      )
    );
});

/** What `register` does with the workflows of `serve()`. */
interface WorkflowsPlan {
  /** Whether the registration has to be sent. */
  readonly send: boolean;
  readonly workflows: readonly RegisteredWorkflow[];
}

const planWorkflow = Effect.fnUntraced(function* (
  api: RegistrationApi,
  body: RegisterWorkflowsWorkflow,
  existing: WorkflowResponse | undefined,
  target: {
    readonly activate: boolean;
    readonly codeVersion: string;
    readonly url: string;
  },
  retry: Readonly<Record<string, unknown>>
) {
  const { slug } = body;
  if (existing === undefined) {
    return {
      send: true,
      workflow: {
        slug,
        status: "created",
        changes: [],
        current: true,
      } satisfies RegisteredWorkflow as RegisteredWorkflow,
    };
  }
  const { current_version: version, id } = existing;
  const isCurrent = version?.code_version === target.codeVersion;
  // A version that Strait knows and that is not the current one stays so, unless `activate` asks for it.
  if (
    !(isCurrent || target.activate) &&
    (yield* api.knows(id, target.codeVersion))
  ) {
    return {
      send: true,
      workflow: {
        slug,
        id,
        status: "unchanged",
        changes: [],
        current: false,
      } satisfies RegisteredWorkflow as RegisteredWorkflow,
    };
  }
  const detail =
    version === undefined ? undefined : yield* api.version(id, version.id);
  const changes = workflowDifference(existing, detail, {
    body,
    retry,
    codeVersion: target.codeVersion,
    url: target.url,
  });
  // The registration of a version also lets its held runs go on, and nothing else does.
  const holds =
    (body.version_gone_policy ?? existing.version_gone_policy) === "hold" &&
    changes.length === 0 &&
    (yield* api.paused(id));
  return {
    send: changes.length > 0 || holds,
    workflow: {
      slug,
      id,
      status: changes.length === 0 ? "unchanged" : "updated",
      changes,
      current: true,
    } satisfies RegisteredWorkflow as RegisteredWorkflow,
  };
});

/** What `register` does with one schedule. */
interface SchedulePlan {
  readonly body: ScheduleBody | undefined;
  readonly difference?: Difference<UpdateScheduleRequest>;
  readonly result: RegisteredSchedule;
}

/** The place of a definition in Strait: its id once it exists. */
type Ids = ReadonlyMap<string, string>;

const keyOf = (kind: string, slug: string): string => `${kind}/${slug}`;

const planSchedule = (
  { body, kind, slug }: WantedSchedule,
  existing: ScheduleResponse | undefined,
  registered: boolean
): SchedulePlan => {
  const about = {
    name: nameInCode(body.name),
    target: { kind, slug },
  } as const;
  if (existing === undefined) {
    return {
      body,
      result: {
        ...about,
        status: registered ? "created" : "not_registered",
        changes: [],
      },
    };
  }
  const difference = scheduleDifference(existing, body);
  const { changes } = difference;
  return {
    body,
    difference,
    result: {
      ...about,
      id: existing.id,
      status: changes.length === 0 ? "unchanged" : "updated",
      changes,
    },
  };
};

/** The plan of every schedule: those of the code, then the ones that left it. Only a marked one is ever deleted. */
const planSchedules = (
  wanted: readonly WantedSchedule[],
  existing: readonly ScheduleResponse[],
  ids: Ids,
  missing: ReadonlySet<string>
): readonly SchedulePlan[] => {
  const slugs = new Map([...ids].map(([key, id]) => [id, key] as const));
  const marked = existing.filter(
    (schedule) =>
      schedule.name.startsWith(SCHEDULE_PREFIX) && slugs.has(schedule.target.id)
  );
  const kept = wanted.map((schedule) => {
    const key = keyOf(schedule.kind, schedule.slug);
    return planSchedule(
      schedule,
      marked.find(
        ({ name, target }) =>
          name === schedule.body.name && slugs.get(target.id) === key
      ),
      !missing.has(key)
    );
  });
  const known = new Set(kept.map(({ result }) => result.id));
  const gone = marked
    .filter(({ id }) => !known.has(id))
    .map((schedule): SchedulePlan => {
      const [kind = "", ...slug] = (slugs.get(schedule.target.id) ?? "").split(
        "/"
      );
      return {
        body: undefined,
        result: {
          name: nameInCode(schedule.name),
          target: {
            kind: kind === "job" ? "job" : "workflow",
            slug: slug.join("/"),
          },
          id: schedule.id,
          status: "deleted",
          changes: [],
        },
      };
    });
  return [...kept, ...gone];
};

/** Writes the plan of one schedule. */
const applySchedule = Effect.fn("strait.register.schedule")(function* (
  api: RegistrationApi,
  { body, difference, result }: SchedulePlan,
  ids: Ids
) {
  const { id, status, target } = result;
  if (id !== undefined && status === "deleted") {
    yield* api.deleteSchedule(id).pipe(
      Effect.catchIf(
        (error) => error.status === 404,
        () => Effect.void
      )
    );
    return result;
  }
  if (id !== undefined && status === "updated" && difference !== undefined) {
    yield* api.updateSchedule(id, difference.body);
    return result;
  }
  const targetId = ids.get(keyOf(target.kind, target.slug));
  if (status !== "created" || body === undefined || targetId === undefined) {
    return result;
  }
  const created = yield* api.createSchedule({
    target: { kind: target.kind, id: targetId },
    ...body,
  });
  return { ...result, id: created.id };
});

const signingSecretMissing = (what: string): StraitError =>
  invalid(
    "signingSecret",
    `${what} is new in Strait, and register got no signingSecret. Strait would make one that serve() does not know, and serve() would refuse every call. Set STRAIT_SIGNING_SECRET, or pass signingSecret, to the secret of serve()`
  );

/** Refuses what would be called over HTTP with a secret that nobody has. */
const checkSecret = (
  url: string | undefined,
  signingSecret: string | undefined,
  jobs: readonly JobPlan[],
  send: boolean,
  known: readonly WorkflowResponse[]
): Call<void> => {
  if (url === undefined || signingSecret !== undefined) {
    return Effect.void;
  }
  const job = jobs.find(
    ({ existing, update }) =>
      existing === undefined || update.dispatch_mode === "http"
  );
  if (job !== undefined) {
    return Effect.fail(signingSecretMissing(`The job "${job.slug}"`));
  }
  const hasSecret = known.some(
    ({ current_version: version }) => version?.url === url
  );
  return send && !hasSecret
    ? Effect.fail(signingSecretMissing("The URL of the workflows"))
    : Effect.void;
};

/**
 * Whether the path of the handler may be a new one. Strait shows the whole URL of a workflow and only the host of a
 * job's, so a workflow of the app tells it, and `activate` says so.
 */
const hasMoved = (
  serve: RegisterServeOptions | undefined,
  registered: readonly (WorkflowResponse | undefined)[]
): boolean =>
  serve !== undefined &&
  (serve.activate === true ||
    registered.some((workflow) => {
      const url = workflow?.current_version?.url;
      return url !== undefined && url !== serve.url;
    }));

/** Brings Strait in line with an app, or says what that would change. */
export const registerWith = Effect.fn("strait.register")(function* (
  api: RegistrationApi,
  app: AnyApp,
  options: RegisterOptions
) {
  const serve = yield* build(() => serveOptions(app, options));
  const url = serve?.url;
  const { environmentId } = options;
  const signingSecret =
    options.signingSecret ??
    Option.getOrUndefined(yield* setVariable("STRAIT_SIGNING_SECRET"));
  const { jobs, workflows = [] } = app;
  const checked = yield* build(() => {
    checkSlugs(jobs, "jobs");
    checkSlugs(workflows, "workflows");
    checkSigningSecret(signingSecret);
    if (url !== undefined) {
      checkCount(workflows);
    }
    return {
      jobs: jobs.map(
        (job) =>
          [
            job.slug,
            {
              ...jobFields(job, url),
              dispatch_mode: url === undefined ? "worker" : "http",
            } satisfies JobFields as JobFields,
          ] as const
      ),
      bodies: workflows.map(workflowBody),
      schedules: [
        ...jobs.flatMap((job) => wantedSchedules("job", job)),
        ...workflows.flatMap((workflow) =>
          wantedSchedules("workflow", workflow)
        ),
      ],
    };
  });
  yield* Effect.forEach(checked.schedules, checkInput, { discard: true });
  const behindServe = url !== undefined && workflows.length > 0;
  const codeVersion = behindServe
    ? yield* codeVersionFor({
        codeVersion: serve?.codeVersion,
        jobs,
        workflows,
      })
    : undefined;

  const me = yield* api.me;
  const environment = environmentId ?? me.environment_id;
  // A workflow is known in the environment of the key and in no other one.
  const inStrait =
    workflows.length === 0
      ? []
      : (yield* api.workflows).filter(
          (workflow) => workflow.environment_id === me.environment_id
        );
  const existingOf = (slug: string) =>
    inStrait.find((workflow) => workflow.slug === slug);
  const context: JobContext = {
    signingSecret,
    moved: hasMoved(
      serve,
      workflows.map(({ slug }) => existingOf(slug))
    ),
  };
  const jobPlans = yield* Effect.forEach(
    checked.jobs,
    ([slug, fields]) =>
      Effect.map(findJob(api, slug, environment), (existing) =>
        jobPlan(slug, fields, existing, context)
      ),
    READS
  );
  const plan: WorkflowsPlan =
    url === undefined || codeVersion === undefined
      ? {
          send: false,
          workflows: workflows.map(({ slug }): RegisteredWorkflow => {
            const id = existingOf(slug)?.id;
            return id === undefined
              ? { slug, status: "not_registered", changes: [] }
              : { slug, id, status: "unchanged", changes: [] };
          }),
        }
      : yield* Effect.forEach(
          checked.bodies,
          (body) =>
            planWorkflow(
              api,
              body,
              existingOf(body.slug),
              { codeVersion, url, activate: serve?.activate === true },
              { ...(body.retry as object | undefined) }
            ),
          READS
        ).pipe(
          Effect.map((all) => ({
            send: serve?.activate === true || all.some((one) => one.send),
            workflows: all.map((one) => one.workflow),
          }))
        );
  yield* checkSecret(url, signingSecret, jobPlans, plan.send, inStrait);

  const ids = new Map<string, string>();
  const keep = (
    kind: "job" | "workflow",
    all: readonly { readonly id?: string | undefined; readonly slug: string }[]
  ) => {
    for (const { id, slug } of all) {
      if (id !== undefined) {
        ids.set(keyOf(kind, slug), id);
      }
    }
  };
  keep(
    "job",
    jobPlans.map(({ result }) => result)
  );
  keep("workflow", plan.workflows);
  const missing = new Set(
    plan.workflows
      .filter(({ status }) => status === "not_registered")
      .map(({ slug }) => keyOf("workflow", slug))
  );
  // Schedules are asked for only when a target exists: one that is new has none.
  const schedulePlans = planSchedules(
    checked.schedules,
    ids.size === 0 ? [] : yield* api.schedules,
    ids,
    missing
  );
  const where = {
    ...(me.project_id === undefined ? {} : { projectId: me.project_id }),
    ...(environment === undefined ? {} : { environmentId: environment }),
    ...(codeVersion === undefined ? {} : { codeVersion }),
  };
  if (options.dryRun === true) {
    return {
      ...where,
      dryRun: true,
      jobs: jobPlans.map(({ result }) => result),
      workflows: plan.workflows,
      schedules: schedulePlans.map(({ result }) => result),
    } satisfies RegisterResult as RegisterResult;
  }

  const written = yield* Effect.forEach(jobPlans, (one) =>
    applyJob(api, one, environment, context)
  );
  keep("job", written);
  let registered = plan.workflows;
  if (plan.send && url !== undefined && codeVersion !== undefined) {
    const answer = yield* api.registerWorkflows(
      registerWorkflowsBody({
        url,
        codeVersion,
        signingSecret,
        workflows: checked.bodies,
        activate: serve?.activate,
      })
    );
    registered = plan.workflows.map((workflow) => {
      const now = answer.workflows?.find(({ slug }) => slug === workflow.slug);
      return now === undefined
        ? workflow
        : { ...workflow, id: now.workflow_id, current: now.current };
    });
    keep("workflow", registered);
  }
  const schedules = yield* Effect.forEach(schedulePlans, (one) =>
    applySchedule(api, one, ids)
  );
  const waiting = schedules.filter(({ status }) => status === "not_registered");
  if (waiting.length > 0) {
    const slugs = [...new Set(waiting.map(({ target }) => target.slug))];
    return yield* straitError(
      "strait.workflow_not_registered",
      `Strait does not know the ${slugs.length === 1 ? "workflow" : "workflows"} ${slugs.map((slug) => `"${slug}"`).join(", ")} yet, so ${waiting.length === 1 ? "its schedule is" : "the schedules are"} not created: ${waiting.map(({ name }) => name).join(", ")}. Everything else is registered`,
      { field: "schedules" }
    );
  }
  return {
    ...where,
    dryRun: false,
    jobs: written,
    workflows: registered,
    schedules,
  } satisfies RegisterResult as RegisterResult;
});
