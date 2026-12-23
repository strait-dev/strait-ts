/**
 * `testWorkflow.fromRun`: the saved steps of one real run, retraced on a workflow in a test.
 *
 * @module
 */
import { Effect, Result, Schema } from "effect";
import {
  checkRun,
  readBranchLimit,
  readSlugs,
  timeoutOf,
  withDigest,
} from "../check-deploy/check";
import type { EffectDeployCheckClient } from "../check-deploy/reader";
import { noValue, readRun, readsOf } from "../check-deploy/reader";
import { notChecked, retrace } from "../check-deploy/retrace";
import type { DeployCheckClient, RunVerdict } from "../check-deploy/types";
import type { JournalStep } from "../client/_generated/types";
import type { RunId } from "../client/ids";
import type { AnyDefinition, InputOf } from "../definition/carried";
import type { Duration } from "../duration";
import type { AnyWorkflow } from "../workflow/authoring/types";
import type { WorkflowCode } from "../workflow/core/call";
import { toJson } from "../workflow/protocol/json";
import { Row } from "../workflow/protocol/wire";
import { codeOf } from "./engine";
import { TestEngineErrorClass } from "./errors";
import type { JournalRow } from "./types";

/**
 * A run that Strait has: `testWorkflow.fromRun` reads its input and its saved steps with the client, which only needs
 * `runs:read` and `workflows:read`.
 *
 * @example
 * ```ts
 * import { createClient, RunId } from "@strait/ts";
 * import type { StoredRun } from "@strait/ts/testing";
 *
 * const run: StoredRun = { client: createClient(), runId: RunId("run_01HX8BQNP4") };
 * ```
 */
export interface StoredRun {
  readonly client: DeployCheckClient;
  readonly runId: RunId;
  /** How long the code may take between the saved steps. Default `"10s"`. */
  readonly timeout?: Duration | undefined;
}

/**
 * A run from a file: its saved steps, as `client.runs.getJournal` or `journal()` of a test run gave them, and its
 * input. A result that the journal has only by `result_ref` cannot be read, so the run is `not_checked`.
 *
 * @example
 * ```ts
 * import type { SavedRun } from "@strait/ts/testing";
 *
 * const run: SavedRun<{ orderId: string }> = {
 *   input: { orderId: "ord_1" },
 *   journal: [{ name: "charge", type: "run", state: "completed", result: { id: "ch_1" } }],
 * };
 * ```
 */
export type SavedRun<Input = undefined> = {
  readonly journal: readonly (JournalRow | JournalStep)[];
  /** How long the code may take between the saved steps. Default `"10s"`. */
  readonly timeout?: Duration | undefined;
} & (undefined extends Input
  ? { readonly input?: Input }
  : { readonly input: Input });

/**
 * What `testWorkflow.fromRun` takes for a workflow: a run that Strait has, or a saved one.
 *
 * @example
 * ```ts
 * import { defineWorkflow } from "@strait/ts";
 * import type { FromRunOptions } from "@strait/ts/testing";
 *
 * const nightly = defineWorkflow({ slug: "nightly" }, async (_input: undefined, step) => {
 *   await step.run("clean", () => "clean");
 * });
 * const run: FromRunOptions<typeof nightly> = {
 *   journal: [{ name: "clean", type: "run", state: "completed", result: "clean" }],
 * };
 * ```
 */
export type FromRunOptions<W extends AnyDefinition> =
  StoredRun | SavedRun<InputOf<W>>;

const invalid = (
  code: TestEngineErrorClass["code"],
  message: string
): TestEngineErrorClass => new TestEngineErrorClass({ code, message });

const decodeRows = Schema.decodeUnknownEffect(Schema.Array(Row));

const fromSaved = Effect.fn("fromSaved")(function* (
  slug: string,
  code: WorkflowCode,
  saved: { readonly input?: unknown; readonly journal: readonly unknown[] },
  timeoutMs: number
) {
  const input = toJson(saved.input);
  if (Result.isFailure(input)) {
    return yield* invalid(
      "strait.test_not_json",
      `The input of the run is not JSON: ${input.failure}. Pass an input that JSON can carry, as Strait stores it.`
    );
  }
  const journal = yield* decodeRows(saved.journal).pipe(
    Effect.mapError((error) =>
      invalid(
        "strait.test_invalid_journal",
        `The journal has a row that is not one of the protocol: ${error.message}. Pass the steps that client.runs.getJournal gives.`
      )
    )
  );
  return yield* retrace({
    branchLimit: undefined,
    code,
    download: () => Effect.fail(noValue),
    idempotencyKey: "run_saved",
    input: input.success,
    journal,
    runId: "run_saved",
    slug,
    timeoutMs,
  });
});

const fromStored = Effect.fn("fromStored")(function* (
  slug: string,
  code: WorkflowCode,
  client: EffectDeployCheckClient,
  runId: RunId,
  timeoutMs: number
) {
  const run = yield* readRun(client, runId);
  const slugs = yield* readSlugs(client);
  // A run of another workflow without saved steps would fit any code.
  if (slugs.get(run.target.id) !== slug) {
    return yield* invalid(
      "strait.test_invalid_option",
      `The run ${runId} is not a run of the workflow "${slug}". Pass the id of one of its runs.`
    );
  }
  const branchLimit = yield* readBranchLimit(client);
  return yield* checkRun({ branchLimit, client, timeoutMs }, run, slug, code);
});

/** The check of one run on one workflow. Its doc is on `testWorkflow.fromRun`. */
export const fromRun = <W extends AnyWorkflow>(
  workflow: W,
  options: FromRunOptions<W>
): Promise<RunVerdict> =>
  Effect.runPromise(
    withDigest(
      Effect.gen(function* () {
        const code = yield* codeOf(workflow);
        const timeoutMs = yield* timeoutOf(options);
        if ("client" in options) {
          return yield* fromStored(
            workflow.slug,
            code,
            readsOf(options.client),
            options.runId,
            timeoutMs
          ).pipe(
            Effect.catchTag("Unread", ({ message, reason }) =>
              Effect.succeed(notChecked(reason, message))
            )
          );
        }
        return yield* fromSaved(workflow.slug, code, options, timeoutMs);
      })
    )
  );
