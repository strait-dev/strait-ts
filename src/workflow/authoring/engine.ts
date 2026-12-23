/**
 * The step engine: every step of the step API as an effect, the same for both API flavors. A flavor turns the
 * functions of the customer into effects (`StepCode`, `BranchCode`) and the effects of the engine into what its code
 * gets: Promises for `@strait/ts`, effects for `@strait/ts/effect`. So both flavors save the same rows and see the
 * same results and errors, by construction.
 *
 * An effect of the engine fails with what the code must see: a {@link WorkflowError} (a declared error as its
 * class), or the value a branch of a group failed with. When the branch must stop, the effect never ends: the branch
 * is left where it is, as the core wants.
 *
 * @module
 */

import { DateTime, Deferred, Effect, Option, Result } from "effect";
import type { SchemaInput } from "../../job/schema";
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
import type { OutputCheck } from "../ports/child-outputs";
import { ChildOutputs } from "../ports/child-outputs";
import type { Json } from "../protocol/json";
import { toJson } from "../protocol/json";
import type { StepId } from "../protocol/key";
import { validName } from "../protocol/key";
import type { Thrown } from "../thrown";
import { isThrown } from "../thrown";
import type { AnyDeclaredError } from "./declared";
import { errorForCode, failureOf } from "./declared";
import { durationMs } from "./duration";
import {
  checkChildOutput,
  checkInput,
  checkOutput,
  checkPayload,
  checkResult,
  isSchemaInput,
  outputCheck,
  resultToSave,
} from "./schema";
import type {
  AllOptions,
  AnyWorkflow,
  Duration,
  EventWait,
  InvokeOptions,
  StepRetryPolicy,
} from "./types";
import { WorkflowError } from "./workflow-error";

/** The code of one branch of a group, made by a flavor from the function of the branch. @internal */
export type BranchCode = (
  child: Branch
) => Effect.Effect<unknown, WorkflowFailure | Thrown, CoreServices>;

/** The branches of a group: their labels and codes, and whether they came as a list. @internal */
export interface LabeledBranches {
  readonly entries: ReadonlyArray<readonly [string, BranchCode]>;
  readonly list: boolean;
}

/** A wait of a select, as both flavors take it. @internal */
export type AnySelectWait =
  | { readonly sleep: Duration }
  | { readonly until: unknown }
  | EventWait<unknown>
  | ({ readonly invoke: unknown; readonly input: unknown } & InvokeOptions);

/** The options of a run step in the engine. @internal */
export interface EngineRunOptions {
  readonly retry?: StepRetryPolicy | undefined;
  readonly schema?: SchemaInput<unknown> | undefined;
}

/** The value of a race or a select. @internal */
export interface Picked {
  readonly label: string;
  readonly value: unknown;
}

/**
 * What an effect of the engine fails with: the error of a step as the code sees it, or, wrapped, the value a branch
 * of a group failed with.
 *
 * @internal
 */
export type EngineError = WorkflowError | Thrown;

/** Every step of the step API, as effects. @internal */
export interface Engine {
  readonly all: (
    name: string,
    branches: LabeledBranches,
    options: AllOptions | undefined
  ) => Effect.Effect<unknown, EngineError, CoreServices>;
  readonly defer: (
    name: string,
    code: StepCode | undefined
  ) => Effect.Effect<void, EngineError, CoreServices>;
  readonly invoke: (
    name: string,
    target: unknown,
    input: unknown,
    options: InvokeOptions | undefined
  ) => Effect.Effect<unknown, EngineError, CoreServices>;
  readonly patched: (
    id: string
  ) => Effect.Effect<boolean, EngineError, CoreServices>;
  readonly race: (
    name: string,
    branches: LabeledBranches
  ) => Effect.Effect<Picked, EngineError, CoreServices>;
  readonly run: (
    name: string,
    code: StepCode | undefined,
    options: EngineRunOptions | undefined
  ) => Effect.Effect<unknown, EngineError, CoreServices>;
  readonly select: (
    name: string,
    waits: Readonly<Record<string, AnySelectWait>>
  ) => Effect.Effect<Picked, EngineError, CoreServices>;
  readonly sleep: (
    name: string,
    duration: Duration
  ) => Effect.Effect<void, EngineError, CoreServices>;
  readonly sleepUntil: (
    name: string,
    time: unknown
  ) => Effect.Effect<void, EngineError, CoreServices>;
  readonly waitForEvent: (
    name: string,
    wait: EventWait<unknown>
  ) => Effect.Effect<unknown, EngineError, CoreServices>;
}

const codes = new WeakMap<object, WorkflowCode>();

/** What `registerCode` reads of a workflow: its name and its schemas. */
interface CheckedWorkflow {
  readonly input?: SchemaInput<unknown> | undefined;
  readonly name: string;
  readonly output?: SchemaInput<unknown> | undefined;
}

/**
 * The code with the schemas of the workflow around it: the input is checked at the start of each call, before any
 * step, and the code gets what the schema gives; the value the code returns is checked, and encoded by an Effect
 * Schema, before the run completes.
 */
const checkedCode = (
  workflow: CheckedWorkflow,
  code: WorkflowCode
): WorkflowCode => {
  const { input: inputSchema, name, output: outputSchema } = workflow;
  if (inputSchema === undefined && outputSchema === undefined) {
    return code;
  }
  return (input, root) =>
    Effect.gen(function* () {
      const checked =
        inputSchema === undefined
          ? input
          : yield* checkInput(inputSchema, input, name);
      const output = yield* code(checked, root);
      return outputSchema === undefined
        ? output
        : yield* checkOutput(outputSchema, output, name);
    });
};

/**
 * Keeps the code of a workflow that a flavor defined, with the checks of its schemas, so that the intakes can run it
 * and `step.invoke` knows it is a workflow.
 *
 * @internal
 */
export const registerCode = (
  definition: CheckedWorkflow,
  code: WorkflowCode
): void => {
  codes.set(definition, checkedCode(definition, code));
};

/**
 * The code of a workflow that `defineWorkflow` of either flavor made, as the core runs it.
 *
 * @internal
 */
export const workflowCode = (definition: object): WorkflowCode => {
  const code = codes.get(definition);
  if (code === undefined) {
    throw new WorkflowError("This workflow was not made by defineWorkflow.", {
      type: "strait.invalid_step",
    });
  }
  return code;
};

/** Throws the mistake when a schema of a workflow is given and is not a schema. */
const checkSchema = (name: unknown, side: string, schema: unknown): void => {
  if (schema !== undefined && !isSchemaInput(schema)) {
    throw new WorkflowError(
      `The ${side} schema of the workflow "${String(name)}" is not a schema: give an Effect Schema or a Standard Schema (Zod, Valibot, ArkType, ...).`,
      { type: "strait.invalid_step", retry: false }
    );
  }
};

/**
 * Checks the name, the schemas and the errors of a workflow, as both flavors of `defineWorkflow` do. It throws the
 * mistake.
 *
 * @internal
 */
export const checkDefinition = (options: {
  readonly errors?: unknown;
  readonly input?: unknown;
  readonly name: unknown;
  readonly output?: unknown;
}): readonly AnyDeclaredError[] => {
  const { name } = options;
  if (!validName(name)) {
    throw new WorkflowError(
      `The workflow name "${String(name)}" is not valid: a name has 1 to 255 characters and no control characters.`,
      { type: "strait.invalid_step", retry: false }
    );
  }
  checkSchema(name, "input", options.input);
  checkSchema(name, "output", options.output);
  const list = options.errors ?? [];
  if (
    !Array.isArray(list) ||
    list.some(
      (error: unknown) =>
        typeof error !== "function" ||
        typeof (error as { readonly type?: unknown }).type !== "string"
    )
  ) {
    throw new WorkflowError(
      `The errors of the workflow "${String(name)}" are classes of defineError.`,
      { type: "strait.invalid_step", retry: false }
    );
  }
  return list as readonly AnyDeclaredError[];
};

/**
 * What a value that the customer code threw or failed with is to the core: a declared error with its type and data, a
 * workflow error as it was, or any other value as it is.
 *
 * @internal
 */
export const asCodeFailure = (
  thrown: unknown
): Effect.Effect<never, WorkflowFailure | Thrown> =>
  failureOf(thrown).pipe(Effect.flatMap(Effect.fail));

/** A failure of a branch of a group, as the core keeps it, as the error of the code. */
const failWith = (
  error: unknown
): Effect.Effect<never, WorkflowFailure | Thrown> =>
  isWorkflowFailure(error) || isThrown(error)
    ? Effect.fail(error)
    : asCodeFailure(error);

/** A time of the protocol: RFC 3339 in UTC with milliseconds. */
const timeOf = (
  time: unknown,
  what: string
): Result.Result<string, WorkflowFailure> => {
  const parsed =
    typeof time === "string" || time instanceof Date
      ? DateTime.make(time)
      : Option.none();
  if (Option.isNone(parsed)) {
    return Result.fail(
      invalidStep(
        `${what} is "${String(time)}": give a Date or a time of RFC 3339, such as 2026-01-01T00:00:00.000Z.`
      )
    );
  }
  return Result.succeed(DateTime.formatIso(parsed.value));
};

/** The milliseconds of the timeout of a wait, or none. */
const timeoutOf = (
  timeout: Duration | undefined,
  what: string
): Result.Result<number | undefined, WorkflowFailure> => {
  if (timeout === undefined) {
    return Result.succeed(undefined);
  }
  const ms = durationMs(timeout, `The timeout of ${what}`);
  if (Result.isFailure(ms)) {
    return Result.fail(ms.failure);
  }
  const refused = checkTimeout(ms.success, what);
  return refused === undefined
    ? Result.succeed(ms.success)
    : Result.fail(refused);
};

/**
 * A value of an `eq` or `ne` condition as Strait reads it: text. A number is its text, which Strait compares by value;
 * `null` is the text Strait gives a field that is null or absent.
 */
const conditionText = (value: unknown): unknown => {
  if (value === null) {
    return "<nil>";
  }
  return typeof value === "number" || typeof value === "boolean"
    ? String(value)
    : value;
};

/** The conditions of `eq` or `ne` with their values as text, or the value as it was when it is not a list. */
const conditionsText = (conditions: unknown): unknown =>
  Array.isArray(conditions)
    ? conditions.map((condition: unknown) =>
        Array.isArray(condition) && condition.length === 2
          ? [condition[0], conditionText(condition[1])]
          : condition
      )
    : conditions;

/** The filter of an event wait as JSON, with each value as the text Strait compares. */
const filterOf = (
  wait: EventWait<unknown>
): Result.Result<
  Readonly<Record<string, Json>> | undefined,
  WorkflowFailure
> => {
  if (wait.filter === undefined) {
    return Result.succeed(undefined);
  }
  const { eq, ne, ...rest } = wait.filter as Record<string, unknown>;
  const json = toJson({
    ...rest,
    ...(eq === undefined ? {} : { eq: conditionsText(eq) }),
    ...(ne === undefined ? {} : { ne: conditionsText(ne) }),
  });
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
  if (typeof wait !== "object" || wait === null) {
    return Result.fail(
      invalidStep("A wait for an event is an object with the event key.")
    );
  }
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

/** A child that an invoke waits for: its slug, and the check of its output when it has an output schema. */
interface Child {
  readonly check: OutputCheck | undefined;
  readonly slug: string;
}

/** What an invoke starts, the errors its child declares, and the check of its output. */
const targetOf = (
  target: unknown
): Result.Result<
  {
    readonly ref: InvokeTargetRef;
    readonly errors: readonly AnyDeclaredError[];
    readonly child: Child;
  },
  WorkflowFailure
> => {
  const value = (
    typeof target === "object" && target !== null ? target : {}
  ) as Partial<{
    readonly name: unknown;
    readonly slug: unknown;
    readonly errors: unknown;
    readonly output: unknown;
  }>;
  const { output } = value;
  const childOf = (kind: "job" | "workflow", slug: string): Child => ({
    slug,
    check: isSchemaInput(output) ? outputCheck(kind, output) : undefined,
  });
  const errors = Array.isArray(value.errors)
    ? (value.errors as readonly AnyDeclaredError[])
    : [];
  if (codes.has(value) && typeof value.name === "string") {
    return Result.succeed({
      ref: { kind: "workflow", slug: value.name },
      errors,
      child: childOf("workflow", value.name),
    });
  }
  if (typeof value.slug === "string") {
    return Result.succeed({
      ref: { kind: "job", slug: value.slug },
      errors,
      child: childOf("job", value.slug),
    });
  }
  return Result.fail(
    invalidStep(
      "The target of an invoke is a workflow of defineWorkflow, or a job with a slug and a run function."
    )
  );
};

/** A wait that was checked, with the errors its child declares and the child, when it waits for one. */
interface CheckedWait {
  readonly child?: Child;
  readonly errors: readonly AnyDeclaredError[];
  readonly spec: WaitSpec;
}

/** The wait of a child run, checked. */
const invokeSpec = (
  branch: Branch,
  target: unknown,
  input: unknown,
  options: InvokeOptions | undefined
): Result.Result<CheckedWait, WorkflowFailure> => {
  const resolved = targetOf(target);
  if (Result.isFailure(resolved)) {
    return Result.fail(resolved.failure);
  }
  const { child, ref, errors } = resolved.success;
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
  return Result.map(spec, (wait) => ({ spec: wait, errors, child }));
};

/** The wait of a select, checked. */
const selectSpec = (
  branch: Branch,
  label: string,
  wait: AnySelectWait
): Result.Result<CheckedWait, WorkflowFailure> => {
  const what = `The wait "${label}"`;
  const none: readonly AnyDeclaredError[] = [];
  if (typeof wait !== "object" || wait === null) {
    return Result.fail(
      invalidStep(
        `${what} of a select is not a wait: give { sleep }, { until }, { event } or { invoke, input }.`
      )
    );
  }
  if ("sleep" in wait) {
    return Result.map(
      durationMs(wait.sleep, `The duration of ${label}`),
      (ms) => ({ spec: sleepWait(ms), errors: none })
    );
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

/**
 * The labels of branches: the indexes `"0"`, `"1"`, ... of a list, or the keys of an object.
 *
 * @internal
 */
export const labeled = <F>(
  branches: readonly F[] | Readonly<Record<string, F>>,
  code: (fn: F) => BranchCode
): LabeledBranches =>
  Array.isArray(branches)
    ? {
        list: true,
        entries: (branches as readonly F[]).map(
          (fn, index) => [String(index), code(fn)] as const
        ),
      }
    : {
        list: false,
        entries: Object.entries(branches as Readonly<Record<string, F>>).map(
          ([label, fn]) => [label, code(fn)] as const
        ),
      };

/** The values of an all, as a list for a list of branches and as an object for an object. */
const valuesOf = (list: boolean, results: readonly Settled[]): unknown =>
  list
    ? results.map((result) => result.json)
    : Object.fromEntries(results.map((result) => [result.label, result.json]));

/** Says how the output of a child is checked, to who wants to know. */
const sayChild = (
  id: StepId,
  label: string | undefined,
  child: Child | undefined
): Effect.Effect<void> =>
  child?.check === undefined
    ? Effect.void
    : Effect.map(ChildOutputs, (outputs) =>
        outputs.awaited(id, label, child.check as OutputCheck)
      );

/** The output of a child as its parent gets it, checked when the child has an output schema. */
const childOutput = (
  child: Child | undefined,
  output: unknown,
  wait: string,
  id: StepId
): Effect.Effect<unknown, WorkflowFailure, CoreServices> =>
  child?.check === undefined
    ? Effect.succeed(output)
    : Effect.gen(function* () {
        return yield* checkChildOutput(
          child.check as OutputCheck,
          output,
          wait,
          child.slug,
          yield* keyOf(id)
        );
      });

/** The value of the wait that decided a select, checked with the schema of its event or of its child. */
const checkPicked = (
  picked: Picked,
  wait: Partial<EventWait<unknown>>,
  child: Child | undefined,
  where: string,
  id: StepId
): Effect.Effect<unknown, WorkflowFailure, CoreServices> => {
  if (child !== undefined) {
    return childOutput(child, picked.value, where, id);
  }
  const { schema } = wait;
  return schema === undefined || picked.value === null
    ? Effect.succeed(picked.value)
    : Effect.flatMap(keyOf(id), (key) =>
        checkPayload(schema, picked.value, where, key)
      );
};

const stepShape = { group: false, counted: true } as const;
const groupShape = { group: true, counted: true } as const;

/**
 * The engine of one branch: every step as an effect. `errors` are the declared errors of the workflow, which its steps
 * get back as their classes.
 *
 * @internal
 */
export const makeEngine = (
  branch: Branch,
  errors: readonly AnyDeclaredError[]
): Engine => {
  /** The error the code sees for a failure of the core, or the branch stops. */
  const forCode = <A>(
    effect: Effect.Effect<A, WorkflowFailure | Thrown | Control, CoreServices>,
    known: readonly AnyDeclaredError[]
  ): Effect.Effect<A, EngineError, CoreServices> =>
    effect.pipe(
      Effect.catch(
        (
          error: WorkflowFailure | Thrown | Control
        ): Effect.Effect<never, EngineError> => {
          if (isControl(error)) {
            return branch.unwind(error);
          }
          if (isThrown(error)) {
            return Effect.fail(error);
          }
          return errorForCode(error, known).pipe(Effect.flatMap(Effect.fail));
        }
      )
    );

  /**
   * One step of the code: the checks, the counter, then the work, while the branch is busy with it. The checks and
   * the counter happen when the effect starts. A step whose key does not use a counter, as `patched`, gets the id with
   * counter 0 and takes no counter.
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
  ): Effect.Effect<A, EngineError, CoreServices> =>
    Effect.suspend(() => {
      if (branch.stopped) {
        return Effect.never;
      }
      const mistake =
        branch.refuse(kind, name) ?? branch.clash(kind, name, shape.counted);
      const refused = mistake === undefined ? check() : invalidStep(mistake);
      if (refused !== undefined) {
        return forCode(Effect.fail(refused), known);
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
      return forCode(
        Effect.raceFirst(work(id), stopped).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              if (shape.group) {
                branch.openGroup = undefined;
              } else {
                branch.busy = undefined;
              }
              // A step nobody awaited may outlive the code of its branch: the branch does not work after it.
              if (branch.ended) {
                branch.state.setIdle(branch);
              }
            })
          )
        ),
        known
      );
    });

  const run: Engine["run"] = (name, code, options) =>
    call(
      "run",
      name,
      stepShape,
      () =>
        code === undefined
          ? invalidStep(`step.run("${name}") needs a function to run.`)
          : undefined,
      (id) =>
        Effect.gen(function* () {
          const schema = options?.schema;
          const checked: StepCode = (info) =>
            schema === undefined
              ? (code as StepCode)(info)
              : (code as StepCode)(info).pipe(
                  Effect.flatMap((result) => resultToSave(schema, result))
                );
          const row = yield* runStep(branch, id, "run", checked, {
            retry: options?.retry,
          });
          const value = yield* resultOf(branch, id, row);
          if (schema === undefined) {
            return value;
          }
          const key = yield* keyOf(id);
          return yield* checkResult(schema, value, name, key);
        })
    );

  const sleep: Engine["sleep"] = (name, duration) => {
    const ms = durationMs(duration, `The duration of the sleep "${name}"`);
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

  const sleepUntil: Engine["sleepUntil"] = (name, time) => {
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

  const waitForEvent: Engine["waitForEvent"] = (name, wait) => {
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
          const key = yield* keyOf(id);
          return yield* checkPayload(
            wait.schema,
            value,
            `step.waitForEvent("${name}")`,
            key
          );
        })
    );
  };

  const invoke: Engine["invoke"] = (name, target, input, options) => {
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
        Effect.gen(function* () {
          if (Result.isFailure(spec)) {
            return yield* spec.failure;
          }
          const { child } = spec.success;
          yield* sayChild(id, undefined, child);
          const output = yield* waitStep(branch, id, spec.success.spec);
          return yield* childOutput(
            child,
            output,
            `step.invoke("${name}")`,
            id
          );
        }),
      known
    );
  };

  const all: Engine["all"] = (name, branches, options) =>
    call(
      "all",
      name,
      groupShape,
      () =>
        checkConcurrency(options?.concurrency) ??
        (branches.entries.length === 0
          ? undefined
          : checkGroup(
              branch,
              name,
              branches.entries.map(([label]) => label)
            )),
      (id) =>
        Effect.gen(function* () {
          if (branches.entries.length === 0) {
            return valuesOf(branches.list, []);
          }
          const end = yield* runGroup(
            branch,
            id,
            branches.entries.map(([label, code]) => ({ label, code })),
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
          return valuesOf(branches.list, results);
        })
    );

  const race: Engine["race"] = (name, branches) =>
    call(
      "race",
      name,
      groupShape,
      () =>
        checkGroup(
          branch,
          name,
          branches.entries.map(([label]) => label)
        ),
      (id) =>
        runGroup(
          branch,
          id,
          branches.entries.map(([label, code]) => ({ label, code })),
          { kind: "race", failFast: false, limit: 0 }
        ).pipe(Effect.flatMap((end) => raceResult(branch, id, end)))
    );

  const select: Engine["select"] = (name, waits) => {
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
            yield* sayChild(id, label, spec.success.child);
          }
          const picked = yield* selectStep(branch, id, opened);
          const chosen = specs.find(([label]) => label === picked.label)?.[1];
          return {
            label: picked.label,
            value: yield* checkPicked(
              picked,
              waits[picked.label] as Partial<EventWait<unknown>>,
              chosen !== undefined && Result.isSuccess(chosen)
                ? chosen.success.child
                : undefined,
              `the wait "${picked.label}" of step.select("${name}")`,
              id
            ),
          };
        }),
      known
    );
  };

  const patched: Engine["patched"] = (patchId) =>
    call(
      "patched",
      patchId,
      { group: false, counted: false },
      () => undefined,
      () => patchedStep(branch, patchId)
    );

  const defer: Engine["defer"] = (name, code) =>
    call(
      "defer",
      name,
      stepShape,
      () =>
        code === undefined
          ? invalidStep(`step.defer("${name}") needs a cleanup function.`)
          : undefined,
      (id) => deferStep(branch, id, code as StepCode)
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
  };
};

/**
 * The code of each workflow by name, or the name that two workflows share.
 *
 * @internal
 */
export const workflowsByName = (
  workflows: readonly AnyWorkflow[]
): Result.Result<ReadonlyMap<string, WorkflowCode>, string> => {
  const byName = new Map<string, WorkflowCode>();
  for (const workflow of workflows) {
    if (byName.has(workflow.name)) {
      return Result.fail(workflow.name);
    }
    byName.set(workflow.name, workflowCode(workflow));
  }
  return Result.succeed(byName);
};
