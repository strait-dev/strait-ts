/**
 * `checkDeploy` as an Effect: every open workflow run of a project, retraced on the workflows of an app.
 *
 * @module
 */
import { Effect, Stream } from "effect";
import { Digest } from "effect/crypto";
import type { Operations, Run } from "../client/_generated/types";
import type { StraitError } from "../client/errors";
import { straitError } from "../client/errors";
import { RunId } from "../client/ids";
import { isRunEnded, RUN_STATUSES } from "../client/status";
import { paginateEffect } from "../composition/paginate";
import type { AnyApp } from "../definition/app";
import { LONGEST_TIMER_MS, readDuration } from "../duration";
import { workflowCode } from "../workflow/authoring/engine";
import type { WorkflowCode } from "../workflow/core/call";
import type { EffectDeployCheckClient } from "./reader";
import { readJournal, readRun, readValue, Unread } from "./reader";
import { notChecked, retrace } from "./retrace";
import type {
  CheckDeployOptions,
  CheckedPlace,
  DeployCheck,
  RunCheck,
  RunVerdict,
} from "./types";

/** Runs checked at once. */
const CONCURRENCY = 4;
const OPEN_STATUSES = RUN_STATUSES.filter((status) => !isRunEnded(status));

/** Told when the code of a run starts and stops, so a process that hangs can say on which run. */
export interface CheckObserver {
  readonly started: (runId: string) => void;
  readonly stopped: (runId: string) => void;
}

/** What the check of a run needs beside the run. */
export interface RunChecker {
  readonly branchLimit: number | undefined;
  readonly client: EffectDeployCheckClient;
  readonly observer?: CheckObserver | undefined;
  readonly timeoutMs: number;
}

/** The time that the code of one run may take, in milliseconds. */
export const timeoutOf = (
  options: Pick<CheckDeployOptions, "timeout"> | undefined
): Effect.Effect<number, StraitError> => {
  const ms = readDuration("timeout", options?.timeout ?? "10s", {
    least: 1,
    most: LONGEST_TIMER_MS,
  });
  return typeof ms === "number"
    ? Effect.succeed(ms)
    : Effect.fail(
        straitError("strait.invalid_input", `${ms.what}. ${ms.fix}`, {
          field: "timeout",
        })
      );
};

/** The most branches of a group in the project, when the key may read it. */
export const readBranchLimit = (
  client: EffectDeployCheckClient
): Effect.Effect<number | undefined> =>
  client.projects.getGeneralSettings().pipe(
    Effect.map((settings) => settings.workflow_max_branches),
    Effect.orElseSucceed(() => undefined)
  );

/** The slug of each workflow of the project, by its id. */
export const readSlugs = (
  client: EffectDeployCheckClient
): Effect.Effect<ReadonlyMap<string, string>, StraitError> =>
  paginateEffect(
    (input: Operations["list-workflows"]["input"]) =>
      client.workflows.list(input),
    { query: { limit: "100" } }
  ).pipe(
    Stream.runCollect,
    Effect.map(
      (workflows) => new Map(workflows.map(({ id, slug }) => [id, slug]))
    )
  );

/** The run whose cleanups a run carries out, or `undefined` for a run that is no cleanup. */
const cleanedBy = Effect.fn("cleanedBy")(function* (run: Run) {
  if (run.triggered_by !== "cleanup") {
    return;
  }
  if (run.parent_run_id === null) {
    return yield* new Unread({
      reason: "parent_unknown",
      message:
        "It runs the cleanups of a run that ended, and Strait does not say of which run.",
    });
  }
  return RunId(run.parent_run_id);
});

/** Reads the saved steps of a run and retraces them on the code. */
export const checkRun = Effect.fn("checkRun")(function* (
  { branchLimit, client, observer, timeoutMs }: RunChecker,
  run: Run,
  slug: string,
  code: WorkflowCode
) {
  const parentId = yield* cleanedBy(run);
  const parent =
    parentId === undefined ? undefined : yield* readRun(client, parentId);
  const journal = yield* readJournal(client, parentId ?? run.id);
  const inputRef = run.payload_ref;
  return yield* Effect.acquireUseRelease(
    Effect.sync(() => observer?.started(run.id)),
    () =>
      retrace({
        branchLimit,
        cleanupOf: parentId,
        code,
        // The input of a cleanup run is its own; the results are of the run that ended.
        download: (ref) =>
          readValue(
            client,
            ref.key === inputRef?.key ? run.id : (parentId ?? run.id),
            ref
          ),
        idempotencyKey:
          run.idempotency_key ?? parent?.idempotency_key ?? parentId ?? run.id,
        input: run.payload,
        inputRef,
        journal,
        runId: run.id,
        slug,
        timeoutMs,
      }),
    () => Effect.sync(() => observer?.stopped(run.id))
  );
});

/** A run that could not be read, as the verdict of it. */
const unreadVerdict = ({
  message,
  reason,
}: Unread): Effect.Effect<RunVerdict> =>
  Effect.succeed(notChecked(reason, message));

/** The code of each workflow of the app, by its slug. */
const codesOf = (
  app: AnyApp
): Effect.Effect<ReadonlyMap<string, WorkflowCode>, StraitError> =>
  Effect.try({
    try: () =>
      new Map(
        app.workflows.map((workflow) => [workflow.slug, workflowCode(workflow)])
      ),
    catch: () =>
      straitError(
        "strait.invalid_config",
        "The app has a workflow that defineWorkflow did not make",
        { field: "workflows" }
      ),
  });

const checkIgnored = (
  ignored: ReadonlySet<string>,
  codes: ReadonlyMap<string, WorkflowCode>
): Effect.Effect<void, StraitError> => {
  const own = [...ignored].find((slug) => codes.has(slug));
  return own === undefined
    ? Effect.void
    : Effect.fail(
        straitError(
          "strait.invalid_config",
          `ignoreWorkflows has "${own}", a workflow of the app. Leave it out: it is for the workflows of other services`,
          { field: "ignoreWorkflows" }
        )
      );
};

const place = (
  id: string,
  named: Effect.Effect<{ readonly name: string }, StraitError>
): Effect.Effect<CheckedPlace> =>
  named.pipe(
    Effect.map(({ name }) => ({ id, name })),
    // A key without the permission still knows the id.
    Effect.orElseSucceed(() => ({ id }))
  );

/** Where the key acts. */
const readPlaces = Effect.fn("readPlaces")(function* (
  client: EffectDeployCheckClient
) {
  const me = yield* client.rbac.getMe();
  if (me.project_id === undefined) {
    return yield* straitError(
      "strait.invalid_config",
      "The client acts in no project. Use an API key of the project to check"
    );
  }
  const project = yield* place(
    me.project_id,
    client.projects.get({ path: { project_id: me.project_id } })
  );
  const environment =
    me.environment_id === undefined
      ? null
      : yield* place(
          me.environment_id,
          client.environments.get({
            path: { environment_id: me.environment_id },
          })
        );
  return { project, environment };
});

/** The answer over all runs: a run that was not checked never counts as safe. */
const resultOf = (runs: readonly RunCheck[]): DeployCheck["result"] => {
  if (runs.some(({ result }) => result === "breaks")) {
    return "breaks";
  }
  return runs.every(({ result }) => result === "ok") ? "ok" : "not_checked";
};

/** {@link checkDeploy}, which also tells an observer which run is at work. */
export const checkDeployWith = Effect.fn("checkDeploy")(function* (
  client: EffectDeployCheckClient,
  app: AnyApp,
  options?: CheckDeployOptions,
  observer?: CheckObserver
) {
  const timeoutMs = yield* timeoutOf(options);
  const codes = yield* codesOf(app);
  const ignoredSlugs = new Set(options?.ignoreWorkflows ?? []);
  yield* checkIgnored(ignoredSlugs, codes);
  const { environment, project } = yield* readPlaces(client);
  const checker: RunChecker = {
    client,
    observer,
    timeoutMs,
    branchLimit: yield* readBranchLimit(client),
  };
  // All open statuses in one list: a run that moves from one to another between two pages stays in it.
  const open = yield* paginateEffect(
    (input: Operations["list-runs"]["input"]) => client.runs.list(input),
    { query: { kind: "workflow", statuses: OPEN_STATUSES, limit: "100" } }
  ).pipe(Stream.runCollect);
  // After the runs, so a workflow that was new when its run started is in the list.
  const slugs = yield* readSlugs(client);

  const verdict = (run: Run, slug: string | undefined) => {
    if (slug === undefined) {
      return Effect.succeed(
        notChecked(
          "workflow_unknown",
          "The list of workflows does not have the workflow of the run."
        )
      );
    }
    const code = codes.get(slug);
    return code === undefined
      ? Effect.succeed(
          notChecked("not_in_app", "The app has no workflow with this slug.")
        )
      : checkRun(checker, run, slug, code).pipe(Effect.catch(unreadVerdict));
  };

  /** The check of a run, or `undefined` when the run ended meanwhile: then no code of the deploy gets it. */
  const check = Effect.fnUntraced(function* (
    summary: Pick<Run, "status" | "target"> & { readonly id: string }
  ) {
    const runId = RunId(summary.id);
    const slug = slugs.get(summary.target.id);
    const read = yield* readRun(client, runId).pipe(Effect.result);
    const of = {
      runId,
      workflow: slug ?? null,
      status: summary.status,
      codeVersion: summary.target.code_version ?? null,
    };
    if (read._tag === "Failure") {
      return { ...of, ...(yield* unreadVerdict(read.failure)) };
    }
    const run = read.success;
    if (isRunEnded(run.status)) {
      return;
    }
    const found = yield* verdict(run, slug);
    if (found.result !== "ok") {
      const ended = yield* readRun(client, run.id).pipe(
        Effect.map(({ status }) => isRunEnded(status)),
        Effect.orElseSucceed(() => false)
      );
      if (ended) {
        return;
      }
    }
    return {
      ...of,
      status: run.status,
      codeVersion: run.target.code_version ?? null,
      ...found,
    };
  });

  const mine = open.filter(
    ({ target }) => !ignoredSlugs.has(slugs.get(target.id) ?? "")
  );
  const checks = yield* Effect.forEach(mine, check, {
    concurrency: CONCURRENCY,
  });
  const runs = checks.filter((run) => run !== undefined);
  return {
    result: resultOf(runs),
    project,
    environment,
    ignored: open.length - mine.length,
    runs,
  } satisfies DeployCheck;
});

/** Runs an effect of a check with the hash of the runtime. */
export const withDigest = <A, E>(
  effect: Effect.Effect<A, E, Digest.Digest>
): Effect.Effect<A, E> =>
  // The check is an entry point: it provides WebCrypto once.
  // @effect-diagnostics-next-line strictEffectProvide:off
  effect.pipe(Effect.provide(Digest.layerWebCrypto));

/**
 * Says before a deploy which open workflow runs fit the code of an app, and which break and at which step. It reads the
 * saved steps of every open run and runs the code over them, in the workflow engine that runs it in production. No step
 * starts: the first step without a saved result ends the check of its run.
 *
 * The code between the steps does run, on this machine. The client needs `runs:read` and `workflows:read`, and no call
 * writes. It fails with a `StraitError` when the runs cannot be listed; a run that cannot be read is `not_checked`.
 *
 * @example
 * ```ts
 * import { checkDeploy, StraitClient } from "@strait/ts/effect";
 * import { Effect } from "effect";
 * import { app } from "./app";
 *
 * const breaking = Effect.gen(function* () {
 *   const client = yield* StraitClient;
 *   const check = yield* checkDeploy(client, app);
 *   return check.runs.filter((run) => run.result === "breaks");
 * });
 * ```
 */
export const checkDeployEffect = (
  client: EffectDeployCheckClient,
  app: AnyApp,
  options?: CheckDeployOptions
): Effect.Effect<DeployCheck, StraitError> =>
  withDigest(checkDeployWith(client, app, options));
