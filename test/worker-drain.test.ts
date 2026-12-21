import { describe, expect, test } from "bun:test";
import type { TaskHandle } from "../src/worker/dispatch";
import { drainTasks } from "../src/worker/drain";

const makeHandle = (
  runId: string,
  resolveAfterMs: number,
  options?: { onAbort?: () => void }
): TaskHandle => {
  const controller = new AbortController();
  controller.signal.addEventListener("abort", () => {
    options?.onAbort?.();
  });
  const promise = new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, resolveAfterMs);
    controller.signal.addEventListener("abort", () => {
      clearTimeout(t);
      reject(new Error("aborted"));
    });
  });
  return {
    runId,
    assignmentId: `asn-${runId}`,
    attempt: 1,
    controller,
    promise,
  };
};

describe("drainTasks", () => {
  test("returns immediately with zero counts when set is empty", async () => {
    const result = await drainTasks(new Set(), 1000);
    expect(result).toEqual({ completed: 0, aborted: 0 });
  });

  test("waits for tasks that finish before the timeout", async () => {
    const tasks = new Set<TaskHandle>([
      makeHandle("a", 5),
      makeHandle("b", 10),
    ]);
    for (const t of tasks) {
      t.promise.finally(() => tasks.delete(t));
    }

    const result = await drainTasks(tasks, 100);
    expect(result.completed).toBe(2);
    expect(result.aborted).toBe(0);
  });

  test("aborts tasks that exceed the timeout", async () => {
    let abortCount = 0;
    const tasks = new Set<TaskHandle>([
      // biome-ignore lint/style/noIncrementDecrement: counter in an expression
      makeHandle("slow-a", 1000, { onAbort: () => abortCount++ }),
      // biome-ignore lint/style/noIncrementDecrement: counter in an expression
      makeHandle("slow-b", 1000, { onAbort: () => abortCount++ }),
    ]);

    const result = await drainTasks(tasks, 20);
    expect(result.aborted).toBe(2);
    expect(result.completed).toBe(0);
    expect(abortCount).toBe(2);
  });
});
