/**
 * The settings of a job and of a workflow, written next to the code: what a person writes, the check when the definition
 * is made, and the form of the wire. `defineJob`, `defineWorkflow`, the code version hash, the describe answer, the
 * bundle, `register` and the worker all read this one module, so a setting cannot get lost in one of them.
 *
 * A setting that the code leaves out is in no form of the wire: Strait keeps what it has.
 *
 * @module
 */
import { Result } from "effect";
import type { RetryPolicy as WireRetryPolicy } from "../client/_generated/types";
import type { StraitError } from "../client/errors";
import { straitError } from "../client/errors";
import type { Duration, DurationRange } from "../duration";
import { readDuration } from "../duration";
import { renamedOption } from "../renamed";
import type { RetryBody, RetryPolicy } from "../retry";
import { retryBody } from "../retry";
import { toJson } from "../workflow/protocol/json";

/**
 * How many runs of a job go at once: `total` counts all of them, and `perKey` those with one `concurrencyKey` of the
 * trigger. Set one of them or both.
 *
 * @example
 * ```ts
 * import type { ConcurrencyLimits } from "@strait/ts";
 *
 * const limits: ConcurrencyLimits = { total: 20, perKey: 1 };
 * ```
 */
export type ConcurrencyLimits =
  | { readonly perKey?: number | undefined; readonly total: number }
  | { readonly perKey: number; readonly total?: number | undefined };

/**
 * How many runs of a job start in a window of time.
 *
 * @example
 * ```ts
 * import type { RateLimit } from "@strait/ts";
 *
 * const limit: RateLimit = { limit: 100, per: "1m" };
 * ```
 */
export interface RateLimit {
  /** How many runs start in one window, 1 or more. */
  readonly limit: number;
  /** The window, `"1s"` to `"30d"`. Strait keeps whole seconds, rounded up. */
  readonly per: Duration;
}

/**
 * How the triggers of a job are collected: one run gets all the inputs that came within `window`, or the first `maxSize`
 * of them. The handler of such a job gets a list of inputs.
 *
 * @example
 * ```ts
 * import type { BatchWindow } from "@strait/ts";
 *
 * const batch: BatchWindow = { window: "10s", maxSize: 100 };
 * ```
 */
export interface BatchWindow {
  /** The most inputs of one run, 1 or more. Then the run starts at once. */
  readonly maxSize?: number | undefined;
  /** How long the first input waits for others, `"1s"` to `"1d"`. Strait keeps whole seconds, rounded up. */
  readonly window: Duration;
}

/** The part of a schedule that has no input. */
interface ScheduleTimes {
  /**
   * When it starts a run: a cron expression of five fields, such as `"0 3 * * *"`, or `"@hourly"`, `"@daily"`,
   * `"@weekly"`, `"@monthly"`, `"@yearly"` or `"@every 10m"`.
   */
  readonly cron: string;
  /**
   * What happens when it is time and the last run of the schedule still goes: `allow` starts another, `skip` starts
   * none, `cancel_running` cancels the old one first. Default in Strait: `allow`.
   */
  readonly overlapPolicy?: "allow" | "skip" | "cancel_running" | undefined;
  /** The time zone of `cron`, such as `"Europe/Lisbon"`. Default: the time zone of the project in Strait. */
  readonly timezone?: string | undefined;
}

/**
 * A schedule of a job or a workflow: when it starts a run, and the input of that run. The input has the type that a
 * trigger sends. It may be left out only when the schema takes `undefined`.
 *
 * @example
 * ```ts
 * import type { Schedule } from "@strait/ts";
 *
 * const nightly: Schedule<{ full: boolean }> = {
 *   cron: "0 3 * * *",
 *   timezone: "Europe/Lisbon",
 *   input: { full: true },
 * };
 * ```
 */
export type Schedule<Input = unknown> = ScheduleTimes &
  (undefined extends Input
    ? { readonly input?: Input }
    : { readonly input: Input });

/**
 * The settings of a job, as options of `defineJob`. `register` brings Strait in line with them. One that you leave out
 * stays as it is in Strait, where the dashboard may set it.
 *
 * @example
 * ```ts
 * import type { JobSettings } from "@strait/ts";
 *
 * const settings: JobSettings = {
 *   retry: { maxAttempts: 5, initialDelay: "2s" },
 *   attemptTimeout: "10m",
 *   concurrency: { total: 20, perKey: 1 },
 * };
 * ```
 */
export interface JobSettings<
  Input = unknown,
  Debounce extends Duration | undefined = Duration | undefined,
  Batch extends BatchWindow | undefined = BatchWindow | undefined,
> {
  /** How long one attempt may take, `"1s"` to `"1d"`. Then it is stopped, and tried again by `retry`. */
  readonly attemptTimeout?: Duration | undefined;
  /**
   * Collects triggers into one run. The handler gets a list of inputs, and a trigger may give no run yet. A job has
   * `batch` or `debounce`, not both.
   */
  readonly batch?: Batch;
  /** How many runs go at once. */
  readonly concurrency?: ConcurrencyLimits | undefined;
  /**
   * Waits this long for a newer trigger and runs only the last one, `"1s"` to `"1d"`. A trigger may give no run yet. The
   * triggers of one `debounceKey` replace each other.
   */
  readonly debounce?: Debounce;
  /** The queue of the job: 1 to 63 letters, digits, `_` and `-`. A worker takes the runs of its queues. */
  readonly queue?: string | undefined;
  /** How many runs start in a window of time. */
  readonly rateLimit?: RateLimit | undefined;
  /** How often Strait tries a failed attempt again, and how long it waits. */
  readonly retry?: RetryPolicy | undefined;
  /** How long a run may take with all its attempts and the waits between them, `"1s"` to `"30d"`. Then it ends. */
  readonly runTimeout?: Duration | undefined;
  /**
   * The schedules of the job by name. `register` creates and updates them, and deletes one that left the code. It never
   * touches a schedule made in the dashboard or by the API, unless its name starts with `code:`.
   */
  readonly schedules?: Readonly<Record<string, Schedule<Input>>> | undefined;
  /** A run that did not start within this time ends as `expired`, `"1s"` to `"30d"`. */
  readonly ttl?: Duration | undefined;
}

/**
 * The settings of a workflow, as options of `defineWorkflow`. `register`, or the worker when it connects, brings Strait
 * in line with them.
 *
 * @example
 * ```ts
 * import type { WorkflowSettings } from "@strait/ts";
 *
 * const settings: WorkflowSettings = { retry: { maxAttempts: 5 }, callTimeout: "1m", runTimeout: "7d" };
 * ```
 */
export interface WorkflowSettings<Input = unknown> {
  /**
   * The time budget of a call: how long one call may start new steps, `"1s"` to `"1d"`. It stops nothing: the step that
   * runs goes on, and then the call hands the run back and Strait calls again.
   */
  readonly budget?: Duration | undefined;
  /**
   * How long one call may take, `"1s"` to `"1d"`. Then the call is stopped, with the step that runs, and Strait calls
   * again. The run goes on.
   */
  readonly callTimeout?: Duration | undefined;
  /** How often Strait tries a step again that has no policy of its own, and a call that fails. */
  readonly retry?: RetryPolicy | undefined;
  /** How long a whole run may take, its waits included, `"1s"` to `"30d"`. Then the run ends. */
  readonly runTimeout?: Duration | undefined;
  /**
   * The schedules of the workflow by name. `register` creates and updates them, and deletes one that left the code. It
   * never touches a schedule made in the dashboard or by the API, unless its name starts with `code:`.
   */
  readonly schedules?: Readonly<Record<string, Schedule<Input>>> | undefined;
  /**
   * What happens to a run when no deploy has its code version any more: `move_on` pins it to the version that
   * answers, `hold` pauses it until the version is back. Default in Strait: `move_on`.
   */
  readonly versionGonePolicy?: "move_on" | "hold" | undefined;
}

/** The mistake the compiler names when a job has a debounce window and a batch. @internal */
export interface AJobHasDebounceOrBatchNotBoth {
  readonly "~mistake": never;
}

/** Refuses `debounce` with `batch`: Strait takes one of them. @internal */
export type OneWindow<Debounce, Batch> = [Debounce] extends [undefined]
  ? unknown
  : [Batch] extends [undefined]
    ? unknown
    : { readonly batch: AJobHasDebounceOrBatchNotBoth };

/** Whether a trigger of a job with these settings always starts a run. @internal */
export type StartsWith<Debounce, Batch> = [Debounce, Batch] extends [
  undefined,
  undefined,
]
  ? "always"
  : "maybe";

/** What the handler of a job gets: its input, or a list of them when the job has a batch. @internal */
export type HandlerInput<Input, Batch> = [Batch] extends [undefined]
  ? Input
  : readonly Input[];

/** The start of the name of each schedule made by code. `register` deletes no other schedule. */
export const SCHEDULE_PREFIX = "code:";
const LONGEST_SCHEDULE_NAME = 255 - SCHEDULE_PREFIX.length;
/** The most schedules of one job or workflow. */
const MOST_SCHEDULES = 100;

const SECOND = 1000;
const ONE_DAY: DurationRange = { least: SECOND, most: 86_400_000 };
const THIRTY_DAYS: DurationRange = { least: SECOND, most: 2_592_000_000 };
/** The largest whole number that Strait keeps for a limit. */
const MOST = 2_147_483_647;

/** A schedule, as the describe answer and the bundle have it. */
export interface ScheduleBody {
  readonly cron: string;
  readonly name: string;
  readonly overlap_policy?: "allow" | "skip" | "cancel_running";
  readonly payload?: unknown;
  readonly timezone?: string;
}

/** The settings of a job, with the names of `POST /v2/jobs`. */
export interface JobSettingsBody {
  readonly batch_max_size?: number;
  readonly batch_window_secs?: number;
  readonly debounce_window_secs?: number;
  readonly max_attempts?: number;
  readonly max_concurrency?: number;
  readonly max_concurrency_per_key?: number;
  readonly queue_name?: string;
  readonly rate_limit_max?: number;
  readonly rate_limit_window_secs?: number;
  readonly retry_policy?: WireRetryPolicy;
  readonly run_timeout_secs?: number;
  readonly run_ttl_secs?: number;
  readonly timeout_secs?: number;
}

/** The settings of a workflow, with the names of `POST /v2/workflows/register`. */
export interface WorkflowSettingsBody {
  readonly budget_ms?: number;
  readonly retry?: RetryBody;
  readonly run_timeout_ms?: number;
  readonly timeout_ms?: number;
  readonly version_gone_policy?: "move_on" | "hold";
}

/** What has the settings, for an error: `the job "send-email"`. */
type Owner = `${"job" | "workflow"} "${string}"`;

const wrong = (
  owner: Owner,
  field: string,
  what: string,
  fix: string
): StraitError =>
  straitError("strait.invalid_config", `In the ${owner}, ${what}. ${fix}`, {
    field,
  });

/** The fields that are set. */
const setOnly = <T extends object>(
  fields: {
    readonly [K in keyof T]: T[K] | undefined;
  }
): T =>
  Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined)
  ) as T;

const isObject = (value: unknown): value is object =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const time = (
  owner: Owner,
  field: string,
  value: unknown,
  range: DurationRange
): number | undefined => {
  if (value === undefined) {
    return;
  }
  const read = readDuration(field, value, range);
  if (typeof read === "number") {
    return read;
  }
  throw wrong(owner, field, read.what, read.fix);
};

/** A duration in whole seconds, rounded up. */
const seconds = (...given: Parameters<typeof time>): number | undefined => {
  const ms = time(...given);
  return ms === undefined ? undefined : Math.ceil(ms / SECOND);
};

const count = (
  owner: Owner,
  field: string,
  value: unknown
): number | undefined => {
  if (value === undefined) {
    return;
  }
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > MOST
  ) {
    throw wrong(
      owner,
      field,
      `${field} is not a whole number of 1 or more`,
      "Pass one, such as 10"
    );
  }
  return value;
};

/** A setting that is an object with fields of its own. */
const group = <T extends object>(
  owner: Owner,
  field: string,
  value: T | undefined,
  example: string
): Partial<T> => {
  if (value !== undefined && !isObject(value)) {
    throw wrong(
      owner,
      field,
      `${field} is not an object`,
      `Pass one, such as ${example}`
    );
  }
  return value ?? {};
};

const required = (
  owner: Owner,
  field: string,
  set: boolean,
  example: string
): void => {
  if (!set) {
    throw wrong(
      owner,
      field,
      `${field} is missing`,
      `Write it, such as ${example}`
    );
  }
};

const retryOf = (
  owner: Owner,
  policy: RetryPolicy | undefined
): RetryBody | undefined => {
  if (policy === undefined) {
    return;
  }
  const read = retryBody(policy, `The ${owner}`);
  if ("body" in read) {
    return read.body;
  }
  throw wrong(owner, "retry", read.what, read.fix);
};

const QUEUE = /^[A-Za-z0-9_-]{1,63}$/u;

const queueOf = (owner: Owner, queue: unknown): string | undefined => {
  if (queue === undefined || (typeof queue === "string" && QUEUE.test(queue))) {
    return queue;
  }
  throw wrong(
    owner,
    "queue",
    "queue is not a name of a queue",
    'Use 1 to 63 letters, digits, "_" and "-"'
  );
};

/** The settings of a job in the form of the wire, checked. It throws `strait.invalid_config`, which names the setting. */
export const jobSettingsBody = (
  settings: JobSettings,
  slug: string
): JobSettingsBody => {
  const owner: Owner = `job "${slug}"`;
  const retry = retryOf(owner, settings.retry);
  const { max_attempts, ...policy } = retry ?? {};
  const { batch, concurrency, debounce, rateLimit } = settings;
  if (debounce !== undefined && batch !== undefined) {
    throw wrong(
      owner,
      "batch",
      "there are both debounce and batch",
      "Keep one of them: Strait debounces the triggers of a job or collects them"
    );
  }
  const limits = group(owner, "concurrency", concurrency, "{ total: 20 }");
  if (concurrency !== undefined) {
    required(
      owner,
      "concurrency",
      limits.total !== undefined || limits.perKey !== undefined,
      "{ total: 20 } or { perKey: 1 }"
    );
  }
  const rate = group(
    owner,
    "rateLimit",
    rateLimit,
    '{ limit: 100, per: "1m" }'
  );
  if (rateLimit !== undefined) {
    required(owner, "rateLimit.limit", rate.limit !== undefined, "limit: 100");
    required(owner, "rateLimit.per", rate.per !== undefined, 'per: "1m"');
  }
  const collect = group(owner, "batch", batch, '{ window: "10s" }');
  if (batch !== undefined) {
    required(
      owner,
      "batch.window",
      collect.window !== undefined,
      'window: "10s"'
    );
  }
  return setOnly<JobSettingsBody>({
    max_attempts,
    retry_policy: Object.keys(policy).length === 0 ? undefined : policy,
    timeout_secs: seconds(
      owner,
      "attemptTimeout",
      settings.attemptTimeout,
      ONE_DAY
    ),
    run_timeout_secs: seconds(
      owner,
      "runTimeout",
      settings.runTimeout,
      THIRTY_DAYS
    ),
    run_ttl_secs: seconds(owner, "ttl", settings.ttl, THIRTY_DAYS),
    queue_name: queueOf(owner, settings.queue),
    max_concurrency: count(owner, "concurrency.total", limits.total),
    max_concurrency_per_key: count(owner, "concurrency.perKey", limits.perKey),
    rate_limit_max: count(owner, "rateLimit.limit", rate.limit),
    rate_limit_window_secs: seconds(
      owner,
      "rateLimit.per",
      rate.per,
      THIRTY_DAYS
    ),
    debounce_window_secs: seconds(owner, "debounce", debounce, ONE_DAY),
    batch_window_secs: seconds(owner, "batch.window", collect.window, ONE_DAY),
    batch_max_size: count(owner, "batch.maxSize", collect.maxSize),
  });
};

/** The settings of a workflow in the form of the wire, checked. */
export const workflowSettingsBody = (
  settings: WorkflowSettings,
  slug: string
): WorkflowSettingsBody => {
  const owner: Owner = `workflow "${slug}"`;
  const { versionGonePolicy } = settings;
  if (
    versionGonePolicy !== undefined &&
    versionGonePolicy !== "move_on" &&
    versionGonePolicy !== "hold"
  ) {
    throw wrong(
      owner,
      "versionGonePolicy",
      "versionGonePolicy is not a policy",
      'Pass "move_on" or "hold"'
    );
  }
  return setOnly<WorkflowSettingsBody>({
    retry: retryOf(owner, settings.retry),
    budget_ms: time(owner, "budget", settings.budget, ONE_DAY),
    timeout_ms: time(owner, "callTimeout", settings.callTimeout, ONE_DAY),
    run_timeout_ms: time(owner, "runTimeout", settings.runTimeout, THIRTY_DAYS),
    version_gone_policy: versionGonePolicy,
  });
};

const CRON =
  /^(?:@(?:yearly|annually|monthly|weekly|daily|midnight|hourly)|@every (?:\d+(?:\.\d+)?(?:ms|s|m|h))+|[^\s=@]+(?: +[^\s=@]+){4})$/u;
const ZONE = /^[A-Za-z]/u;

const isZone = (zone: unknown): boolean => {
  if (typeof zone !== "string" || !ZONE.test(zone)) {
    return false;
  }
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone }).resolvedOptions();
    return true;
  } catch {
    return false;
  }
};

const OVERLAPS: ReadonlySet<unknown> = new Set([
  undefined,
  "allow",
  "skip",
  "cancel_running",
]);

/** The input of a schedule as JSON: what a trigger would send. */
const payloadOf = (owner: Owner, field: string, input: unknown): unknown => {
  if (input === undefined) {
    return;
  }
  const json = toJson(input);
  if (Result.isSuccess(json) && json.success !== undefined) {
    return json.success;
  }
  throw wrong(
    owner,
    field,
    `${field} cannot become JSON`,
    "Pass what a trigger would send"
  );
};

/**
 * The schedules of a job or a workflow in the form of the wire, checked and sorted by name. The name has the prefix that
 * marks a schedule as made by code.
 */
export const scheduleBodies = (
  schedules: Readonly<Record<string, Schedule>> | undefined,
  owner: Owner
): readonly ScheduleBody[] => {
  if (schedules === undefined) {
    return [];
  }
  if (!isObject(schedules)) {
    throw wrong(
      owner,
      "schedules",
      "schedules is not an object",
      'Pass each schedule by its name, such as { nightly: { cron: "0 3 * * *", input } }'
    );
  }
  const all = Object.entries(schedules);
  if (all.length > MOST_SCHEDULES) {
    throw wrong(
      owner,
      "schedules",
      `there are ${all.length} schedules`,
      `Strait takes ${MOST_SCHEDULES}`
    );
  }
  return all
    .map(([name, schedule]): ScheduleBody => {
      const field = `schedules.${name}`;
      if (
        name === "" ||
        name.trim() !== name ||
        name.length > LONGEST_SCHEDULE_NAME
      ) {
        throw wrong(
          owner,
          field,
          `the name "${name.slice(0, 80)}" of a schedule is not valid`,
          `Use 1 to ${LONGEST_SCHEDULE_NAME} characters with no space around them`
        );
      }
      const { cron, input, overlapPolicy, timezone } = group<Schedule>(
        owner,
        field,
        schedule ?? undefined,
        '{ cron: "0 3 * * *", input }'
      );
      if (typeof cron !== "string" || !CRON.test(cron.trim())) {
        throw wrong(
          owner,
          `${field}.cron`,
          `${field}.cron is not a cron expression`,
          'Pass five fields, such as "0 3 * * *", or "@hourly". The time zone goes in timezone'
        );
      }
      if (timezone !== undefined && !isZone(timezone)) {
        throw wrong(
          owner,
          `${field}.timezone`,
          `${field}.timezone is not a time zone`,
          'Pass a name of the IANA list, such as "Europe/Lisbon"'
        );
      }
      if (!OVERLAPS.has(overlapPolicy)) {
        throw wrong(
          owner,
          `${field}.overlapPolicy`,
          `${field}.overlapPolicy is not a policy`,
          'Pass "allow", "skip" or "cancel_running"'
        );
      }
      return setOnly<ScheduleBody>({
        name: `${SCHEDULE_PREFIX}${name}`,
        cron: cron.trim(),
        timezone,
        overlap_policy: overlapPolicy,
        payload: payloadOf(owner, `${field}.input`, input),
      });
    })
    .sort((a, b) => (a.name < b.name ? -1 : Number(a.name > b.name)));
};

/** Every setting of a job. One that is not here does not compile. */
const JOB_SETTINGS: Readonly<Record<keyof JobSettings, true>> = {
  attemptTimeout: true,
  batch: true,
  concurrency: true,
  debounce: true,
  queue: true,
  rateLimit: true,
  retry: true,
  runTimeout: true,
  schedules: true,
  ttl: true,
};

/** Every setting of a workflow. */
const WORKFLOW_SETTINGS: Readonly<Record<keyof WorkflowSettings, true>> = {
  budget: true,
  callTimeout: true,
  retry: true,
  runTimeout: true,
  schedules: true,
  versionGonePolicy: true,
};

const pick = <T extends object>(
  options: object,
  names: Readonly<Record<keyof T, true>>
): T =>
  Object.fromEntries(
    Object.entries(options).filter(
      ([name, value]) => name in names && value !== undefined
    )
  ) as T;

/** The settings among the options of `defineJob`, checked. */
export const jobSettingsOf = (options: object, slug: string): JobSettings => {
  const settings = pick<JobSettings>(options, JOB_SETTINGS);
  jobSettingsBody(settings, slug);
  scheduleBodies(settings.schedules, `job "${slug}"`);
  return settings;
};

/** The settings among the options of `defineWorkflow`, checked. */
export const workflowSettingsOf = (
  options: object,
  slug: string
): WorkflowSettings => {
  const owner: Owner = `workflow "${slug}"`;
  const renamed = renamedOption("workflow", options, `The ${owner}`);
  if (renamed !== undefined) {
    throw straitError(
      "strait.invalid_config",
      `${renamed.what}. ${renamed.fix}`,
      { field: renamed.old }
    );
  }
  const settings = pick<WorkflowSettings>(options, WORKFLOW_SETTINGS);
  workflowSettingsBody(settings, slug);
  scheduleBodies(settings.schedules, owner);
  return settings;
};
