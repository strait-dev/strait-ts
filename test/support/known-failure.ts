/**
 * A test of a bug that is not fixed yet. Every one is in `test/known-failures.json`, and `bun run check:known` keeps
 * the list honest: it may only get shorter.
 *
 * The test says what happens today and what should happen, so it cannot be red for the wrong reason:
 *
 * - `today` holds and `wanted` does not: the bug is there, and the run is green.
 * - `wanted` holds: the bug is fixed, and the run is red until the test is an ordinary one (`test("[id] ...")`) and
 *   its id is under `fixed` in the list.
 * - neither holds, or `observe` threw: something else broke, and the run is red with what it was.
 */
import { test } from "bun:test";
import list from "../known-failures.json";

// The list may be empty, and then the type of the file says nothing of its entries.
const open: readonly { readonly id: string }[] = list.open;
const OPEN: ReadonlySet<string> = new Set(open.map((each) => each.id));

export interface KnownFailure<T> {
  /** Runs the code and gives what the two checks read. */
  readonly observe: () => Promise<T> | T;
  /** Expects what the code does today. */
  readonly today: (seen: T) => void;
  /** Expects what the code should do. */
  readonly wanted: (seen: T) => void;
}

const errorOf = async (run: () => unknown): Promise<unknown> => {
  try {
    await run();
  } catch (error) {
    return error ?? new Error("threw nothing");
  }
};

export const knownFailure = <T>(
  id: string,
  title: string,
  { observe, today, wanted }: KnownFailure<T>
): void => {
  if (!OPEN.has(id)) {
    throw new Error(`${id} is not under "open" in test/known-failures.json`);
  }
  // `test.failing` is green when its body throws. It throws for the known reason only.
  test.failing(`[${id}] ${title}`, async () => {
    let seen: T;
    try {
      seen = await observe();
    } catch (error) {
      console.error(`[${id}] could not be observed:`, error);
      return;
    }
    const wrong = await errorOf(() => wanted(seen));
    if (wrong === undefined) {
      console.error(
        `[${id}] is fixed. Make it an ordinary test, and move its id to "fixed" in test/known-failures.json`
      );
      return;
    }
    const changed = await errorOf(() => today(seen));
    if (changed !== undefined) {
      console.error(
        `[${id}] fails, but not as it did. It gave:`,
        seen,
        changed
      );
      return;
    }
    throw wrong;
  });
};
