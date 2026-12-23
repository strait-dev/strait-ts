/**
 * The types of `strait.trigger`, `strait.sendEvent`, `strait.run` and `strait.app`: what they take, and the handle of the run
 * they give. Nothing here names an Effect type; `./effect-types` has the same handle for the Effect API.
 *
 * @module
 */
import type { RunId } from "../client/ids";
import type { RunStatus } from "../client/status";
import type { WaitOptions } from "../client/types";
import type { AnyApp } from "../definition/app";
import type {
  AnyDefinition,
  AnySchema,
  ErrorOf,
  InputOf,
  OutputJsonOf,
  OutputOf,
  Sent,
  SlugOf,
  Starts,
  StartsOf,
} from "../definition/carried";
import type { EventRef } from "../definition/event";
import type { Duration } from "../duration";
import type { StraitError } from "../errors";
import type { AnyJob } from "../job/types";
import type { AnyWorkflow } from "../workflow/authoring/types";
import type { WorkflowError } from "../workflow/authoring/workflow-error";

/**
 * The options of a trigger that jobs and workflows share.
 *
 * @example
 * ```ts
 * import type { TriggerOptions } from "@strait/ts";
 *
 * const options: TriggerOptions = { idempotencyKey: "order-1", ttl: "10m" };
 * ```
 */
export interface TriggerOptions {
  /** Runs with one key count together for the concurrency limits of the job or workflow. */
  readonly concurrencyKey?: string | undefined;
  /**
   * A second trigger with the same key gives the run of the first one. Left out, each call has a key of its own, so a
   * request that is sent again starts no second run.
   */
  readonly idempotencyKey?: string | undefined;
  /** Runs with a higher priority start first. Default 0. */
  readonly priority?: number | undefined;
  /** A run that did not start within this time ends as `expired`. Sent in whole seconds, rounded up. */
  readonly ttl?: Duration | undefined;
}

/**
 * The options of a trigger of a job.
 *
 * With `debounceKey` or `batchKey` the trigger may wait in a window of the job and start no run yet, so what
 * `strait.trigger` gives has to be checked with `started` first.
 *
 * @example
 * ```ts
 * import type { JobTriggerOptions } from "@strait/ts";
 *
 * const tomorrow: JobTriggerOptions = { startAt: new Date(Date.now() + 86_400_000), tags: { source: "import" } };
 * ```
 */
export interface JobTriggerOptions<
  Batch extends string | undefined = string | undefined,
  Debounce extends string | undefined = string | undefined,
> extends TriggerOptions {
  /** Collects the triggers of one key in one run, when the job has a batch window. */
  readonly batchKey?: Batch;
  /** Keeps only the last trigger of one key, when the job has a debounce window. */
  readonly debounceKey?: Debounce;
  /** How often the run may be tried in all, in place of the setting of the job. */
  readonly maxAttempts?: number | undefined;
  /** When the run starts: a `Date` or a time of RFC 3339. Default: now. */
  readonly startAt?: Date | string | undefined;
  /** Labels of the run, to find it by. */
  readonly tags?: Readonly<Record<string, string>> | undefined;
}

/** The mistake the compiler names when the trigger of a workflow has an option of a job. @internal */
export interface OnlyAJobTakesThisOption {
  readonly "~mistake": never;
}

/** A workflow takes none of the options that only a job has. */
type WorkflowTriggerOptions = TriggerOptions & {
  readonly [K in Exclude<
    keyof JobTriggerOptions,
    keyof TriggerOptions
  >]?: OnlyAJobTakesThisOption;
};

/** The options of a trigger of `D`. @internal */
export type OptionsOf<
  D,
  Batch extends string | undefined,
  Debounce extends string | undefined,
> = D extends AnyWorkflow
  ? WorkflowTriggerOptions
  : JobTriggerOptions<Batch, Debounce>;

/**
 * One message of a run as it goes: a change of its status, with its output once it completed.
 *
 * @example
 * ```ts
 * import type { RunMessage } from "@strait/ts";
 *
 * const line = (message: RunMessage<{ url: string }>) => `${message.status}: ${message.output?.url ?? "no output yet"}`;
 * ```
 */
export interface RunMessage<Output> {
  /** The attempt of the run, from 1. */
  readonly attempt?: number | undefined;
  /** The text of the error, when the run failed. */
  readonly error?: string | undefined;
  /** The output of the run, in the message that says it completed. A large one is left out: ask `output()` for it. */
  readonly output?: Output | undefined;
  /** The run. */
  readonly runId: RunId;
  /** The status of the run now. */
  readonly status?: RunStatus | undefined;
  /** The kind of message, such as `status_change`. */
  readonly type: string;
}

/**
 * How a run ended: its output, or its error. The error is a declared error of the job or workflow, or a `StraitError` of
 * code `strait.run_failed` for every other end. `_tag` tells them apart.
 *
 * @example
 * ```ts
 * import type { RunResult } from "@strait/ts";
 *
 * const urlOf = (result: RunResult<{ url: string }, never>) => (result.ok ? result.output.url : result.error.message);
 * ```
 */
export type RunResult<Output, Failure> =
  | { readonly ok: true; readonly output: Output }
  | { readonly ok: false; readonly error: Failure | StraitError };

/**
 * A run of a job or a workflow, with the types of its definition.
 *
 * @example
 * ```ts
 * import { createClient, type RunHandle, type RunId } from "@strait/ts";
 * import { sendWelcomeEmail } from "./jobs";
 *
 * const handleOf = (id: RunId): RunHandle<{ sent: boolean; email: string }, never> =>
 *   createClient().run(sendWelcomeEmail, id);
 * ```
 */
export interface RunHandle<Output, Failure> {
  /** The id of the run. */
  readonly id: RunId;
  /** Follows the run: a message for each change, until it has ended. It connects again after a drop. */
  readonly messages: () => AsyncIterable<RunMessage<Output>>;
  /**
   * Waits for the run to end and gives its output. When the run fails it rejects with the declared error it failed with,
   * or with a `StraitError` of code `strait.run_failed`.
   */
  readonly output: (options?: WaitOptions) => Promise<Output>;
  /**
   * Waits for the run to end and gives its output or its error, both typed. It rejects only when the run cannot be read.
   */
  readonly result: (
    options?: WaitOptions
  ) => Promise<RunResult<Output, Failure>>;
}

/**
 * A run that a trigger started.
 *
 * @example
 * ```ts
 * import { createClient, type StartedRun } from "@strait/ts";
 * import { summarize } from "./jobs";
 *
 * const run: StartedRun<{ summary: string }, never> = await createClient().trigger(summarize, { text: "..." });
 * ```
 */
export interface StartedRun<Output, Failure>
  extends RunHandle<Output, Failure> {
  readonly started: true;
}

/**
 * A trigger that Strait took and that has no run yet: it waits in the debounce window or the batch of the job.
 *
 * @example
 * ```ts
 * import type { WaitingTrigger } from "@strait/ts";
 *
 * const why = (trigger: WaitingTrigger) => `waits in a ${trigger.waitsFor}`;
 * ```
 */
export interface WaitingTrigger {
  readonly started: false;
  /** What the trigger waits in. */
  readonly waitsFor: "batch" | "debounce";
}

/**
 * What a trigger gives: a run, or also a {@link WaitingTrigger} when the job or the options can make it wait. An option
 * that may be set counts as set. `Starts` is where the settings of a job have their say.
 *
 * @example
 * ```ts
 * import type { Triggered } from "@strait/ts";
 *
 * type Plain = Triggered<string, never, "always", undefined>; // StartedRun<string, never>
 * type Keyed = Triggered<string, never, "always", "user-1">; // StartedRun<string, never> | WaitingTrigger
 * ```
 */
export type Triggered<
  Output,
  Failure,
  S extends Starts,
  Keys extends string | undefined,
> = [S, Keys] extends ["always", undefined]
  ? StartedRun<Output, Failure>
  : StartedRun<Output, Failure> | WaitingTrigger;

/**
 * A declared error as a reader sees it who has only the type of an app: its type is known, and its data is not checked,
 * because the schema of the data stays with the definition.
 *
 * @example
 * ```ts
 * import type { RemoteError } from "@strait/ts";
 *
 * const isFraud = (error: RemoteError<"card_declined">) => JSON.stringify(error.data).includes("fraud");
 * ```
 */
export interface RemoteError<Type extends string> extends WorkflowError {
  readonly _tag: Type;
  readonly data: unknown;
  readonly type: Type;
}

/** The declared errors of `D` for a reader with only its type. @internal */
export type RemoteErrorOf<D extends AnyDefinition> =
  ErrorOf<D> extends infer E
    ? E extends { readonly _tag: infer Type extends string }
      ? RemoteError<Type>
      : never
    : never;

/**
 * One job or workflow of `strait.app`. The output of its runs is the JSON the run ended with, by the types of the app.
 *
 * @example
 * ```ts
 * import type { RemoteDefinition } from "@strait/ts";
 * import type { summarize } from "./jobs";
 *
 * const start = (job: RemoteDefinition<typeof summarize>) => job.trigger({ text: "..." });
 * ```
 */
export interface RemoteDefinition<D extends AnyDefinition> {
  /** The run with this id, with the types of the definition. It sends nothing. */
  readonly run: (id: RunId) => RunHandle<OutputJsonOf<D>, RemoteErrorOf<D>>;
  /** Starts a run. The input is checked by Strait and by the code that runs it. */
  readonly trigger: <
    const Batch extends string | undefined = undefined,
    const Debounce extends string | undefined = undefined,
  >(
    input: InputOf<D>,
    options?: OptionsOf<D, Batch, Debounce>
  ) => Promise<
    Triggered<OutputJsonOf<D>, RemoteErrorOf<D>, StartsOf<D>, Batch | Debounce>
  >;
}

/** The mistake the compiler names when a client with no app type is asked for one. @internal */
// biome-ignore lint/suspicious/noEmptyInterface: every client is one with no app too.
export interface GiveCreateClientTheTypeOfYourApp {}

/** The definitions of a list by their slug. */
type BySlug<List extends readonly AnyDefinition[]> = {
  readonly [D in List[number] as SlugOf<D>]: RemoteDefinition<D>;
};

/**
 * The jobs and workflows of an app by slug: `strait.app` of `createClient<typeof app>()`.
 *
 * @example
 * ```ts
 * import { createClient, defineApp, type RemoteApp } from "@strait/ts";
 * import { summarize } from "./jobs";
 *
 * const app = defineApp({ jobs: [summarize] });
 * const remote: RemoteApp<typeof app> = createClient<typeof app>().app;
 * ```
 */
export interface RemoteApp<A extends AnyApp> {
  readonly jobs: BySlug<A["jobs"]>;
  readonly workflows: BySlug<A["workflows"]>;
}

/** `strait.app` of a client, which has an app only when it was given its type. @internal */
export type AppOf<A extends AnyApp | undefined> = [A] extends [AnyApp]
  ? RemoteApp<A>
  : GiveCreateClientTheTypeOfYourApp;

/**
 * The options of `strait.sendEvent`.
 *
 * @example
 * ```ts
 * import type { SendEventOptions } from "@strait/ts";
 *
 * const once: SendEventOptions = { dedupeKey: "webhook-123" };
 * ```
 */
export interface SendEventOptions {
  /** Names the event for 24 hours: a second one with the same key is not sent again to who already has it. */
  readonly dedupeKey?: string | undefined;
}

/**
 * An event that Strait took.
 *
 * @example
 * ```ts
 * import type { SentEvent } from "@strait/ts";
 *
 * const isNew = (sent: SentEvent) => !sent.duplicate;
 * ```
 */
export interface SentEvent {
  /** Whether an earlier request with the same `dedupeKey` stored the event. */
  readonly duplicate: boolean;
  /** The id of the event. */
  readonly eventId?: string | undefined;
}

/**
 * The typed calls of the Promise client.
 *
 * @internal
 */
export interface TypedCalls<A extends AnyApp | undefined> {
  /**
   * The jobs and workflows of the app whose type the client was given, by slug: for a service that has only the type of
   * the app. Without that type it is empty: use `strait.trigger` with a definition.
   *
   * @example
   * ```ts
   * import { createClient } from "@strait/ts";
   * import type { App } from "./app";
   *
   * const strait = createClient<App>();
   * const run = await strait.app.jobs["send-email"].trigger({ to: "ada@example.com" });
   * ```
   */
  readonly app: AppOf<A>;
  /**
   * A run of a job or a workflow by its id, with the types of the definition. It sends nothing until you ask for the
   * output.
   *
   * @example
   * ```ts
   * import { summarize } from "./jobs";
   *
   * const { summary } = await client.run(summarize, runId).output();
   * ```
   */
  readonly run: <D extends AnyJob | AnyWorkflow>(
    definition: D,
    id: RunId
  ) => RunHandle<OutputOf<D>, ErrorOf<D>>;
  /**
   * Sends an event of `defineEvent`. Every run that waits for it goes on. The payload is checked with the schema of the
   * event before it is sent.
   *
   * @example
   * ```ts
   * import { defineEvent } from "@strait/ts";
   * import { z } from "zod";
   *
   * const approved = defineEvent("order.{orderId}.approved", z.object({ by: z.string() }));
   * await client.sendEvent(approved({ orderId: "o_1" }), { by: "ada" });
   * ```
   */
  readonly sendEvent: <Payload extends AnySchema>(
    event: EventRef<Payload>,
    payload: Sent<Payload>,
    options?: SendEventOptions
  ) => Promise<SentEvent>;
  /**
   * Starts a run of a job or a workflow. The input is checked with the schema of the definition before it is sent. The
   * definition is found in Strait by its slug, once per client.
   *
   * @example
   * ```ts
   * import { summarize } from "./jobs";
   *
   * const run = await client.trigger(summarize, { text: "a long text" });
   * const { summary } = await run.output();
   * ```
   */
  readonly trigger: <
    D extends AnyJob | AnyWorkflow,
    const Batch extends string | undefined = undefined,
    const Debounce extends string | undefined = undefined,
  >(
    definition: D,
    input: InputOf<D>,
    options?: OptionsOf<D, Batch, Debounce>
  ) => Promise<
    Triggered<OutputOf<D>, ErrorOf<D>, StartsOf<D>, Batch | Debounce>
  >;
}
