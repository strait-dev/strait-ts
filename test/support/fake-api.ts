/**
 * A scripted Strait API behind a `fetch`: each request is recorded, and a route function answers it. Tests use it
 * to check what the SDK sends on the wire and how it reads each answer.
 */
import { Effect, Layer } from "effect";
import { SecureRandom } from "effect/crypto";
import { FetchHttpClient } from "effect/http";
import { RunId } from "../../src/client/ids";
import type { FetchLike } from "../../src/client/promise";
import type { RunApiShape } from "../../src/job/run-api";
import { makeHttpRunApi } from "../../src/job/run-api";

export const BASE_URL = "https://api.strait.test";
export const RUN_ID = RunId("run_1");
export const RUN_TOKEN = "rt_secret_token_1";

/** One request the fake API received. */
export interface Seen {
  readonly headers: Headers;
  readonly json: unknown;
  readonly method: string;
  readonly path: string;
  readonly text: string;
  readonly url: URL;
}

export type Route = (
  request: Seen,
  index: number
) => Response | Promise<Response>;

export const json = (
  status: number,
  body: unknown,
  headers: Record<string, string> = {}
): Response =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

export const apiError = (
  status: number,
  code: string,
  message: string,
  extra: {
    readonly field?: string;
    readonly headers?: Record<string, string>;
  } = {}
): Response =>
  json(
    status,
    {
      error: {
        code,
        message,
        ...(extra.field === undefined ? {} : { field: extra.field }),
      },
      request_id: "req_test_1",
    },
    extra.headers
  );

export const fakeApi = (route: Route) => {
  const seen: Seen[] = [];
  const fetch: FetchLike = async (input, init) => {
    const request = new Request(input, init);
    const text = await request.text();
    const url = new URL(request.url);
    const entry: Seen = {
      method: request.method,
      path: url.pathname,
      url,
      headers: request.headers,
      text,
      json: text === "" ? undefined : JSON.parse(text),
    };
    seen.push(entry);
    return route(entry, seen.length - 1);
  };
  return { fetch, seen };
};

/** The HTTP run API of `RUN_ID` on a fake fetch. */
export const httpRunApi = (fetch: FetchLike): Promise<RunApiShape> =>
  Effect.runPromise(
    makeHttpRunApi({
      baseUrl: BASE_URL,
      runToken: RUN_TOKEN,
      runId: RUN_ID,
    }).pipe(
      // @effect-diagnostics-next-line strictEffectProvide:off
      Effect.provide(
        Layer.mergeAll(FetchHttpClient.layer, SecureRandom.layerWebCrypto)
      ),
      Effect.provideService(
        FetchHttpClient.Fetch,
        fetch as typeof globalThis.fetch
      )
    )
  );

const NOW = "2026-12-21T00:00:00Z";

export const fixtures = {
  status: { status: "ok" },
  jobRun: (status = "completed") => ({
    id: "run_1",
    job_id: "job_1",
    project_id: "proj_1",
    attempt: 1,
    created_at: NOW,
    debug_mode: false,
    job_version: 1,
    lineage_depth: 0,
    priority: 0,
    status,
    triggered_by: "api",
  }),
  checkpoint: {
    id: "chk_1",
    run_id: "run_1",
    sequence: 1,
    source: "sdk",
    created_at: NOW,
  },
  output: {
    id: "out_1",
    run_id: "run_1",
    output_key: "report",
    created_at: NOW,
  },
  event: {
    id: "evt_1",
    run_id: "run_1",
    type: "progress",
    message: "half",
    created_at: NOW,
  },
  state: (key: string, value: unknown) => ({
    run_id: "run_1",
    state_key: key,
    updated_at: NOW,
    value,
  }),
  memory: (key: string, value: unknown) => ({
    id: `mem_${key}`,
    job_id: "job_1",
    project_id: "proj_1",
    memory_key: key,
    size_bytes: 1,
    created_at: NOW,
    updated_at: NOW,
    value,
  }),
  spawned: {
    id: "run_2",
    job_id: "job_2",
    parent_run_id: "run_1",
    project_id: "proj_1",
    status: "queued",
    triggered_by: "sdk",
  },
  wait: {
    event_key: "order.paid",
    expires_at: NOW,
    status: "waiting",
    trigger_id: "trg_1",
  },
  cost: { status: "ok", run_cost_microusd: 1500, stop: false },
} as const;
