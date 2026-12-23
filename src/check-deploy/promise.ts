/**
 * `checkDeploy` of the Promise API.
 *
 * @module
 */
import { callerOf } from "../client/caller";
import { runPromise } from "../client/run-promise";
import type { AnyApp } from "../definition/app";
import { checkDeployEffect } from "./check";
import { readsOf } from "./reader";
import type {
  CheckDeployOptions,
  DeployCheck,
  DeployCheckClient,
} from "./types";

/**
 * Says before a deploy which open workflow runs fit the code of an app, and which break and at which step. It reads the
 * saved steps of every open run and runs the code over them, in the workflow engine that runs it in production. No step
 * starts: the first step without a saved result ends the check of its run.
 *
 * The code between the steps does run, on this machine. The client needs `runs:read` and `workflows:read`, and no call
 * writes. It rejects with a `StraitError` when the runs cannot be listed; a run that cannot be read is `not_checked`.
 *
 * @example
 * ```ts
 * import { checkDeploy, createClient } from "@strait/ts";
 * import { app } from "./app";
 *
 * const check = await checkDeploy(createClient(), app);
 * for (const run of check.runs) {
 *   if (run.result === "breaks") console.log(run.runId, run.mismatch, run.step);
 * }
 * // "ok" only when every open run was checked and fits
 * console.log(check.result);
 * ```
 */
export const checkDeploy = (
  client: DeployCheckClient,
  app: AnyApp,
  options?: CheckDeployOptions
): Promise<DeployCheck> =>
  runPromise(
    checkDeployEffect(readsOf(client), app, options),
    callerOf(checkDeploy)
  );
