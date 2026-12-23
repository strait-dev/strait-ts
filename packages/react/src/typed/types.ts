import type {
  AnyApp,
  AnyDefinition,
  ErrorOf,
  InputOf,
  OutputJsonOf,
  RunStatus,
  StraitError,
} from "@strait/ts";
import type { UseMutationResult } from "@tanstack/react-query";

import type { SSEConnectionState } from "../sse/use-sse";

/** The definitions of an app by their slug. */
type BySlug<A extends AnyApp> = {
  readonly [D in A["jobs"][number] | A["workflows"][number] as NonNullable<
    D["~types"]
  >["slug"]]: D;
};

/** The slugs of an app. @internal */
export type SlugIn<A extends AnyApp> = keyof BySlug<A> & string;

/** The definition of an app with this slug. @internal */
export type DefinitionIn<
  A extends AnyApp,
  Slug extends SlugIn<A>,
> = BySlug<A>[Slug] extends infer D extends AnyDefinition ? D : never;

/** The types of the declared errors of a definition. @internal */
export type ErrorTypeOf<D extends AnyDefinition> =
  ErrorOf<D> extends infer E
    ? E extends { readonly _tag: infer Type extends string }
      ? Type
      : never
    : never;

/**
 * Why a run ended without an output. `type` is that of an error the job or workflow declares, or:
 *
 * - `strait.run_failed`: every other end, such as a crash, a timeout or a cancel. The reason stays on the server.
 * - `strait.invalid_output`: it completed, and its output does not fit the output schema of today.
 *
 * @example
 * ```ts
 * import type { AppRunError } from "@strait/react";
 *
 * const textOf = (error: AppRunError<"card_declined">) =>
 *   error.type === "card_declined" ? "Your card was declined." : "Something went wrong.";
 * ```
 */
export type AppRunError<Type extends string> = {
  /** The data of a declared error. The browser has no schema to check it with. */
  readonly data?: unknown;
  /** The message of a declared error, or a plain sentence. */
  readonly message: string;
  readonly type: Type | "strait.run_failed" | "strait.invalid_output";
};

/**
 * A run as the browser route shows it.
 *
 * @example
 * ```ts
 * import type { AppRun } from "@strait/react";
 *
 * const textOf = (run: AppRun<{ receiptId: string }, never>) => run.output?.receiptId ?? run.error?.message ?? run.status;
 * ```
 */
export type AppRun<Output, ErrorType extends string> = {
  /** The attempt of the run, from 1. */
  readonly attempt: number | undefined;
  /** Why it ended without an output, or `null`. */
  readonly error: AppRunError<ErrorType> | null;
  readonly id: string;
  /** What it returned, as JSON, once it completed. */
  readonly output: Output | undefined;
  readonly status: RunStatus;
};

/**
 * What `useRunStatus` of {@link createHooks} gives.
 *
 * @example
 * ```ts
 * import type { UseRunStatusResult } from "@strait/react";
 *
 * const isLive = ({ connection }: UseRunStatusResult<string, never>) => connection === "connected";
 * ```
 */
export type UseRunStatusResult<Output, ErrorType extends string> = {
  /** The stream of the run. It is `closed` once the run has ended. */
  readonly connection: SSEConnectionState;
  /** Why the run cannot be read. Why the run itself failed is `run.error`. */
  readonly error: StraitError | null;
  /** Whether the first answer is still to come. */
  readonly isLoading: boolean;
  /** The run as it is now, or `null` before the first answer. */
  readonly run: AppRun<Output, ErrorType> | null;
};

/**
 * What `useTrigger` of {@link createHooks} gives.
 *
 * @example
 * ```ts
 * import type { UseTriggerResult } from "@strait/react";
 *
 * const start = ({ trigger }: UseTriggerResult<{ orderId: string }, null, never>) => trigger({ orderId: "o_1" });
 * ```
 */
export type UseTriggerResult<Input, Output, ErrorType extends string> = {
  /** The stream of the run of the last trigger. It is `closed` once the run has ended. */
  readonly connection: SSEConnectionState;
  /** Why the trigger was refused, or why its run cannot be read. Why the run itself failed is `run.error`. */
  readonly error: StraitError | null;
  /** Whether a trigger is on its way. */
  readonly isLoading: boolean;
  /** The run of the last trigger as it is now, or `null` before its first answer. */
  readonly run: AppRun<Output, ErrorType> | null;
  /** The id of the run of the last trigger, or `null`. */
  readonly runId: string | null;
  /** Starts a run. It is sent once: a trigger whose answer was lost is not sent again. */
  readonly trigger: (input: Input) => void;
};

/**
 * What `mutate` of `useTriggerJob` takes: a slug of the app, and the input of that job or workflow.
 *
 * @example
 * ```ts
 * import type { TriggerJobInput } from "@strait/react";
 * import type { App } from "./app";
 *
 * const input: TriggerJobInput<App> = { job: "send-email", input: { to: "ada@example.com" } };
 * ```
 */
export type TriggerJobInput<A extends AnyApp> = {
  [Slug in SlugIn<A>]: {
    readonly input: InputOf<DefinitionIn<A, Slug>>;
    readonly job: Slug;
  };
}[SlugIn<A>];

/**
 * The run that `useTriggerJob` started.
 *
 * @example
 * ```ts
 * import type { TriggeredRun } from "@strait/react";
 *
 * const link = ({ id }: TriggeredRun) => `/runs/${id}`;
 * ```
 */
export type TriggeredRun = { readonly id: string };

/** The result of `useRunStatus` for a definition. @internal */
export type RunStatusOf<D extends AnyDefinition> = UseRunStatusResult<
  OutputJsonOf<D>,
  ErrorTypeOf<D>
>;

/** The result of `useTrigger` for a definition. @internal */
export type TriggerOf<D extends AnyDefinition> = UseTriggerResult<
  InputOf<D>,
  OutputJsonOf<D>,
  ErrorTypeOf<D>
>;

/** The result of `useTriggerJob`. @internal */
export type TriggerJobResult<A extends AnyApp> = UseMutationResult<
  TriggeredRun,
  StraitError,
  TriggerJobInput<A>
>;
