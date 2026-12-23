/**
 * The types of `checkDeploy` and `testWorkflow.fromRun`. None of them names an Effect type, so the Promise entries can
 * carry them.
 *
 * @module
 */
import type { PromiseDomains } from "../client/_generated/domains";
import type { RunId } from "../client/ids";
import type { RunStatus } from "../client/status";
import type { Duration } from "../duration";

/**
 * How {@link checkDeploy} checks the runs.
 *
 * @example
 * ```ts
 * import type { CheckDeployOptions } from "@strait/ts";
 *
 * const options: CheckDeployOptions = { ignoreWorkflows: ["billing-sync"], timeout: "5s" };
 * ```
 */
export interface CheckDeployOptions {
  /**
   * The slugs of workflows that another service of the project runs. Their runs are only counted, in `ignored`. A run of
   * any other workflow that the app does not have is `not_checked`.
   */
  readonly ignoreWorkflows?: readonly string[] | undefined;
  /** How long the code of one run may take between its saved steps. Default `"10s"`. */
  readonly timeout?: Duration | undefined;
}

/**
 * Why a run could not be checked:
 *
 * - `not_in_app`: the app has no workflow with the slug of the run.
 * - `workflow_unknown`: the list of workflows does not have the workflow of the run.
 * - `unreadable`: the run, its journal or a large value of it could not be read.
 * - `parent_unknown`: it runs the cleanups of a run that ended, and Strait does not say of which run.
 * - `journal_changing`: the run saved steps during each read of its journal.
 * - `timed_out`: the code did not end or reach a new step in time.
 * - `branch_limit`: a group has more branches than the default limit, and the key may not read the limit of the
 *   project.
 * - `not_compared`: the code ended before its steps were compared with the saved ones.
 *
 * @example
 * ```ts
 * import type { NotCheckedReason } from "@strait/ts";
 *
 * const isPermission = (reason: NotCheckedReason) => reason === "unreadable" || reason === "branch_limit";
 * ```
 */
export type NotCheckedReason =
  | "not_in_app"
  | "workflow_unknown"
  | "unreadable"
  | "parent_unknown"
  | "journal_changing"
  | "timed_out"
  | "branch_limit"
  | "not_compared";

/**
 * How the code no longer fits the saved steps of a run:
 *
 * - `step_type_changed`: `step` is saved with another type than it has in the code.
 * - `step_not_met`: the code does not reach saved steps. `unmetSteps` names them all and `newSteps` the steps it reached
 *   in their place. The journal does not say which step came first, so `step` is one of them that ended, when one did.
 * - `run_fails`: the code ends the run with an error. `step` is the step the error is about, or the last saved step the
 *   code reached; `code` is the type of the error, when it has one.
 *
 * @example
 * ```ts
 * import type { StepMismatch } from "@strait/ts";
 *
 * const renamed = (found: StepMismatch) => found.mismatch === "step_not_met" && found.newSteps.length > 0;
 * ```
 */
export type StepMismatch =
  | {
      readonly codeType: string;
      readonly mismatch: "step_type_changed";
      readonly savedType: string;
      readonly step: string;
    }
  | {
      readonly mismatch: "step_not_met";
      readonly newSteps: readonly string[];
      readonly step: string;
      readonly unmetSteps: readonly string[];
    }
  | {
      readonly code: string | null;
      readonly mismatch: "run_fails";
      readonly step: string | null;
    };

/**
 * Whether the saved steps of one run fit the code. `message` says it in a sentence, with names of steps and codes of
 * errors only: no input, result or error text of the run.
 *
 * @example
 * ```ts
 * import type { RunVerdict } from "@strait/ts";
 *
 * const line = (verdict: RunVerdict) => `${verdict.result}: ${verdict.message}`;
 * ```
 */
export type RunVerdict =
  | { readonly message: string; readonly result: "ok" }
  | ({ readonly message: string; readonly result: "breaks" } & StepMismatch)
  | {
      readonly message: string;
      readonly reason: NotCheckedReason;
      readonly result: "not_checked";
    };

/**
 * One open run in the answer of {@link checkDeploy}.
 *
 * @example
 * ```ts
 * import type { RunCheck } from "@strait/ts";
 *
 * const broken = (runs: readonly RunCheck[]) => runs.filter((run) => run.result === "breaks").map((run) => run.runId);
 * ```
 */
export type RunCheck = RunVerdict & {
  /** The code version the run is on, or `null` before its first call. */
  readonly codeVersion: string | null;
  readonly runId: RunId;
  readonly status: RunStatus;
  /** The slug of the workflow, or `null` when the list of workflows does not have it. */
  readonly workflow: string | null;
};

/**
 * A project or an environment: its id, and its name when the key may read it.
 *
 * @example
 * ```ts
 * import type { CheckedPlace } from "@strait/ts";
 *
 * const nameOf = (place: CheckedPlace) => place.name ?? place.id;
 * ```
 */
export interface CheckedPlace {
  readonly id: string;
  readonly name?: string;
}

/**
 * The answer of {@link checkDeploy}. `result` is `breaks` when a run breaks, else `not_checked` when a run could not be
 * checked, and `ok` only when every run was checked and fits.
 *
 * @example
 * ```ts
 * import type { DeployCheck } from "@strait/ts";
 *
 * const mayDeploy = (check: DeployCheck) => check.result === "ok";
 * ```
 */
export interface DeployCheck {
  /** The environment of the key, or `null` when the key sees every environment of the project. */
  readonly environment: CheckedPlace | null;
  /** How many open runs are of a workflow in `ignoreWorkflows`. */
  readonly ignored: number;
  readonly project: CheckedPlace;
  readonly result: "ok" | "breaks" | "not_checked";
  readonly runs: readonly RunCheck[];
}

/**
 * The calls {@link checkDeploy} makes. A client of `createClient` has them. All of them only read.
 *
 * @example
 * ```ts
 * import { createClient, type DeployCheckClient } from "@strait/ts";
 *
 * const client: DeployCheckClient = createClient();
 * ```
 */
export interface DeployCheckClient {
  readonly environments: Pick<PromiseDomains["environments"], "get">;
  readonly projects: Pick<
    PromiseDomains["projects"],
    "get" | "getGeneralSettings"
  >;
  readonly rbac: Pick<PromiseDomains["rbac"], "getMe">;
  readonly runs: Pick<
    PromiseDomains["runs"],
    "downloadValue" | "get" | "getJournal" | "list"
  >;
  readonly workflows: Pick<PromiseDomains["workflows"], "list">;
}
