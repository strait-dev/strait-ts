/**
 * The answer of `checkDeploy` as text, for the log of a CI job.
 *
 * @module
 */
import type { CheckedPlace, DeployCheck, RunCheck } from "./types";

const placeText = ({ id, name }: CheckedPlace): string =>
  name === undefined ? id : `${name} (${id})`;

const RESULTS = {
  ok: "ok",
  breaks: "breaks",
  not_checked: "not checked",
} as const;

const runText = (run: RunCheck): string => {
  const what = [
    run.workflow === null ? "unknown workflow" : `workflow ${run.workflow}`,
    run.status,
    run.codeVersion === null
      ? "no code version yet"
      : `code version ${run.codeVersion}`,
  ].join(", ");
  return `  ${run.runId} ${RESULTS[run.result]} (${what})\n    ${run.message}`;
};

/** The project, each run that is not `ok`, the counts and the result. It has names, ids and codes only. */
export const reportText = (check: DeployCheck): string => {
  const count = (result: RunCheck["result"]) =>
    check.runs.filter((run) => run.result === result).length;
  return [
    `Project: ${placeText(check.project)}`,
    `Environment: ${check.environment === null ? "every environment of the project" : placeText(check.environment)}`,
    ...check.runs.filter(({ result }) => result !== "ok").map(runText),
    `Open workflow runs: ${count("ok")} ok, ${count("breaks")} that break, ${count("not_checked")} not checked${check.ignored === 0 ? "" : `, ${check.ignored} of ignored workflows`}`,
    `Result: ${RESULTS[check.result]}`,
  ].join("\n");
};
