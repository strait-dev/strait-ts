/**
 * The Promise API of workflows: the edge where customer code, written with Promises, meets the Effect core. It is
 * the one place under `src/workflow` that may use Promises, as `tsconfig.json` says.
 *
 * @module
 */
import type { Context } from "effect";
import { Cause, Deferred, Effect, Exit, Result } from "effect";
import type { Branch, CoreServices, StepCode } from "../core/branch";
import { keyOf, resultOf, runStep } from "../core/branch";
import type { WorkflowCode } from "../core/call";
import type { Control } from "../core/control";
import { isControl } from "../core/control";
import type { Settled } from "../core/groups";
import {
  allResult,
  checkConcurrency,
  checkGroup,
  raceResult,
  runGroup,
} from "../core/groups";
import type { InvokeTargetRef, WaitSpec } from "../core/steps";
import {
  checkSelect,
  checkTimeout,
  deferStep,
  eventWait,
  invokeWait,
  patchedStep,
  selectStep,
  sleepWait,
  untilWait,
  waitStep,
} from "../core/steps";
import type { WorkflowFailure } from "../errors";
import { invalidStep, isWorkflowFailure } from "../errors";
import type { Json } from "../protocol/json";
import { toJson } from "../protocol/json";
import type { StepId } from "../protocol/key";
import { validName } from "../protocol/key";
import { isThrown, Thrown } from "../thrown";
import type { AnyDeclaredError } from "./declared";
import { errorForCode, failureOf } from "./declared";
import { durationMs } from "./duration";
import { checkResult } from "./schema";
import type {
  AllOptions,
  Branches,
  BranchFunction,
  Duration,
  EventWait,
  InvokeOptions,
  InvokeTarget,
  RunOptions,
  SelectWait,
  StandardSchema,
  Step,
  StepInfo,
  WorkflowDefinition,
  WorkflowOptions,
} from "./types";
import { WorkflowError } from "./workflow-error";

/** Runs a function of the code as an effect; what it throws is a failure. */
const codeOf = <A>(
  fn: (signal: AbortSignal) => A | PromiseLike<A>
): Effect.Effect<A, WorkflowFailure | Thrown> =>
  Effect.tryPromise({
    try: (signal) => Promise.resolve().then(() => fn(signal)),
    catch: (thrown) => new Thrown({ thrown }),
  }).pipe(
    Effect.catchTag("StraitThrown", (thrown) =>
      failureOf(thrown.thrown).pipe(Effect.flatMap(Effect.fail))
    )
  );

/** A failure of a branch of a group, as the core keeps it, as the error of the code. */
const failWith = (
  error: unknown
): Effect.Effect<never, WorkflowFailure | Thrown> =>
  isWorkflowFailure(error) || isThrown(error)
    ? Effect.fail(error)
    : Effect.fail(new Thrown({ thrown: error }));

const never = <A>(): Promise<A> => new Promise<A>(() => undefined);

/** The milliseconds of a duration, or the error of the step. */
const msOf = (
  duration: Duration,
  what: string
): Result.Result<number, WorkflowFailure> => durationMs(duration, what);

/** A time of the protocol: RFC 3339 in UTC with milliseconds. */
const timeOf = (
  time: Date | string,
  what: string
): Result.Result<string, WorkflowFailure> => {
  const date = typeof time === "string" ? new Date(time) : time;
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    return Result.fail(
      invalidStep(
        `${what} is "${String(time)}": give a Date or a time of RFC 3339, such as 2026-01-01T00:00:00.000Z.`
      )
    );
  }
  return Result.succeed(date.toISOString());
};

/** The milliseconds of the timeout of a wait, or none. */
const timeoutOf = (
  timeout: Duration | undefined,
  what: string
): Result.Result<number | undefined, WorkflowFailure> => {
  if (timeout === undefined) {
    return Result.succeed(undefined);
  }
  const ms = msOf(timeout, `The timeout of ${what}`);
  if (Result.isFailure(ms)) {
    return Result.fail(ms.failure);
  }
  const refused = checkTimeout(ms.success, what);
  return refused === undefined
    ? Result.succeed(ms.success)
    : Result.fail(refused);
};

/** The filter of an event wait as JSON. */
const filterOf = (
  wait: EventWait<unknown>
): Result.Result<
  Readonly<Record<string, Json>> | undefined,
  WorkflowFailure
> => {
  if (wait.filter === undefined) {
    return Result.succeed(undefined);
  }
  const json = toJson(wait.filter);
  if (
    Result.isFailure(json) ||
    typeof json.success !== "object" ||
    json.success === null ||
    Array.isArray(json.success)
  ) {
    return Result.fail(
      invalidStep(
        `The filter of the wait for "${wait.event}" is not a filter: it is an object with eq, ne and has.`
      )
    );
  }
  return Result.succeed(json.success as Readonly<Record<string, Json>>);
};

/** The wait of an event, checked. */
const eventSpec = (
  wait: EventWait<unknown>
): Result.Result<WaitSpec, WorkflowFailure> => {
  const timeout = timeoutOf(wait.timeout, `the wait for "${wait.event}"`);
  if (Result.isFailure(timeout)) {
    return Result.fail(timeout.failure);
  }
  const filter = filterOf(wait);
  if (Result.isFailure(filter)) {
    return Result.fail(filter.failure);
  }
  return eventWait(wait.event, filter.success, timeout.success);
};

const codes = new WeakMap<object, WorkflowCode>();

/** What an invoke starts, and the errors its child declares. */
const targetOf = (
  target: InvokeTarget
): Result.Result<
  {
    readonly ref: InvokeTargetRef;
    readonly errors: readonly AnyDeclaredError[];
  },
  WorkflowFailure
> => {
  const value = target as Partial<{
    readonly name: unknown;
    readonly slug: unknown;
    readonly errors: unknown;
  }>;
  const errors = Array.isArray(value.errors)
    ? (value.errors as readonly AnyDeclaredError[])
    : [];
  if (codes.has(target) && typeof value.name === "string") {
    return Result.succeed({
      ref: { kind: "workflow", slug: value.name },
      errors,
    });
  }
  if (typeof value.slug === "string") {
    return Result.succeed({ ref: { kind: "job", slug: value.slug }, errors });
  }
  return Result.fail(
    invalidStep(
      "The target of an invoke is a workflow of defineWorkflow, or a job with a slug and a run function."
    )
  );
};

/** The wait of a child run, checked. */
const invokeSpec = (
  branch: Branch,
  target: InvokeTarget,
  input: unknown,
  options: InvokeOptions | undefined
): Result.Result<
  { readonly spec: WaitSpec; readonly errors: readonly AnyDeclaredError[] },
  WorkflowFailure
> => {
  const resolved = targetOf(target);
  if (Result.isFailure(resolved)) {
    return Result.fail(resolved.failure);
  }
  const { ref, errors } = resolved.success;
  const timeout = timeoutOf(options?.timeout, `the invoke of "${ref.slug}"`);
  if (Result.isFailure(timeout)) {
    return Result.fail(timeout.failure);
  }
  const spec = invokeWait(
    branch,
    { ...ref, version: options?.version },
    input,
    timeout.success
  );
  return Result.map(spec, (wait) => ({ spec: wait, errors }));
};

/** The wait of a select, checked. */
const selectSpec = (
  branch: Branch,
  label: string,
  wait: SelectWait
): Result.Result<
  { readonly spec: WaitSpec; readonly errors: readonly AnyDeclaredError[] },
  WorkflowFailure
> => {
  const what = `The wait "${label}"`;
  const none: readonly AnyDeclaredError[] = [];
  if ("sleep" in wait) {
    return Result.map(msOf(wait.sleep, `The duration of ${label}`), (ms) => ({
      spec: sleepWait(ms),
      errors: none,
    }));
  }
  if ("until" in wait) {
    return Result.map(timeOf(wait.until, what), (until) => ({
      spec: untilWait(until),
      errors: none,
    }));
  }
  if ("event" in wait) {
    return Result.map(eventSpec(wait), (spec) => ({ spec, errors: none }));
  }
  if ("invoke" in wait) {
    return invokeSpec(branch, wait.invoke, wait.input, wait);
  }
  return Result.fail(
    invalidStep(
      `${what} of a select is not a wait: give { sleep }, { until }, { event } or { invoke, input }.`
    )
  );
};

/** The labels and functions of the branches of a group. */
const entriesOf = (
  branches: Branches
): ReadonlyArray<readonly [string, BranchFunction]> =>
  Array.isArray(branches)
    ? branches.map(
        (fn: BranchFunction, index: number) => [String(index), fn] as const
      )
    : Object.entries(branches as Readonly<Record<string, BranchFunction>>);

/** The values of an all, as a list for a list of branches and as an object for an object. */
const valuesOf = (branches: Branches, results: readonly Settled[]): unknown =>
  Array.isArray(branches)
    ? results.map((result) => result.json)
    : Object.fromEntries(results.map((result) => [result.label, result.json]));

/** The `step` object of one branch. */
const makeStep = (
  branch: Branch,
  context: Context.Context<CoreServices>,
  errors: readonly AnyDeclaredError[]
): Step => {
  const settle = <A>(
    effect: Effect.Effect<A, WorkflowFailure | Thrown | Control, CoreServices>,
    known: readonly AnyDeclaredError[]
  ): Promise<A> =>
    new Promise<A>((resolve, reject) => {
      const forCode = effect.pipe(
        Effect.catchTag("WorkflowFailure", (failure) =>
          errorForCode(failure, known).pipe(
            Effect.flatMap((error) =>
              Effect.fail(new Thrown({ thrown: error }))
            )
          )
        )
      );
      const fiber = Effect.runForkWith(context)(forCode);
      branch.state.fibers.add(fiber);
      fiber.addObserver((exit) => {
        branch.state.fibers.delete(fiber);
        if (Exit.isSuccess(exit)) {
          resolve(exit.value);
          return;
        }
        const error = Cause.findError(exit.cause);
        if (Result.isSuccess(error)) {
          if (isControl(error.success)) {
            // The branch ends here: its code is left where it is, and this promise never settles.
            Deferred.doneUnsafe(branch.stop, Effect.succeed(error.success));
            return;
          }
          reject(error.success.thrown);
          return;
        }
        if (!Cause.hasInterruptsOnly(exit.cause)) {
          reject(
            new WorkflowError(
              `the SDK failed: ${String(Cause.squash(exit.cause))}`
            )
          );
        }
      });
    });

  /**
   * One step of the code: the checks, the counter, then the work, while the branch is busy with it. A step whose
   * key does not use a counter, as `patched`, gets the id with counter 0 and takes no counter.
   */
  const call = <A>(
    kind: string,
    name: string,
    shape: { readonly group: boolean; readonly counted: boolean },
    check: () => WorkflowFailure | undefined,
    work: (
      id: StepId
    ) => Effect.Effect<A, WorkflowFailure | Thrown | Control, CoreServices>,
    known: readonly AnyDeclaredError[] = errors
  ): Promise<A> => {
    if (branch.stopped) {
      return never();
    }
    const mistake = branch.refuse(kind, name);
    const refused = mistake === undefined ? check() : invalidStep(mistake);
    if (refused !== undefined) {
      return settle(Effect.fail(refused), known);
    }
    const id = shape.counted
      ? branch.next(name)
      : { branch: branch.path, name, counter: 0 };
    if (shape.group) {
      branch.openGroup = name;
    } else {
      branch.busy = name;
    }
    const stopped = Deferred.await(branch.stop).pipe(
      Effect.flatMap((control) => Effect.fail(control))
    );
    return settle(
      Effect.raceFirst(work(id), stopped).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            if (shape.group) {
              branch.openGroup = undefined;
            } else {
              branch.busy = undefined;
            }
          })
        )
      ),
      known
    );
  };
  const stepShape = { group: false, counted: true } as const;
  const groupShape = { group: true, counted: true } as const;

  const branchCode = (fn: BranchFunction) => (child: Branch) =>
    codeOf(() => fn(makeStep(child, context, errors)));

  const run = (
    name: string,
    fn: (info: StepInfo) => unknown,
    options?: RunOptions & {
      readonly schema?: StandardSchema<unknown, unknown>;
    }
  ): Promise<unknown> =>
    call(
      "run",
      name,
      stepShape,
      () =>
        typeof fn === "function"
          ? undefined
          : invalidStep(`step.run("${name}") needs a function to run.`),
      (id) =>
        Effect.gen(function* () {
          const schema = options?.schema;
          const code: StepCode = (info) =>
            codeOf((signal) => fn({ ...info, signal })).pipe(
              Effect.tap((result) => {
                const json = toJson(result);
                return schema === undefined || Result.isFailure(json)
                  ? Effect.void
                  : checkResult(schema, json.success, undefined);
              })
            );
          const row = yield* runStep(branch, id, "run", code, {
            retry: options?.retry,
          });
          const value = yield* resultOf(branch, id, row);
          if (schema === undefined) {
            return value;
          }
          return yield* checkResult(schema, value, yield* keyOf(id));
        })
    );

  const sleep = (name: string, duration: Duration): Promise<void> => {
    const ms = msOf(duration, `The duration of the sleep "${name}"`);
    return call(
      "sleep",
      name,
      stepShape,
      () => (Result.isFailure(ms) ? ms.failure : undefined),
      (id) =>
        waitStep(
          branch,
          id,
          sleepWait(Result.isSuccess(ms) ? ms.success : 0)
        ).pipe(Effect.asVoid)
    );
  };

  const sleepUntil = (name: string, time: Date | string): Promise<void> => {
    const until = timeOf(time, `The time of the sleep "${name}"`);
    return call(
      "sleepUntil",
      name,
      stepShape,
      () => (Result.isFailure(until) ? until.failure : undefined),
      (id) =>
        waitStep(
          branch,
          id,
          untilWait(Result.isSuccess(until) ? until.success : "")
        ).pipe(Effect.asVoid)
    );
  };

  const waitForEvent = (
    name: string,
    wait: EventWait<unknown>
  ): Promise<unknown> => {
    const spec = eventSpec(wait);
    return call(
      "waitForEvent",
      name,
      stepShape,
      () => (Result.isFailure(spec) ? spec.failure : undefined),
      (id) =>
        Effect.gen(function* () {
          if (Result.isFailure(spec)) {
            return yield* spec.failure;
          }
          const value = yield* waitStep(branch, id, spec.success);
          if (wait.schema === undefined || value === null) {
            return value;
          }
          return yield* checkResult(wait.schema, value, yield* keyOf(id));
        })
    );
  };

  const invoke = (
    name: string,
    target: InvokeTarget,
    input: unknown,
    options?: InvokeOptions
  ): Promise<unknown> => {
    const spec = invokeSpec(branch, target, input, options);
    const known = Result.isSuccess(spec)
      ? [...spec.success.errors, ...errors]
      : errors;
    return call(
      "invoke",
      name,
      stepShape,
      () => (Result.isFailure(spec) ? spec.failure : undefined),
      (id) =>
        Result.isFailure(spec)
          ? Effect.fail(spec.failure)
          : waitStep(branch, id, spec.success.spec),
      known
    );
  };

  const all = (
    name: string,
    branches: Branches,
    options?: AllOptions
  ): Promise<unknown> => {
    const entries = entriesOf(branches);
    return call(
      "all",
      name,
      groupShape,
      () =>
        checkConcurrency(options?.concurrency) ??
        (entries.length === 0
          ? undefined
          : checkGroup(
              branch,
              name,
              entries.map(([label]) => label)
            )),
      (id) =>
        Effect.gen(function* () {
          if (entries.length === 0) {
            return valuesOf(branches, []);
          }
          const end = yield* runGroup(
            branch,
            id,
            entries.map(([label, fn]) => ({ label, code: branchCode(fn) })),
            {
              kind: "all",
              failFast: options?.failFast === true,
              limit: options?.concurrency ?? 0,
            }
          );
          const results = yield* allResult(branch, id, end);
          for (const result of results) {
            if (result.ending._tag === "Error") {
              return yield* failWith(result.ending.error);
            }
          }
          return valuesOf(branches, results);
        })
    );
  };

  const race = (name: string, branches: Branches): Promise<unknown> => {
    const entries = entriesOf(branches);
    return call(
      "race",
      name,
      groupShape,
      () =>
        checkGroup(
          branch,
          name,
          entries.map(([label]) => label)
        ),
      (id) =>
        runGroup(
          branch,
          id,
          entries.map(([label, fn]) => ({ label, code: branchCode(fn) })),
          { kind: "race", failFast: false, limit: 0 }
        ).pipe(Effect.flatMap((end) => raceResult(branch, id, end)))
    );
  };

  const select = (
    name: string,
    waits: Readonly<Record<string, SelectWait>>
  ): Promise<unknown> => {
    const entries = Object.entries(waits);
    const specs = entries.map(
      ([label, wait]) => [label, selectSpec(branch, label, wait)] as const
    );
    const known = [
      ...specs.flatMap(([, spec]) =>
        Result.isSuccess(spec) ? spec.success.errors : []
      ),
      ...errors,
    ];
    return call(
      "select",
      name,
      stepShape,
      () => {
        const refused = checkSelect(
          branch,
          name,
          entries.map(([label]) => label)
        );
        if (refused !== undefined) {
          return refused;
        }
        for (const [, spec] of specs) {
          if (Result.isFailure(spec)) {
            return spec.failure;
          }
        }
      },
      (id) =>
        Effect.gen(function* () {
          const opened: Array<readonly [string, WaitSpec]> = [];
          for (const [label, spec] of specs) {
            if (Result.isFailure(spec)) {
              return yield* spec.failure;
            }
            opened.push([label, spec.success.spec]);
          }
          const picked = yield* selectStep(branch, id, opened);
          const { schema } = waits[picked.label] as Partial<EventWait<unknown>>;
          if (schema === undefined || picked.value === null) {
            return picked;
          }
          const value = yield* checkResult(
            schema,
            picked.value,
            yield* keyOf(id)
          );
          return { label: picked.label, value };
        }),
      known
    );
  };

  const patched = (patchId: string): Promise<boolean> =>
    call(
      "patched",
      patchId,
      { group: false, counted: false },
      () => undefined,
      () => patchedStep(branch, patchId)
    );

  const defer = (
    name: string,
    cleanup: (info: StepInfo) => unknown
  ): Promise<void> =>
    call(
      "defer",
      name,
      stepShape,
      () =>
        typeof cleanup === "function"
          ? undefined
          : invalidStep(`step.defer("${name}") needs a cleanup function.`),
      (id) =>
        deferStep(branch, id, (info) =>
          codeOf((signal) => cleanup({ ...info, signal }))
        )
    );

  return {
    all,
    defer,
    invoke,
    patched,
    race,
    run,
    select,
    sleep,
    sleepUntil,
    waitForEvent,
  } as Step;
};

/** The code of a workflow written with Promises, as the core runs it. */
const promiseCode =
  <Input, Output>(
    handler: (input: Input, step: Step) => Output | PromiseLike<Output>,
    errors: readonly AnyDeclaredError[]
  ): WorkflowCode =>
  (input, root) =>
    Effect.gen(function* () {
      const context = yield* Effect.context<CoreServices>();
      const step = makeStep(root, context, errors);
      return yield* codeOf(() => handler(input as Input, step));
    });

/**
 * Defines a workflow: a function that calls steps. Strait runs it as many times as the run needs; each time, the
 * steps that are saved return their saved result at once, so the function must call the same steps in the same order
 * for the same journal.
 *
 * @example
 * ```ts
 * import { defineWorkflow } from "@strait/ts";
 *
 * export const welcome = defineWorkflow({ name: "welcome" }, async (input: { userId: string }, step) => {
 *   const user = await step.run("load-user", () => ({ id: input.userId, email: "a@example.com" }));
 *   await step.sleep("wait-a-day", "1d");
 *   await step.run("send-tips", () => `sent to ${user.email}`);
 *   return { sent: true };
 * });
 * ```
 */
export const defineWorkflow = <
  Input,
  Output,
  const Errors extends readonly AnyDeclaredError[] = readonly [],
>(
  options: WorkflowOptions<Errors>,
  handler: (input: Input, step: Step) => Output | PromiseLike<Output>
): WorkflowDefinition<Input, Awaited<Output>, Errors> => {
  if (!validName(options.name)) {
    throw new WorkflowError(
      `The workflow name ${String(JSON.stringify(options.name))} is not valid: a name has 1 to 255 characters and no control characters.`,
      { type: "strait.invalid_step", retry: false }
    );
  }
  const errors = (options.errors ?? []) as Errors;
  for (const error of errors) {
    if (typeof error !== "function" || typeof error.type !== "string") {
      throw new WorkflowError(
        `The errors of the workflow "${options.name}" are classes of defineError.`,
        { type: "strait.invalid_step", retry: false }
      );
    }
  }
  const definition: WorkflowDefinition<Input, Awaited<Output>, Errors> = {
    name: options.name,
    errors,
    handler: handler as (
      input: Input,
      step: Step
    ) => Awaited<Output> | PromiseLike<Awaited<Output>>,
  };
  codes.set(definition, promiseCode(handler, errors));
  return definition;
};

/**
 * The code of a workflow that {@link defineWorkflow} made, as the core runs it.
 *
 * @internal
 */
export const workflowCode = (
  definition: WorkflowDefinition<never, unknown, readonly AnyDeclaredError[]>
): WorkflowCode => {
  const code = codes.get(definition);
  if (code === undefined) {
    throw new WorkflowError("This workflow was not made by defineWorkflow.", {
      type: "strait.invalid_step",
    });
  }
  return code;
};
