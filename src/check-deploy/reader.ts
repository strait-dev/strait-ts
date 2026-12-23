/**
 * What a check reads of Strait, over the client of either API: an open run with its input and its saved steps. Every
 * call here is a `GET`.
 *
 * @module
 */
import { Effect, Schema } from "effect";
import type { EffectDomains } from "../client/_generated/effect-domains";
import type { Run } from "../client/_generated/types";
import type { StraitError } from "../client/errors";
import type { RunId } from "../client/ids";
import { fromPromise } from "../client/run-promise";
import { LinkError } from "../workflow/ports/link-error";
import { jsonText } from "../workflow/protocol/json";
import type { ValueRef } from "../workflow/protocol/wire";
import { Row } from "../workflow/protocol/wire";
import type { DeployCheckClient, NotCheckedReason } from "./types";

/**
 * The calls `checkDeploy` makes, of the Effect client. The client of `makeClient` and the `StraitClient` service have
 * them. All of them only read.
 *
 * @example
 * ```ts
 * import { type DeployCheckClient, StraitClient } from "@strait/ts/effect";
 * import { Effect } from "effect";
 *
 * const reads = Effect.map(StraitClient, (client): DeployCheckClient => client);
 * ```
 */
export interface EffectDeployCheckClient {
  readonly environments: Pick<EffectDomains["environments"], "get">;
  readonly projects: Pick<
    EffectDomains["projects"],
    "get" | "getGeneralSettings"
  >;
  readonly rbac: Pick<EffectDomains["rbac"], "getMe">;
  readonly runs: Pick<
    EffectDomains["runs"],
    "downloadValue" | "get" | "getJournal" | "list"
  >;
  readonly workflows: Pick<EffectDomains["workflows"], "list">;
}

/** The reads of a Promise client, as Effects. */
export const readsOf = ({
  environments,
  projects,
  rbac,
  runs,
  workflows,
}: DeployCheckClient): EffectDeployCheckClient => ({
  environments: { get: (input) => fromPromise(() => environments.get(input)) },
  projects: {
    get: (input) => fromPromise(() => projects.get(input)),
    getGeneralSettings: (input) =>
      fromPromise(() => projects.getGeneralSettings(input)),
  },
  rbac: { getMe: (input) => fromPromise(() => rbac.getMe(input)) },
  runs: {
    downloadValue: (input) => fromPromise(() => runs.downloadValue(input)),
    get: (input) => fromPromise(() => runs.get(input)),
    getJournal: (input) => fromPromise(() => runs.getJournal(input)),
    list: (input) => fromPromise(() => runs.list(input)),
  },
  workflows: { list: (input) => fromPromise(() => workflows.list(input)) },
});

/** Something of a run could not be read. Its message holds no value of the run. */
export class Unread extends Schema.TaggedError<
  Unread,
  { readonly brand: unique symbol }
>()("Unread", {
  message: Schema.String,
  reason: Schema.Literals(["unreadable", "journal_changing", "parent_unknown"]),
}) {}

const unread = (
  message: string,
  reason: NotCheckedReason & Unread["reason"] = "unreadable"
): Unread => Unread.make({ message, reason });

/** A failed read by its code only: a message of the server or the network may quote what it read. */
const failedRead =
  (what: string) =>
  ({ code, status }: StraitError): Unread =>
    unread(
      `${what} could not be read: ${code}${status === undefined ? "" : ` (status ${status})`}.`
    );

/** How often a journal of several pages is read before the run counts as changing. */
const MOST_READS = 6;
/** The wait before the next read, for each read so far. */
const WAIT_MS = 100;

const decodeRows = Schema.decodeUnknownEffect(Schema.Array(Row));

/** Reads a run. */
export const readRun = (
  { runs }: EffectDeployCheckClient,
  runId: RunId
): Effect.Effect<Run, Unread> =>
  runs
    .get({ path: { run_id: runId } })
    .pipe(Effect.mapError(failedRead("The run")));

/** Every page of a journal, read once, and how many there were. */
const readPages = Effect.fn("readPages")(function* (
  { runs }: EffectDeployCheckClient,
  runId: RunId
) {
  const steps: unknown[] = [];
  let after: string | undefined;
  let pages = 0;
  do {
    const page = yield* runs
      .getJournal({
        path: { run_id: runId },
        query: after === undefined ? {} : { after },
      })
      .pipe(Effect.mapError(failedRead("The journal of the run")));
    if (page.next !== undefined && page.next === after) {
      return yield* unread("The journal of the run did not move on.");
    }
    steps.push(...(page.steps ?? []));
    after = page.next;
    pages += 1;
  } while (after !== undefined);
  const rows = yield* decodeRows(steps).pipe(
    Effect.mapError(() =>
      unread("The journal of the run has a step this SDK does not know.")
    )
  );
  return { pages, rows };
});

/** The rows as text without their countdowns, which differ in each answer. */
const textOf = (rows: readonly Row[]): Effect.Effect<string> =>
  jsonText(rows.map(({ retry_in_ms: _, ...row }) => row));

/**
 * The saved steps of a run at one moment. The pages of a journal are no snapshot: a step saved between two of them can
 * be missing. Rows only move forward, so when two reads agree, nothing was saved between them.
 */
export const readJournal = Effect.fn("readJournal")(function* (
  client: EffectDeployCheckClient,
  runId: RunId
) {
  const first = yield* readPages(client, runId);
  if (first.pages === 1) {
    return first.rows;
  }
  let before = yield* textOf(first.rows);
  for (let reads = 1; reads < MOST_READS; reads += 1) {
    const { rows } = yield* readPages(client, runId);
    const text = yield* textOf(rows);
    if (text === before) {
      return rows;
    }
    before = text;
    yield* Effect.sleep(WAIT_MS * reads);
  }
  return yield* unread(
    `The run saved steps during each of ${MOST_READS} reads of its journal.`,
    "journal_changing"
  );
});

/** A large value could not be read. */
export const noValue = LinkError.make({
  message: "the value could not be read",
});

/** Reads the bytes of a large value of a run. */
export const readValue = (
  { runs }: EffectDeployCheckClient,
  runId: RunId,
  ref: ValueRef
): Effect.Effect<Uint8Array, LinkError> =>
  runs
    .downloadValue({
      path: { run_id: runId, value_id: ref.key.split("/").at(-1) ?? ref.key },
    })
    .pipe(Effect.mapError(() => noValue));
