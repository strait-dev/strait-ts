/**
 * The typed calls of the Effect client: those of `./types`, as Effects and Streams.
 *
 * @module
 */
import type { Effect, Stream } from "effect";
import type { StraitError } from "../client/errors";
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
import type { AnyJob } from "../job/types";
import type { AnyWorkflow } from "../workflow/authoring/types";
import type {
  BufferedTrigger,
  GiveCreateClientTheTypeOfYourApp,
  ManyOptionsOf,
  OptionsOf,
  RemoteErrorOf,
  RunMessage,
  SendEventOptions,
  SentEvent,
} from "./types";

/**
 * A run of a job or a workflow, with the types of its definition.
 *
 * @example
 * ```ts
 * import { Effect } from "effect";
 * import { type RunHandle, StraitClient } from "@strait/ts/effect";
 *
 * const lengthOf = (run: RunHandle<string, never>) => Effect.map(run.output(), (text) => text.length);
 * ```
 */
export interface EffectRunHandle<Output, Failure> {
  /**
   * Cancels the run and the runs below it. The reason is stored as the error of the run. A run that was canceled already
   * is no error; one that ended in another way fails with `invalid_run_status`.
   */
  readonly cancel: (reason?: string) => Effect.Effect<void, StraitError>;
  /** The id of the run. */
  readonly id: RunId;
  /**
   * Follows the run: a message for each change, until it has ended. It connects again after a drop. A run that has
   * ended already gives its end.
   */
  readonly messages: Stream.Stream<RunMessage<Output>, StraitError>;
  /**
   * Waits for the run to end and gives its output. It fails with the declared error the run failed with, by its class, or
   * with a `StraitError`: `strait.run_failed` when the run ended in another way.
   */
  readonly output: (
    options?: WaitOptions
  ) => Effect.Effect<Output, Failure | StraitError>;
  /**
   * Starts a new run with the input of this one, and gives it. This run must have ended, or it fails with
   * `invalid_run_status`. The request has no idempotency key: each time it runs, it starts a run.
   */
  readonly replay: Effect.Effect<EffectRunHandle<Output, Failure>, StraitError>;
  /** The status of the run now, without a wait. */
  readonly status: Effect.Effect<RunStatus, StraitError>;
}

/**
 * A run that a trigger started.
 *
 * @example
 * ```ts
 * import type { StartedRun } from "@strait/ts/effect";
 *
 * const idOf = (run: StartedRun<string, never>) => run.id;
 * ```
 */
export interface EffectStartedRun<Output, Failure>
  extends EffectRunHandle<Output, Failure> {
  readonly started: true;
}

/**
 * What a trigger gives: a run, or also a `BufferedTrigger` when the job or the options can buffer it.
 *
 * @example
 * ```ts
 * import type { Triggered } from "@strait/ts/effect";
 *
 * type Keyed = Triggered<string, never, "always", "user-1">; // StartedRun<string, never> | BufferedTrigger
 * ```
 */
export type EffectTriggered<
  Output,
  Failure,
  S extends Starts,
  Keys extends string | undefined,
> = [S, Keys] extends ["always", undefined]
  ? EffectStartedRun<Output, Failure>
  : EffectStartedRun<Output, Failure> | BufferedTrigger;

/**
 * One job or workflow of `client.app`, by its type only.
 *
 * @example
 * ```ts
 * import type { RemoteDefinition } from "@strait/ts/effect";
 * import type { summarize } from "./jobs";
 *
 * const start = (job: RemoteDefinition<typeof summarize>) => job.trigger({ text: "..." });
 * ```
 */
export interface EffectRemoteDefinition<D extends AnyDefinition> {
  /** The run with this id, with the types of the definition. It sends nothing. */
  readonly run: (
    id: RunId
  ) => EffectRunHandle<OutputJsonOf<D>, RemoteErrorOf<D>>;
  /** Starts a run. The input is checked by Strait and by the code that runs it. */
  readonly trigger: <
    const Batch extends string | undefined = undefined,
    const Debounce extends string | undefined = undefined,
  >(
    input: InputOf<D>,
    options?: OptionsOf<D, Batch, Debounce>
  ) => Effect.Effect<
    EffectTriggered<
      OutputJsonOf<D>,
      RemoteErrorOf<D>,
      StartsOf<D>,
      Batch | Debounce
    >,
    StraitError
  >;
}

type BySlug<List extends readonly AnyDefinition[]> = {
  readonly [D in List[number] as SlugOf<D>]: EffectRemoteDefinition<D>;
};

/**
 * The jobs and workflows of an app by slug: `client.app` of `makeClient<typeof app>()`.
 *
 * @example
 * ```ts
 * import { defineApp } from "@strait/ts";
 * import type { RemoteApp } from "@strait/ts/effect";
 * import { summarize } from "./jobs";
 *
 * const app = defineApp({ jobs: [summarize] });
 * const start = (remote: RemoteApp<typeof app>) => remote.jobs.summarize.trigger({ text: "..." });
 * ```
 */
export interface EffectRemoteApp<A extends AnyApp> {
  readonly jobs: BySlug<A["jobs"]>;
  readonly workflows: BySlug<A["workflows"]>;
}

/**
 * The typed calls of the Effect client.
 *
 * @internal
 */
export interface EffectTypedCalls<A extends AnyApp | undefined> {
  /** The jobs and workflows of the app whose type the client was given, by slug. Without that type it is empty. */
  readonly app: [A] extends [AnyApp]
    ? EffectRemoteApp<A>
    : GiveCreateClientTheTypeOfYourApp;
  /** A run of a job or a workflow by its id, with the types of the definition. It sends nothing. */
  readonly run: <D extends AnyJob | AnyWorkflow>(
    definition: D,
    id: RunId
  ) => EffectRunHandle<OutputOf<D>, ErrorOf<D>>;
  /** Sends an event of `defineEvent`, after a check of its payload. Every run that waits for it goes on. */
  readonly sendEvent: <Payload extends AnySchema>(
    event: EventRef<Payload>,
    payload: Sent<Payload>,
    options?: SendEventOptions
  ) => Effect.Effect<SentEvent, StraitError>;
  /** Starts a run of a job or a workflow, after a check of its input. */
  readonly trigger: <
    D extends AnyJob | AnyWorkflow,
    const Batch extends string | undefined = undefined,
    const Debounce extends string | undefined = undefined,
  >(
    definition: D,
    input: InputOf<D>,
    options?: OptionsOf<D, Batch, Debounce>
  ) => Effect.Effect<
    EffectTriggered<OutputOf<D>, ErrorOf<D>, StartsOf<D>, Batch | Debounce>,
    StraitError
  >;
  /**
   * Starts a run for each input and gives them in the order of the inputs. Every input is checked before the first is
   * sent. When not every input got through, it fails with `strait.trigger_many_failed`, whose `items` say what became
   * of each.
   */
  readonly triggerMany: <
    D extends AnyJob | AnyWorkflow,
    const Batch extends string | undefined = undefined,
    const Debounce extends string | undefined = undefined,
  >(
    definition: D,
    inputs: readonly InputOf<D>[],
    options?: ManyOptionsOf<D, Batch, Debounce>
  ) => Effect.Effect<
    readonly EffectTriggered<
      OutputOf<D>,
      ErrorOf<D>,
      StartsOf<D>,
      Batch | Debounce
    >[],
    StraitError
  >;
}
