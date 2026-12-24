/**
 * What differs between the code and Strait: the comparison of each field, and how a change is shown. Only a field that
 * the code sets is compared, so a setting of the dashboard that is not in the code is never a change.
 *
 * @module
 */
import type {
  Job,
  RegisterWorkflowsWorkflow,
  RetryPolicy,
  ScheduleResponse,
  UpdateJobRequest,
  UpdateScheduleRequest,
  WorkflowResponse,
  WorkflowVersionDetail,
} from "../client/_generated/types";
import type { ScheduleBody } from "../definition/settings";
import { SCHEDULE_PREFIX } from "../definition/settings";
import { inWords } from "../duration";
import type { JobFields } from "./request";
import type { RegisterChange } from "./types";

type Values = Readonly<Record<string, unknown>>;

/** The fields of a value of the contract, by name. */
const fieldsOf = (value: object | undefined): Values =>
  Object.fromEntries(Object.entries(value ?? {}));

/** Whether two JSON values are the same, whatever the order of their keys. */
export const sameJson = (a: unknown, b: unknown): boolean => {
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
  const right = new Map(Object.entries(b));
  return (
    left.length === right.size &&
    left.every(
      ([key, value]) => right.has(key) && sameJson(value, right.get(key))
    )
  );
};

/** Whether Strait leaves a value out when it is read: zero, an empty text and an empty list. */
const isEmpty = (value: unknown): boolean =>
  value === 0 ||
  value === "" ||
  value === null ||
  (Array.isArray(value) && value.length === 0);

/**
 * Whether Strait has the value of the code. The jitter is read back as it is: 0 is not the default of it. A payload is a
 * value of the user, so an empty one is not the same as none.
 */
const holds = (key: string, current: unknown, wanted: unknown): boolean =>
  sameJson(current, wanted) ||
  ((current === undefined || current === null) &&
    key !== "jitter_pct" &&
    (key === "payload" ? wanted === null : isEmpty(wanted)));

const seconds = (value: unknown): unknown =>
  typeof value === "number" ? inWords(value * 1000) : value;
const listOfSeconds = (value: unknown): unknown =>
  Array.isArray(value) ? value.map(seconds) : value;

/** The value of a query of a URL may be a token, and so may its user and password: neither is shown. */
const shownUrl = (value: unknown): unknown => {
  if (typeof value !== "string" || !URL.canParse(value)) {
    return value;
  }
  const url = new URL(value);
  url.username = "";
  url.password = "";
  for (const name of new Set(url.searchParams.keys())) {
    if (name !== "strait_job") {
      url.searchParams.set(name, "hidden");
    }
  }
  return url.toString();
};

/**
 * Whether the URL that Strait shows of a job can be `wanted`. Strait shows only the scheme and the host of it, since a
 * path or a query may hold a token, so then only those are compared. A URL with a path is compared whole.
 */
const isUrlShownAs = (shown: unknown, wanted: string | undefined): boolean => {
  if (
    typeof shown !== "string" ||
    wanted === undefined ||
    !URL.canParse(shown)
  ) {
    return false;
  }
  const { origin, pathname, search } = new URL(shown);
  return pathname === "/" && search === "" && origin === new URL(wanted).origin;
};

interface Shown {
  readonly name: string;
  readonly show?: (value: unknown) => unknown;
}

/** The fields of a retry policy, by their names on the wire. */
const RETRY: Readonly<Record<string, Shown>> = {
  backoff: { name: "retry.backoff" },
  delays_secs: { name: "retry.delays", show: listOfSeconds },
  give_up_after_secs: { name: "retry.giveUpAfter", show: seconds },
  initial_delay_secs: { name: "retry.initialDelay", show: seconds },
  jitter_pct: { name: "retry.jitterPct" },
  max_delay_secs: { name: "retry.maxDelay", show: seconds },
  retry_on: { name: "retry.retryOn" },
};

/** The fields of a job, by their names on the wire. A field of {@link JobFields} that is not here does not compile. */
const JOB: Readonly<Record<Exclude<keyof JobFields, "retry_policy">, Shown>> = {
  batch_max_size: { name: "batch.maxSize" },
  batch_window_secs: { name: "batch.window", show: seconds },
  debounce_window_secs: { name: "debounce", show: seconds },
  description: { name: "description" },
  dispatch_mode: { name: "dispatchMode" },
  endpoint_url: { name: "url", show: shownUrl },
  max_attempts: { name: "retry.maxAttempts" },
  max_concurrency: { name: "concurrency.total" },
  max_concurrency_per_key: { name: "concurrency.perKey" },
  name: { name: "name" },
  payload_schema: { name: "input" },
  queue_name: { name: "queue" },
  rate_limit_max: { name: "rateLimit.limit" },
  rate_limit_window_secs: { name: "rateLimit.per", show: seconds },
  result_schema: { name: "output" },
  run_timeout_secs: { name: "runTimeout", show: seconds },
  run_ttl_secs: { name: "ttl", show: seconds },
  timeout_secs: { name: "attemptTimeout", show: seconds },
};

const change = (
  { name, show = (value) => value }: Shown,
  from: unknown,
  to: unknown
): RegisterChange => ({
  field: name,
  from: from === undefined ? null : show(from),
  to: show(to),
});

/** The changes of the fields of `shown` that `wanted` sets and `current` has in another way. */
const changesOf = (
  shown: Readonly<Record<string, Shown>>,
  current: Values,
  wanted: Values
): readonly (readonly [key: string, change: RegisterChange])[] =>
  Object.entries(wanted).flatMap(([key, to]) => {
    const field = shown[key];
    return field === undefined || holds(key, current[key], to)
      ? []
      : [[key, change(field, current[key], to)] as const];
  });

/** What an update sends, and how it is shown. */
export interface Difference<Body> {
  readonly body: Body;
  readonly changes: readonly RegisterChange[];
}

/**
 * What the code says of a job and Strait does not have. Strait replaces a retry policy whole, so what the code leaves
 * out of it is sent as it is. It takes a debounce window or a batch, so the other one is ended in the same request.
 * `moved` says that the path of the URL may be another one, which Strait does not show: the URL is sent then.
 */
export const jobDifference = (
  job: Job,
  fields: JobFields,
  moved: boolean
): Difference<UpdateJobRequest> => {
  const { retry_policy: wantedRetry, ...wanted } = fields;
  // The queue has another name when it is read, and a job of an HTTP endpoint may be read without its mode.
  const current: Values = {
    ...fieldsOf(job),
    dispatch_mode: job.dispatch_mode ?? "http",
    endpoint_url:
      !moved &&
      job.dispatch_mode !== "worker" &&
      isUrlShownAs(job.endpoint_url, fields.endpoint_url)
        ? fields.endpoint_url
        : job.endpoint_url,
    queue_name: job.queue,
  };
  const plain = changesOf(JOB, current, fieldsOf(wanted));
  const retry = changesOf(
    RETRY,
    fieldsOf(job.retry_policy),
    fieldsOf(wantedRetry)
  );
  const merged: RetryPolicy = { ...job.retry_policy, ...wantedRetry };
  const ended = (
    [
      ["batch_window_secs", "debounce_window_secs", "batch"],
      ["debounce_window_secs", "batch_window_secs", "debounce"],
    ] as const
  ).filter(([old, now]) => fields[now] !== undefined && (job[old] ?? 0) > 0);
  return {
    body: {
      ...Object.fromEntries(plain.map(([key]) => [key, fieldsOf(wanted)[key]])),
      ...(retry.length === 0 ? {} : { retry_policy: merged }),
      ...Object.fromEntries(ended.map(([old]) => [old, 0])),
    },
    changes: [
      ...plain.map(([, shown]) => shown),
      ...retry.map(([, shown]) => shown),
      ...ended.map(([old, , name]) => ({
        field: name,
        from: seconds(job[old]),
        to: null,
      })),
    ],
  };
};

const WORKFLOW: Readonly<Record<string, Shown>> = {
  budget_secs: { name: "budget", show: seconds },
  code_version: { name: "codeVersion" },
  description: { name: "description" },
  input_schema: { name: "input" },
  max_attempts: { name: "retry.maxAttempts" },
  mode: { name: "dispatchMode" },
  name: { name: "name" },
  run_timeout_secs: { name: "runTimeout", show: seconds },
  timeout_secs: { name: "callTimeout", show: seconds },
  url: { name: "url", show: shownUrl },
  version_gone_policy: { name: "versionGonePolicy" },
};

/** Milliseconds as Strait gives them back: whole seconds, rounded up. */
const inSeconds = (ms: number | undefined): number | undefined =>
  ms === undefined ? undefined : Math.ceil(ms / 1000);

/** What the code says of a workflow behind `serve()` and its current version in Strait does not have. */
export const workflowDifference = (
  workflow: WorkflowResponse,
  version: WorkflowVersionDetail | undefined,
  wanted: {
    readonly body: RegisterWorkflowsWorkflow;
    readonly codeVersion: string;
    readonly retry: Values;
    readonly url: string;
  }
): readonly RegisterChange[] => {
  const { body, codeVersion, url } = wanted;
  const { max_attempts, ...retry } = wanted.retry;
  const set = Object.fromEntries(
    Object.entries({
      budget_secs: inSeconds(body.budget_ms),
      code_version: codeVersion,
      description: body.description,
      input_schema: body.input_schema,
      max_attempts,
      mode: "http",
      name: body.name ?? body.slug,
      run_timeout_secs: inSeconds(body.run_timeout_ms),
      timeout_secs: inSeconds(body.timeout_ms),
      url,
      version_gone_policy: body.version_gone_policy,
    }).filter(([, value]) => value !== undefined)
  );
  const current: Values = {
    ...fieldsOf(version),
    version_gone_policy: workflow.version_gone_policy,
  };
  return [
    ...changesOf(WORKFLOW, current, set),
    ...changesOf(RETRY, fieldsOf(version?.retry_policy), retry),
  ].map(([, shown]) => shown);
};

const SCHEDULE: Readonly<Record<string, Shown>> = {
  cron: { name: "cron" },
  overlap_policy: { name: "overlapPolicy" },
  payload: { name: "input" },
  timezone: { name: "timezone", show: (zone) => zone || null },
};

/**
 * What the code says of a schedule and Strait does not have. The code owns the whole schedule, so a field that left the
 * code goes back to its default: the time zone of the project, `allow` and no input.
 */
export const scheduleDifference = (
  schedule: ScheduleResponse,
  wanted: ScheduleBody
): Difference<UpdateScheduleRequest> => {
  const whole: Values = {
    ...wanted,
    overlap_policy: wanted.overlap_policy ?? "allow",
    payload: wanted.payload ?? null,
    timezone: wanted.timezone ?? "",
  };
  const differs = changesOf(SCHEDULE, fieldsOf(schedule), whole);
  return {
    body: Object.fromEntries(differs.map(([key]) => [key, whole[key]])),
    changes: differs.map(([, shown]) => shown),
  };
};

/** The name of a schedule in the code, from its name in Strait. */
export const nameInCode = (name: string): string =>
  name.slice(SCHEDULE_PREFIX.length);
