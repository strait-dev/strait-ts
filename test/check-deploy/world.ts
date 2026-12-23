/**
 * A project of Strait with open workflow runs, behind a `fetch`: the REST calls that `checkDeploy` reads. Every request
 * is recorded, and one that is not a `GET` is refused.
 */
import { createHash } from "node:crypto";
import { Effect, Layer } from "effect";
import { SecureRandom } from "effect/crypto";
import { FetchHttpClient } from "effect/http";
import { makeClient } from "../../src/client/client";
import { checkDeploy as checkDeployEffect } from "../../src/effect/index";
import type {
  AnyWorkflow,
  CheckDeployOptions,
  DeployCheck,
  FetchLike,
  RunCheck,
} from "../../src/index";
import { checkDeploy, createClient, defineApp } from "../../src/index";
import type { JournalRow } from "../../src/testing/index";
import { sample } from "../support/contract-schema";
import type { Seen } from "../support/fake-api";
import { apiError, BASE_URL, fakeApi, json } from "../support/fake-api";

/** One run of the project. */
export interface FakeRun {
  readonly codeVersion?: string;
  readonly id: string;
  readonly idempotencyKey?: string;
  readonly input?: unknown;
  readonly inputRef?: ReturnType<typeof refOf>;
  readonly journal?: readonly JournalRow[];
  readonly parentRunId?: string;
  readonly slug: string;
  readonly status?: string;
  readonly triggeredBy?: string;
}

export interface World {
  /** Answers a request in place of the project; `undefined` leaves it to the project. */
  readonly answer?: (seen: Seen) => Response | undefined;
  readonly branchLimit?: number;
  readonly me?: Readonly<Record<string, unknown>>;
  /** Rows of a page of a journal. Default: all. */
  readonly pageRows?: number;
  /** Runs of a page of the list. Default: all. */
  readonly pageRuns?: number;
  readonly runs: readonly FakeRun[];
  /** The bytes of each large value by its key. */
  readonly values?: ReadonlyMap<string, string>;
}

/** The reference of a large value, as Strait makes it. */
export const refOf = (key: string, text: string) => ({
  key,
  size: Buffer.byteLength(text),
  sha256: createHash("sha256").update(text).digest("hex"),
});

const NOW = "2026-12-21T00:00:00Z";

const apiRun = (run: FakeRun, whole: boolean) => ({
  id: run.id,
  kind: "workflow",
  target: {
    kind: "workflow",
    id: `wf_${run.slug}`,
    ...(run.codeVersion === undefined ? {} : { code_version: run.codeVersion }),
  },
  project_id: "proj_1",
  status: run.status ?? "waiting",
  parent_run_id: run.parentRunId ?? null,
  replay_of_run_id: null,
  schedule_id: null,
  triggered_by: run.triggeredBy ?? "api",
  created_at: NOW,
  ...(run.idempotencyKey === undefined
    ? {}
    : { idempotency_key: run.idempotencyKey }),
  ...(whole && run.input !== undefined ? { payload: run.input } : {}),
  ...(whole && run.inputRef !== undefined ? { payload_ref: run.inputRef } : {}),
});

const page = <T>(items: readonly T[], size: number, cursor: string | null) => {
  const start = Number(cursor ?? 0);
  const more = start + size < items.length;
  return {
    data: items.slice(start, start + size),
    has_more: more,
    ...(more ? { next_cursor: String(start + size) } : {}),
  };
};

const PATH =
  /^\/v2\/runs\/(?<id>[^/]+)(?:\/(?<part>journal|values)(?:\/(?<value>.+))?)?$/u;

/** The journal as pages, in the order of the step keys, as Strait gives it. */
const journalPage = async (
  rows: readonly JournalRow[],
  size: number,
  after: string | null
) => {
  const keyed = await Promise.all(
    rows.map(async (row) => ({
      row,
      key: createHash("sha256")
        .update(`${row.branch ?? ""}|${row.name}|${row.counter ?? 0}`)
        .digest("hex")
        .slice(0, 32),
    }))
  );
  keyed.sort((a, b) => (a.key < b.key ? -1 : 1));
  const rest = keyed.filter(({ key }) => after === null || key > after);
  const last = rest[size - 1];
  return {
    steps: rest.slice(0, size).map(({ row }) => row),
    ...(rest.length > size && last !== undefined ? { next: last.key } : {}),
  };
};

/** The answer about one run: the run, its journal or a value of it. */
const answerRun = (world: World, seen: Seen): Response | Promise<Response> => {
  const { searchParams: query } = seen.url;
  const { id, part, value } = PATH.exec(seen.path)?.groups ?? {};
  const run = world.runs.find((each) => each.id === id);
  if (run === undefined) {
    return apiError(403, "forbidden", "not for this key");
  }
  if (part === "journal") {
    return journalPage(
      run.journal ?? [],
      world.pageRows ?? 10_000,
      query.get("after")
    ).then((body) => json(200, body));
  }
  if (part === "values") {
    const text = world.values?.get(`${run.id}/${value}`);
    return text === undefined
      ? apiError(404, "not_found", "no value")
      : new Response(text, {
          headers: { "content-type": "application/octet-stream" },
        });
  }
  return json(200, apiRun(run, true));
};

export const project = (world: World) => {
  const statusOf = (run: FakeRun) => run.status ?? "waiting";
  return fakeApi((seen) => {
    const given = world.answer?.(seen);
    if (given !== undefined) {
      return given;
    }
    if (seen.method !== "GET") {
      return apiError(403, "forbidden", "a read-only key writes nothing");
    }
    const { searchParams: query } = seen.url;
    switch (seen.path) {
      case "/v2/me":
        return json(
          200,
          world.me ?? {
            kind: "api_key",
            permissions: ["runs:read", "workflows:read"],
            project_id: "proj_1",
            environment_id: "env_1",
          }
        );
      case "/v2/workflows": {
        const slugs = [...new Set(world.runs.map(({ slug }) => slug))];
        return json(
          200,
          page(
            slugs.map((slug) =>
              sample("WorkflowResponse", { id: `wf_${slug}`, slug })
            ),
            1,
            query.get("cursor")
          )
        );
      }
      case "/v2/settings/general":
        return world.branchLimit === undefined
          ? apiError(403, "forbidden", "needs projects:read")
          : json(
              200,
              sample("ProjectSettingsResponse", {
                workflow_max_branches: world.branchLimit,
              })
            );
      case "/v2/runs": {
        // As the server reads it: one value for each time the parameter is there.
        const statuses = query.getAll("statuses");
        return json(
          200,
          page(
            world.runs
              .filter((run) => statuses.includes(statusOf(run)))
              .map((run) => apiRun(run, false)),
            world.pageRuns ?? 100,
            query.get("cursor")
          )
        );
      }
      default:
        break;
    }
    return answerRun(world, seen);
  });
};

const clientOptions = {
  apiUrl: BASE_URL,
  apiKey: "strait_read_only",
  retry: { maxRetries: 0 },
} as const;

export const clientOf = (fetch: FetchLike) =>
  createClient({ ...clientOptions, fetch });

/** The check on both APIs, each with what it read. */
export const FLAVORS = [
  [
    "Promise",
    (
      fetch: FetchLike,
      workflows: readonly AnyWorkflow[],
      options?: CheckDeployOptions
    ): Promise<DeployCheck> =>
      checkDeploy(clientOf(fetch), defineApp({ workflows }), options),
  ],
  [
    "Effect",
    (
      fetch: FetchLike,
      workflows: readonly AnyWorkflow[],
      options?: CheckDeployOptions
    ): Promise<DeployCheck> =>
      Effect.runPromise(
        makeClient(clientOptions).pipe(
          Effect.flatMap((client) =>
            checkDeployEffect(client, defineApp({ workflows }), options)
          ),
          // @effect-diagnostics-next-line strictEffectProvide:off
          Effect.provide(
            Layer.mergeAll(FetchHttpClient.layer, SecureRandom.layerWebCrypto)
          ),
          Effect.provideService(
            FetchHttpClient.Fetch,
            fetch as typeof globalThis.fetch
          )
        )
      ),
  ],
] as const;

/** Checks a project on new code with the Promise API, and gives the check and the requests. */
export const checkWorld = async (
  world: World,
  workflows: readonly AnyWorkflow[],
  options?: CheckDeployOptions
) => {
  const { fetch, seen } = project(world);
  const check = await FLAVORS[0][1](fetch, workflows, options);
  return { check, seen };
};

/** Checks one run on new code. */
export const checkOne = async (
  run: Omit<FakeRun, "id" | "slug"> & { readonly slug?: string },
  workflow: AnyWorkflow,
  world: Partial<World> = {},
  options: CheckDeployOptions = {}
): Promise<RunCheck> => {
  const { check } = await checkWorld(
    { ...world, runs: [{ slug: workflow.slug, ...run, id: "run_1" }] },
    [workflow],
    options
  );
  const [only] = check.runs;
  if (only === undefined) {
    throw new Error("the check has no run");
  }
  return only;
};
