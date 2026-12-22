/**
 * Runs the cases of one cell of the matrix in order, and declares one test for each case of each cell. A case on the
 * list of known failures is declared with `test.failing`: it fails the suite when it starts to pass, so that the list
 * gets shorter.
 */
import { test } from "bun:test";
import type { CaseReport } from "../suite";
import type { Runtime } from "./runtimes";

const REQUIRED = process.env.STRAIT_RUNTIMES_REQUIRED === "1";

/** One case: its name and what it does with the state of the cell. */
export interface MatrixCase<S> {
  readonly name: string;
  readonly run: (state: S) => Promise<void>;
}

/** Runs each case and reports it. A case that fails does not stop the ones after it. */
export const runCases = async <S>(
  cases: readonly MatrixCase<S>[],
  open: () => Promise<S>,
  output: () => string
): Promise<readonly CaseReport[]> => {
  let state: S;
  try {
    state = await open();
  } catch (error) {
    return cases.map(({ name }) => ({
      name,
      ok: false,
      error: `did not start: ${String(error)}`,
    }));
  }
  const reports: CaseReport[] = [];
  for (const { name, run } of cases) {
    try {
      // biome-ignore lint/performance/noAwaitInLoops: the cases of a cell share one process and run in order
      await run(state);
      reports.push({ name, ok: true });
    } catch (error) {
      reports.push({
        name,
        ok: false,
        error: `${String(error)}\noutput: ${output().slice(-1500)}`,
      });
    }
  }
  return reports;
};

/** One cell: a runtime with a transport or a host, the coverage row it proves, and its reports when it ran. */
export interface Cell {
  readonly name: string;
  readonly reports: readonly CaseReport[] | undefined;
  readonly row: string;
  readonly runtime: Runtime;
}

/** A case that is known to fail in the cells whose name matches, and where the fault is. */
export interface KnownFailure {
  readonly at: string;
  readonly case: string;
  readonly cell: RegExp;
}

export const declareCell = (
  cell: Cell,
  names: readonly string[],
  known: readonly KnownFailure[],
  skipped: string | undefined
): void => {
  const { name: runtime, missing, command } = cell.runtime;
  if (skipped === undefined && command === undefined && REQUIRED) {
    test(`${cell.row} on ${cell.name}: ${runtime} is installed`, () => {
      throw new Error(`${runtime} is not installed: ${missing}`);
    });
    return;
  }
  const { reports } = cell;
  if (reports === undefined) {
    test.skip(`${cell.row} on ${cell.name}: skipped, ${skipped ?? missing}`, () =>
      undefined);
    return;
  }
  for (const name of names) {
    const failure = known.find(
      (each) => each.case === name && each.cell.test(cell.name)
    );
    // Not named `declare`: Bun 1.3 drops a statement that starts with `declare(`, and the tests with it.
    const addTest = failure === undefined ? test : test.failing;
    addTest(
      `${cell.row} on ${cell.name}: ${name}${failure === undefined ? "" : ` (known failure: ${failure.at})`}`,
      () => {
        const report = reports.find((each) => each.name === name);
        if (report?.ok !== true) {
          throw new Error(report?.error ?? "the case did not run");
        }
      }
    );
  }
};
