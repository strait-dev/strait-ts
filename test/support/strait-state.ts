/**
 * The part of a Strait server that registration talks to, with state, over real HTTP and checked against the contract.
 * It keeps jobs, workflows with their code versions, and schedules, and reads them back as the server does: a zero, an
 * empty text and an empty list are left out, the queue is read as `queue`, a job has 3 attempts and 300 seconds unless
 * told, the URL of a job is read as its scheme and host, a new `retry_policy` replaces the old one, and a job has a debounce window or a batch, never both.
 * The slug of a job is unique in the project, and a key of an environment reaches only the jobs of that environment.
 */
import type { Answer, ContractApi, Handler, SeenCall } from "./contract-api";
import { answer, failure, startContractApi } from "./contract-api";
import { SAMPLE_TIME, sample } from "./contract-schema";

type Stored = Readonly<Record<string, unknown>>;

/** What the server leaves out of an answer. */
const isEmpty = (value: unknown): boolean =>
  value === undefined ||
  value === 0 ||
  value === "" ||
  value === null ||
  (Array.isArray(value) && value.length === 0);

/** Fields of a job that are always there, also when they are empty. */
const ALWAYS = new Set(["endpoint_url", "enabled"]);

const read = (stored: Stored): Stored =>
  Object.fromEntries(
    Object.entries(stored).filter(
      ([name, value]) => ALWAYS.has(name) || !isEmpty(value)
    )
  );

const jobOf = (stored: Stored, wholeUrls = false): Stored => {
  const {
    endpoint_signing_secret: _secret,
    endpoint_url: url,
    queue_name,
    ...rest
  } = stored;
  // A path or a query may hold a token, so Strait shows the scheme and the host.
  const shown =
    typeof url === "string" && url !== "" && !wholeUrls
      ? new URL(url).origin
      : url;
  return read({ ...rest, endpoint_url: shown, queue: queue_name });
};

const seconds = (ms: unknown): number | undefined =>
  typeof ms === "number" ? Math.ceil(ms / 1000) : undefined;

interface Version {
  readonly definition: string;
  readonly detail: Stored;
}

interface Workflow {
  current: string;
  readonly id: string;
  policy: string;
  readonly slug: string;
  readonly versions: Map<string, Version>;
}

export interface StraitState {
  readonly api: ContractApi;
  readonly close: () => Promise<void>;
  /** The jobs by slug, with what was written of them. */
  readonly jobs: Map<string, Stored>;
  /** The workflows with a paused run. */
  readonly paused: Set<string>;
  readonly schedules: Map<string, Stored>;
  readonly url: string;
  readonly workflows: Map<string, Workflow>;
  /** The requests that wrote something, as `POST create-job`. */
  readonly writes: () => readonly SeenCall[];
}

export interface StateOptions {
  readonly me?: Stored;
  /** Handlers of the test, over those of the state. */
  readonly over?: Readonly<Record<string, Handler>>;
  /** Shows the whole URL of a job, as a server may do one day. */
  readonly wholeUrls?: boolean;
}

const PROJECT = "proj_1";
const ENVIRONMENT = "env_1";

/** Starts it. {@link StraitState.close} throws when a request or an answer was not in the contract. */
export const startStrait = async (
  options: StateOptions = {}
): Promise<StraitState> => {
  const jobs = new Map<string, Stored>();
  const schedules = new Map<string, Stored>();
  const workflows = new Map<string, Workflow>();
  const paused = new Set<string>();
  let ids = 0;
  const id = (prefix: string) => {
    ids += 1;
    return `${prefix}_${ids}`;
  };
  const bodyOf = (call: SeenCall) => (call.body ?? {}) as Stored;
  const caller: Stored = {
    project_id: PROJECT,
    environment_id: ENVIRONMENT,
    ...options.me,
  };
  /** A key that is bound to an environment reaches only what is in it. */
  const reaches = (environment: unknown) =>
    caller.environment_id === undefined ||
    caller.environment_id === environment;
  const page = (all: readonly unknown[], call: SeenCall): Answer => {
    const start = Number(call.query.cursor || 0);
    const end = start + Number(call.query.limit || 50);
    const more = end < all.length;
    return answer(200, {
      data: all.slice(start, end),
      has_more: more,
      ...(more ? { next_cursor: String(end) } : {}),
    });
  };
  const workflowOf = ({
    current,
    id: workflowId,
    policy,
    slug,
    versions,
  }: Workflow) =>
    sample("WorkflowResponse", {
      id: workflowId,
      slug,
      enabled: true,
      environment_id: ENVIRONMENT,
      version_gone_policy: policy,
      current_version: sample("WorkflowVersionResponse", {
        ...Object.fromEntries(
          Object.entries(versions.get(current)?.detail ?? {}).filter(
            ([name]) => !DETAIL_ONLY.has(name)
          )
        ),
      }),
    });

  const handlers: Readonly<Record<string, Handler>> = {
    "get-me": () =>
      answer(200, {
        kind: "api_key",
        permissions: ["*"],
        ...caller,
      }),
    "list-jobs": (call) =>
      page(
        [...jobs.values()]
          .filter(
            (job) =>
              reaches(job.environment_id) &&
              (call.query.slug === undefined || job.slug === call.query.slug)
          )
          .map((job) => jobOf(job, options.wholeUrls)),
        call
      ),
    "create-job": (call) => {
      const body = bodyOf(call);
      if (!reaches(body.environment_id)) {
        return failure(403, "forbidden", {
          message: "environment_id does not match authenticated environment",
        });
      }
      if (jobs.has(String(body.slug))) {
        return failure(409, "conflict");
      }
      const job: Stored = {
        project_id: PROJECT,
        dispatch_mode: "http",
        endpoint_url: "",
        enabled: true,
        max_attempts: 3,
        timeout_secs: 300,
        version: 1,
        created_at: SAMPLE_TIME,
        updated_at: SAMPLE_TIME,
        ...body,
        id: id("job"),
      };
      jobs.set(String(body.slug), job);
      return answer(201, jobOf(job));
    },
    "update-job": (call) => {
      const job = [...jobs.values()].find(
        (each) => each.id === call.path.job_id
      );
      if (job === undefined) {
        return failure(404, "not_found");
      }
      const next: Stored = { ...job, ...bodyOf(call) };
      if (Number(next.debounce_window_secs) && Number(next.batch_window_secs)) {
        return failure(422, "validation_error", {
          message: "a job takes a debounce window or a batch window",
        });
      }
      jobs.set(String(job.slug), { ...next, version: Number(job.version) + 1 });
      return answer(200, jobOf(next));
    },
    "list-workflows": (call) =>
      page([...workflows.values()].map(workflowOf), call),
    "list-workflow-versions": (call) =>
      page(
        [
          ...([...workflows.values()]
            .find((each) => each.id === call.path.workflow_id)
            ?.versions.values() ?? []),
        ].map(({ detail }) =>
          sample(
            "WorkflowVersionResponse",
            Object.fromEntries(
              Object.entries(detail).filter(([name]) => !DETAIL_ONLY.has(name))
            )
          )
        ),
        call
      ),
    "get-workflow-version": (call) => {
      const workflow = [...workflows.values()].find(
        (each) => each.id === call.path.workflow_id
      );
      const version = [...(workflow?.versions.values() ?? [])].find(
        ({ detail }) => detail.id === call.path.workflow_version_id
      );
      return version === undefined
        ? failure(404, "not_found")
        : answer(200, version.detail);
    },
    "list-runs": (call) =>
      page(
        paused.has(call.query.target_id ?? "")
          ? [sample("Run", { id: "run_1", kind: "workflow", status: "paused" })]
          : [],
        call
      ),
    "register-workflows": (call) => {
      const body = bodyOf(call);
      const codeVersion = String(body.code_version);
      const list = body.workflows as readonly Stored[];
      const answers = list.map((given) => {
        const slug = String(given.slug);
        const workflow = workflows.get(slug) ?? {
          id: id("wf"),
          slug,
          current: "",
          policy: "move_on",
          versions: new Map<string, Version>(),
        };
        workflows.set(slug, workflow);
        const { version_gone_policy: policy, ...rest } = given;
        const definition = JSON.stringify(rest);
        const known = workflow.versions.get(codeVersion);
        if (known !== undefined && known.definition !== definition) {
          return null;
        }
        const retry = (given.retry ?? {}) as Stored;
        const { max_attempts, ...retryPolicy } = retry;
        workflow.versions.set(codeVersion, {
          definition,
          detail: read({
            id: known?.detail.id ?? id("wfv"),
            workflow_id: workflow.id,
            code_version: codeVersion,
            protocol: "1.0",
            mode: "http",
            url: body.url,
            name: given.name ?? slug,
            description: given.description,
            input_schema: given.input_schema,
            max_attempts: max_attempts ?? 3,
            retry_policy: { backoff: "exponential", ...retryPolicy },
            budget_secs: seconds(given.budget_ms),
            timeout_secs: seconds(given.timeout_ms) ?? 300,
            run_timeout_secs: seconds(given.run_timeout_ms),
            created_at: SAMPLE_TIME,
          }),
        });
        workflow.policy = String(policy ?? workflow.policy);
        if (known === undefined || body.activate === true) {
          workflow.current = codeVersion;
        }
        paused.delete(workflow.id);
        return {
          slug,
          workflow_id: workflow.id,
          status: known === undefined ? "created" : "unchanged",
          current: workflow.current === codeVersion,
          version_gone_policy: workflow.policy,
        };
      });
      return answers.includes(null)
        ? failure(409, "code_version_conflict")
        : answer(200, { protocol: "1.0", workflows: answers });
    },
    "list-schedules": (call) => page([...schedules.values()], call),
    "create-schedule": (call) => {
      const body = bodyOf(call);
      const same = [...schedules.values()].some(
        (each) =>
          each.name === body.name &&
          JSON.stringify(each.target) === JSON.stringify(body.target)
      );
      if (same) {
        return failure(409, "conflict");
      }
      const schedule = sample("ScheduleResponse", {
        project_id: PROJECT,
        environment_id: ENVIRONMENT,
        timezone: "UTC",
        overlap_policy: "allow",
        paused_at: null,
        ...body,
        id: id("sch"),
      });
      schedules.set(String(schedule.id), schedule);
      return answer(201, schedule);
    },
    "update-schedule": (call) => {
      const schedule = schedules.get(call.path.schedule_id ?? "");
      if (schedule === undefined) {
        return failure(404, "not_found");
      }
      const next = { ...schedule, ...bodyOf(call) };
      schedules.set(String(schedule.id), next);
      return answer(200, next);
    },
    "delete-schedule": (call) =>
      schedules.delete(call.path.schedule_id ?? "")
        ? answer(204)
        : failure(404, "not_found"),
  };
  const api = await startContractApi({ ...handlers, ...options.over });
  return {
    api,
    jobs,
    paused,
    schedules,
    workflows,
    url: api.url,
    close: api.close,
    writes: () => api.seen.filter(({ method }) => method !== "GET"),
  };
};

/** Fields of a version that only its own route gives. */
const DETAIL_ONLY = new Set([
  "workflow_id",
  "protocol",
  "input_schema",
  "max_attempts",
  "retry_policy",
  "budget_secs",
  "timeout_secs",
  "run_timeout_secs",
]);

/** Runs `use` against a server of its own, and throws when a request or an answer was not in the contract. */
export const withStrait = async <T>(
  use: (strait: StraitState) => Promise<T>,
  options?: StateOptions
): Promise<T> => {
  const strait = await startStrait(options);
  let given: T;
  try {
    given = await use(strait);
  } catch (error) {
    await strait.close().catch(() => undefined);
    throw error;
  }
  await strait.close();
  return given;
};
