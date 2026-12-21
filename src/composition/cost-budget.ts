import { CostBudgetExceededError } from "../errors";

/**
 * Configuration for cost budget tracking.
 */
export type CostBudgetOptions = {
  /** Maximum allowed cost in micro-USD before the budget is exceeded. */
  readonly maxCostMicrousd: number;
  /** Optional callback invoked when cost crosses the warning threshold. */
  readonly onWarning?: ((current: number, max: number) => void) | undefined;
  /**
   * Fraction of `maxCostMicrousd` at which the warning fires.
   *
   * @default 0.8
   */
  readonly warningThreshold?: number | undefined;
};

/**
 * Mutable tracker for accumulated micro-USD costs within a budgeted scope.
 */
export type CostTracker = {
  /** Adds `costMicrousd` to the running total and checks the budget. */
  readonly add: (costMicrousd: number) => void;
  /** Returns the current accumulated cost in micro-USD. */
  readonly current: () => number;
  /** Returns the remaining budget in micro-USD (floored at zero). */
  readonly remaining: () => number;
  /** Returns `true` when the accumulated cost meets or exceeds the budget. */
  readonly isExceeded: () => boolean;
};

/**
 * Creates a new {@link CostTracker} bound to the given budget options.
 *
 * The tracker fires `onWarning` once when cost crosses the warning
 * threshold, and throws {@link CostBudgetExceededError} when the budget
 * is exceeded.
 *
 * @param options - Budget configuration.
 * @returns A mutable cost tracker.
 */
export const createCostTracker = (options: CostBudgetOptions): CostTracker => {
  let currentCost = 0;
  const threshold = options.warningThreshold ?? 0.8;
  let warningFired = false;

  return {
    add: (costMicrousd) => {
      currentCost += costMicrousd;

      if (
        !warningFired &&
        options.onWarning &&
        currentCost >= options.maxCostMicrousd * threshold
      ) {
        warningFired = true;
        options.onWarning(currentCost, options.maxCostMicrousd);
      }

      if (currentCost >= options.maxCostMicrousd) {
        throw new CostBudgetExceededError({
          message: `Cost budget exceeded: ${currentCost} >= ${options.maxCostMicrousd} microusd`,
          currentCostMicrousd: currentCost,
          maxCostMicrousd: options.maxCostMicrousd,
        });
      }
    },
    current: () => currentCost,
    remaining: () => Math.max(0, options.maxCostMicrousd - currentCost),
    isExceeded: () => currentCost >= options.maxCostMicrousd,
  };
};

/**
 * Executes an async function with a cost-budgeted {@link CostTracker}.
 *
 * The tracker is created from the provided options and passed to `fn`.
 * If `fn` (or any call to `tracker.add`) exceeds the budget, a
 * {@link CostBudgetExceededError} is thrown.
 *
 * @param fn - Async function that receives the tracker and produces a result.
 * @param options - Budget configuration.
 * @returns The result of `fn`.
 */
export const withCostBudget = <T>(
  fn: (tracker: CostTracker) => Promise<T>,
  options: CostBudgetOptions
): Promise<T> => {
  const tracker = createCostTracker(options);
  return fn(tracker);
};
