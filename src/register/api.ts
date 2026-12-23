/**
 * The calls of registration on the domains of a client. A function of the Promise client is lifted into
 * an Effect, so both clients make the same calls.
 *
 * @module
 */
import { Effect, Stream } from "effect";
import type { EffectDomains } from "../client/_generated/effect-domains";
import type { Operations } from "../client/_generated/types";
import type { StraitError } from "../client/errors";
import { straitError } from "../client/errors";
import { paginateEffect } from "../composition/paginate";
import { isStraitError } from "../job/context";
import type { RegistrationApi } from "./core";
import type { RegistrationDomain, RegistrationPromiseClient } from "./types";

/** The part of the Effect client registration uses. */
export type RegistrationEffectClient = Pick<EffectDomains, RegistrationDomain>;

/** How many items one page of a list has. */
const limit = "100";

/** The calls of registration. A list is read to its end. */
export const apiOf = (client: RegistrationEffectClient): RegistrationApi => ({
  me: client.rbac.getMe(),
  jobs: (slug) =>
    client.jobs
      .list({ query: { slug } })
      .pipe(Effect.map((page) => page.data ?? [])),
  createJob: (body) => client.jobs.create({ body }),
  updateJob: (id, body) => client.jobs.update({ path: { job_id: id }, body }),
  workflows: Stream.runCollect(
    paginateEffect(
      (input: Operations["list-workflows"]["input"]) =>
        client.workflows.list(input),
      { query: { limit } }
    )
  ),
  version: (id, versionId) =>
    client.workflows.getVersion({
      path: { workflow_id: id, workflow_version_id: versionId },
    }),
  knows: (id, codeVersion) =>
    paginateEffect(client.workflows.listVersions, {
      path: { workflow_id: id },
      query: { limit },
    }).pipe(
      Stream.filter((version) => version.code_version === codeVersion),
      Stream.take(1),
      Stream.runCount,
      Effect.map((found) => found > 0)
    ),
  paused: (id) =>
    client.runs
      .list({
        query: {
          kind: "workflow",
          target_id: id,
          status: "paused",
          limit: "1",
        },
      })
      .pipe(Effect.map((page) => (page.data ?? []).length > 0)),
  registerWorkflows: (body) => client.workflows.register({ body }),
  schedules: Stream.runCollect(
    paginateEffect(
      (input: Operations["list-schedules"]["input"]) =>
        client.schedules.list(input),
      { query: { limit } }
    )
  ),
  createSchedule: (body) => client.schedules.create({ body }),
  updateSchedule: (id, body) =>
    client.schedules.update({ path: { schedule_id: id }, body }),
  deleteSchedule: (id) =>
    client.schedules.delete({ path: { schedule_id: id } }),
});

const call = <A>(run: () => Promise<A>): Effect.Effect<A, StraitError> =>
  Effect.tryPromise({
    try: run,
    catch: (cause) =>
      isStraitError(cause)
        ? cause
        : straitError(
            "strait.transport",
            cause instanceof Error ? cause.message : String(cause)
          ),
  });

type Lifted<D> = {
  readonly [K in keyof D]: D[K] extends (...input: infer I) => Promise<infer A>
    ? (...input: I) => Effect.Effect<A, StraitError>
    : never;
};

/** A domain of the Promise client with functions that give Effects. */
const lift = <D extends object>(domain: D): Lifted<D> =>
  Object.fromEntries(
    Object.entries(domain).map(([name, run]) => [
      name,
      (input: unknown) => call(() => run(input)),
    ])
  ) as Lifted<D>;

/** The calls of registration on the Promise client. */
export const apiOfPromises = ({
  jobs,
  rbac,
  runs,
  schedules,
  workflows,
}: RegistrationPromiseClient): RegistrationApi =>
  apiOf({
    jobs: lift(jobs),
    rbac: lift(rbac),
    runs: lift(runs),
    schedules: lift(schedules),
    workflows: lift(workflows),
  });
