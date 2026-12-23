/**
 * `defineApp`: the jobs, workflows and events of an app in one value. Its type carries every slug, so another service
 * imports only the type.
 *
 * @module
 */
import { straitError } from "../client/errors";
import type { AnyJob } from "../job/types";
import type { AnyWorkflow } from "../workflow/authoring/types";
import type { AnyDefinition } from "./carried";
import type { AnyEvent } from "./event";

/** The mistake the compiler names when a list of jobs has a workflow. @internal */
export interface AWorkflowIsInJobsPutItInWorkflows {
  readonly workflows: never;
}

/** The mistake the compiler names when a list of workflows has a job. @internal */
export interface AJobIsInWorkflowsPutItInJobs {
  readonly jobs: never;
}

/** The mistake the compiler names when two definitions of one kind have one slug. @internal */
export interface TwoHaveTheSlug<Slug extends string> {
  readonly slug: Slug;
}

/** The mistake the compiler names when two events have one key. @internal */
export interface TwoEventsHaveTheKey<Key extends string> {
  readonly key: Key;
}

/** The kind of a definition, as a list of any definitions reads it. @internal */
export interface AnyKind extends AnyDefinition {
  readonly kind: string;
}

/**
 * The slug of each job or workflow of a list, or the key of each event. Reading them first keeps the check of a list of
 * 300 jobs fast: the compiler then compares texts, and not whole definitions.
 */
type NamesOf<List> = {
  [I in keyof List]: List[I] extends { readonly slug: infer Slug }
    ? Slug
    : List[I] extends { readonly key: infer Key }
      ? Key
      : never;
};

/** Each name with the places it is at: a name that two have is at more than one. */
type PlacesOf<Names> = {
  [I in keyof Names & `${number}` as Names[I] & string]: {
    readonly at: I;
    readonly name: Names[I];
  };
};

type ValueOf<T> = T[keyof T];

type IsUnion<T, All = T> = T extends All
  ? [All] extends [T]
    ? never
    : true
  : never;

type Twice<Place> = Place extends {
  readonly at: infer At;
  readonly name: infer Name extends string;
}
  ? [IsUnion<At>] extends [never]
    ? never
    : Name
  : never;

/** The names that more than one of a list has. */
type Repeated<List> = Twice<ValueOf<PlacesOf<NamesOf<List>>>>;

/**
 * `Good` when the lists have only their own kind, or the mistake by its name. The mistake has no `jobs`, or no
 * `workflows`, to give: so the compiler names it in one short sentence, and not with the whole type of a definition.
 *
 * @internal
 */
export type OnlyTheirKind<
  Jobs extends readonly object[],
  Workflows extends readonly object[],
  Good,
> = [Extract<Jobs[number], { readonly kind: "workflow" }>] extends [never]
  ? [Extract<Workflows[number], { readonly kind: "job" }>] extends [never]
    ? Good
    : AJobIsInWorkflowsPutItInJobs
  : AWorkflowIsInJobsPutItInWorkflows;

/**
 * An app: every job, workflow and event of a service, made by `defineApp`.
 *
 * @example
 * ```ts
 * import type { AnyApp } from "@strait/ts";
 *
 * const slugsOf = (app: AnyApp) => app.jobs.map((job) => job.slug);
 * ```
 */
export interface App<
  Jobs extends readonly AnyJob[],
  Workflows extends readonly AnyWorkflow[],
  Events extends readonly AnyEvent[],
> {
  readonly events: Events;
  readonly jobs: Jobs;
  readonly workflows: Workflows;
}

/**
 * Any app of `defineApp`.
 *
 * @example
 * ```ts
 * import { type AnyApp, defineApp } from "@strait/ts";
 *
 * const empty: AnyApp = defineApp({});
 * ```
 */
export type AnyApp = App<
  readonly AnyJob[],
  readonly AnyWorkflow[],
  readonly AnyEvent[]
>;

/** What the compiler reads the kinds of the lists of `serve()` and `createWorker()` from. */
interface GivenLists<Jobs, Workflows> {
  readonly jobs?: Jobs | undefined;
  readonly workflows?: Workflows | undefined;
}

/**
 * The options of `serve()` and `createWorker()`, or the mistake by its name. The lists are never `never`: that branch is
 * where the compiler reads them from, so that the options keep their own short name in every other error.
 *
 * @internal
 */
export type OptionsFor<
  Jobs extends readonly object[],
  Workflows extends readonly object[],
  Options,
> = OnlyTheirKind<
  Jobs,
  Workflows,
  [Jobs] extends [never] ? GivenLists<Jobs, Workflows> : Options
>;

/** What `defineApp` takes. */
interface AppLists<Jobs, Workflows, Events> {
  readonly events?: Events;
  readonly jobs?: Jobs;
  readonly workflows?: Workflows;
}

const checkOnce = (
  names: readonly string[],
  field: "events" | "jobs" | "workflows",
  what: "key" | "slug"
): void => {
  const twice = names.find((name, index) => names.indexOf(name) !== index);
  if (twice !== undefined) {
    throw straitError(
      "strait.invalid_config",
      `Two ${field} of the app have the ${what} "${twice}": give each its own`,
      { field }
    );
  }
};

/**
 * Puts the jobs, workflows and events of a service in one value. Two jobs of one slug do not compile, and neither do
 * two workflows of one slug or two events of one key.
 *
 * Export its type: another service gives it to its client and knows every slug, input and output, with no code of this
 * one.
 *
 * @example
 * ```ts
 * import { defineApp, defineEvent, defineJob } from "@strait/ts";
 * import { serve } from "@strait/ts/serve";
 * import { z } from "zod";
 *
 * const sendEmail = defineJob({ slug: "send-email", input: z.object({ to: z.string() }) }, async () => null);
 * const bounced = defineEvent("email.{id}.bounced", z.object({ reason: z.string() }));
 *
 * export const app = defineApp({ jobs: [sendEmail], events: [bounced] });
 * export type App = typeof app;
 * export const POST = serve({ jobs: app.jobs, workflows: app.workflows });
 * ```
 */
export const defineApp = <
  const Jobs extends readonly AnyKind[] = readonly [],
  const Workflows extends readonly AnyKind[] = readonly [],
  const Events extends readonly AnyEvent[] = readonly [],
>(
  options: OnlyTheirKind<
    Jobs,
    Workflows,
    [Repeated<Jobs> | Repeated<Workflows>] extends [never]
      ? [Repeated<Events>] extends [never]
        ? AppLists<Jobs, Workflows, Events>
        : TwoEventsHaveTheKey<Repeated<Events>>
      : TwoHaveTheSlug<Repeated<Jobs> | Repeated<Workflows>>
  >
): App<
  Extract<Jobs, readonly AnyJob[]>,
  Extract<Workflows, readonly AnyWorkflow[]>,
  Events
> => {
  const { jobs, workflows, events } = options as AppLists<
    readonly AnyJob[],
    readonly AnyWorkflow[],
    readonly AnyEvent[]
  >;
  const app: AnyApp = {
    jobs: jobs ?? [],
    workflows: workflows ?? [],
    events: events ?? [],
  };
  checkOnce(
    app.jobs.map((job) => job.slug),
    "jobs",
    "slug"
  );
  checkOnce(
    app.workflows.map((workflow) => workflow.slug),
    "workflows",
    "slug"
  );
  checkOnce(
    app.events.map((event) => event.key),
    "events",
    "key"
  );
  return app as App<
    Extract<Jobs, readonly AnyJob[]>,
    Extract<Workflows, readonly AnyWorkflow[]>,
    Events
  >;
};
