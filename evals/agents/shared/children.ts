/**
 * Runs a workflow on the test engine and ends each child run it invokes by running that child on the engine too,
 * so a parent and its children are checked together without a server.
 */
import type { AnyWorkflow } from "@strait/ts";
import { testWorkflow, type TestOutcome } from "@strait/ts/testing";

type Children = Readonly<Record<string, AnyWorkflow>>;

const slugOf = (workflow: AnyWorkflow): string => (workflow as { name: string }).name;

/** Drives `workflow` with `input`, running every invoked child found in `children` by its slug. */
export const runWithChildren = async (
  workflow: AnyWorkflow,
  input: unknown,
  children: readonly AnyWorkflow[]
): Promise<TestOutcome<unknown>> => {
  const bySlug: Children = Object.fromEntries(children.map((child) => [slugOf(child), child]));
  const run = testWorkflow(workflow as never, { input } as never) as {
    drive: () => Promise<TestOutcome<unknown>>;
    resolveInvoke: (step: string, result: unknown) => Promise<TestOutcome<unknown>>;
  };
  let outcome = await run.drive();
  for (let round = 0; round < 20 && outcome.status === "waiting"; round++) {
    const invokes = outcome.waits.filter((wait) => wait.kind === "invoke");
    if (invokes.length === 0) {
      break;
    }
    for (const wait of invokes) {
      if (wait.kind !== "invoke") {
        continue;
      }
      const child = bySlug[wait.target.slug];
      if (child === undefined) {
        throw new Error(`The run invoked "${wait.target.slug}", which is none of ${Object.keys(bySlug).join(", ")}`);
      }
      const ended = await (testWorkflow(child as never, { input: wait.input } as never) as {
        drive: () => Promise<TestOutcome<unknown>>;
      }).drive();
      const result =
        ended.status === "completed"
          ? { output: ended.output }
          : { error: { ...ended.error, message: ended.error?.message ?? "the child failed" } };
      outcome = await run.resolveInvoke(wait.step, wait.label === undefined ? result : { ...result, label: wait.label });
    }
  }
  return outcome;
};
