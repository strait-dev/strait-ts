import type { TaskHandle } from "./dispatch";

/**
 * Awaits in-flight tasks, capped at `timeoutMs`. Returns the count of
 * tasks that completed within the window. Tasks still running after the
 * deadline have their {@link AbortController} fired so handlers
 * observing the signal can wind down cleanly.
 *
 * @param tasks - Live task handles. The set is drained as tasks settle
 *   (callers should `delete` from it inside the dispatcher's `finally`).
 * @param timeoutMs - Hard upper bound on the wait.
 */
export const drainTasks = async (
  tasks: Set<TaskHandle>,
  timeoutMs: number
): Promise<{ readonly completed: number; readonly aborted: number }> => {
  if (tasks.size === 0) {
    return { completed: 0, aborted: 0 };
  }

  const initial = tasks.size;
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      timedOut = true;
      resolve();
    }, timeoutMs);
  });

  const allTasksPromise = Promise.all(
    Array.from(tasks).map((t) => t.promise.catch(() => undefined))
  ).then(() => undefined);

  await Promise.race([allTasksPromise, timeoutPromise]);

  if (timer) {
    clearTimeout(timer);
  }

  if (timedOut) {
    let aborted = 0;
    for (const t of tasks) {
      t.controller.abort();
      aborted += 1;
    }
    return { completed: initial - aborted, aborted };
  }

  return { completed: initial, aborted: 0 };
};
