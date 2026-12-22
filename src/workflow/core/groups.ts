import { Deferred, Effect, Result } from "effect";
import type { WorkflowFailure } from "../errors";
import { clientError, invalidStep } from "../errors";
import { ErrorType } from "../protocol/errors";
import type { Json } from "../protocol/json";
import type { StepId } from "../protocol/key";
import { escapePath, groupPath, validBranch, validName } from "../protocol/key";
import { Limits } from "../protocol/limits";
import type { Row, StepWrite } from "../protocol/wire";
import type { BranchSlot, CodeFailure, CoreServices, Ending } from "./branch";
import {
  Branch,
  completedFields,
  failedFields,
  jsonOf,
  keyOf,
  runCode,
} from "./branch";
import type { Control } from "./control";
import { aborted, ended, suspend } from "./control";

/** One branch of a group: its label and its code. @internal */
export interface GroupBranch {
  readonly code: (
    branch: Branch
  ) => Effect.Effect<unknown, CodeFailure, CoreServices>;
  readonly label: string;
}

/** How one branch of a group ended, with its value as JSON. @internal */
export interface Settled {
  readonly ending: Ending;
  readonly json: Json | undefined;
  readonly label: string;
}

/**
 * How a group ended: its row was in the journal (its branches did not run), this call saved the row that decides
 * it, the save of that row failed, or every branch ended with no decision.
 *
 * @internal
 */
export type GroupEnd =
  | { readonly _tag: "Saved"; readonly row: Row }
  | { readonly _tag: "Decided"; readonly row: Row }
  | { readonly _tag: "DecideFailed"; readonly error: Control | WorkflowFailure }
  | { readonly _tag: "Settled"; readonly results: readonly Settled[] };

/**
 * The kind of a group, whether its first failure decides it, and how many of its branches may hold a place at once
 * (0: no limit). A branch that waits keeps its place.
 *
 * @internal
 */
export interface GroupOptions {
  readonly failFast: boolean;
  readonly kind: "race" | "all";
  readonly limit: number;
}

/** The check of the concurrency of an all: a whole number of at least 1. @internal */
export const checkConcurrency = (
  concurrency: number | undefined
): WorkflowFailure | undefined => {
  if (
    concurrency !== undefined &&
    !(Number.isSafeInteger(concurrency) && concurrency >= 1)
  ) {
    return invalidStep(
      `The concurrency of a group is ${concurrency}: it is a whole number of at least 1. Leave it out to start every branch at once.`
    );
  }
};

const rank = (control: Control): number =>
  ({ aborted: 1, suspend: 2, halt: 3, ended: 4 })[control.kind];

/** The strongest reason among branches that ended for a reason of the client. @internal */
export const strongestControl = (
  results: readonly Settled[]
): Control | undefined => {
  let strongest: Control | undefined;
  for (const result of results) {
    if (
      result.ending._tag === "Control" &&
      (strongest === undefined || rank(result.ending.control) > rank(strongest))
    ) {
      strongest = result.ending.control;
    }
  }
  return strongest;
};

/** The check of a group before it runs: its name, the number of its branches and their labels. @internal */
export const checkGroup = (
  parent: Branch,
  name: string,
  labels: readonly string[]
): WorkflowFailure | undefined => {
  if (!validName(name)) {
    return invalidStep(
      `The group name "${name}" is not valid: a name has 1 to 255 characters and no control characters.`
    );
  }
  const most = Math.min(parent.state.call.limits.branches, Limits.branchesMax);
  if (labels.length === 0 || labels.length > most) {
    return invalidStep(
      `A group has 1 to ${most} branches, not ${labels.length}.`
    );
  }
  const seen = new Set<string>();
  for (const label of labels) {
    if (!validName(label)) {
      return invalidStep(
        `The label "${label}" of a branch is not valid: a label has 1 to 255 characters and no control characters.`
      );
    }
    if (seen.has(label)) {
      return invalidStep(
        `The label "${label}" is used by two branches of the group "${name}": give each branch its own label.`
      );
    }
    seen.add(label);
  }
};

const isFinal = (row: Row): boolean =>
  row.state === "completed" || row.state === "failed";

/**
 * Runs a group: returns its row when the journal has a final one, and does not enter its branches. Otherwise each
 * branch runs on a fiber of its own, and the group returns when it is decided or every branch ended. The branches
 * that did not decide are told to stop.
 *
 * @internal
 */
export const runGroup = (
  parent: Branch,
  id: StepId,
  branches: readonly GroupBranch[],
  options: GroupOptions
): Effect.Effect<GroupEnd, Control | WorkflowFailure, CoreServices> =>
  Effect.gen(function* () {
    const { state } = parent;
    const row = yield* state.lookup(id, options.kind);
    if (row !== undefined && isFinal(row)) {
      state.markGroupMet(id);
      return { _tag: "Saved", row } as const;
    }
    const prefix = groupPath(id);
    for (const branch of branches) {
      if (!validBranch(prefix + escapePath(branch.label))) {
        return yield* invalidStep(
          `The branch path of "${branch.label}" is longer than ${Limits.branchPathBytes} bytes: nest fewer groups or use shorter names.`
        );
      }
    }
    const group = new GroupRun(parent, id, branches, options);
    return yield* group.run;
  });

class GroupRun {
  private readonly parent: Branch;
  private readonly id: StepId;
  private readonly branches: readonly GroupBranch[];
  private readonly options: GroupOptions;
  private readonly children: Branch[];
  private readonly results: Settled[];
  private readonly ended: boolean[];
  private readonly limit: number;
  private placeWaiters: Array<{
    readonly index: number;
    readonly branch: Branch;
    readonly granted: Deferred.Deferred<void>;
  }> = [];
  private readonly done = Deferred.makeUnsafe<void>();
  private remaining: number;
  private resumed: boolean;
  private decider: number;
  private decided: Result.Result<Row, Control | WorkflowFailure> | undefined;

  constructor(
    parent: Branch,
    id: StepId,
    branches: readonly GroupBranch[],
    options: GroupOptions
  ) {
    this.resumed = false;
    this.decider = -1;
    this.parent = parent;
    this.id = id;
    this.branches = branches;
    this.options = options;
    this.limit =
      options.limit > 0 && options.limit < branches.length ? options.limit : 0;
    const prefix = groupPath(id);
    this.children = branches.map((branch, index) => {
      const slots: BranchSlot[] = [...parent.slots];
      if (this.limit > 0) {
        slots.push({ take: (child) => this.takePlace(index, child) });
      }
      return new Branch(
        parent.state,
        parent.saver,
        prefix + escapePath(branch.label),
        slots,
        parent
      );
    });
    this.results = branches.map((branch) => ({
      label: branch.label,
      ending: { _tag: "Control", control: aborted },
      json: undefined,
    }));
    this.ended = branches.map(() => false);
    this.remaining = branches.length;
  }

  get run(): Effect.Effect<GroupEnd, Control, CoreServices> {
    const group = this;
    const { state } = this.parent;
    return Effect.gen(function* () {
      // The branches start working before the parent stops, so the count of working branches never passes 0.
      for (const child of group.children) {
        state.setWorking(child);
      }
      state.setIdle(group.parent);
      for (const [index, child] of group.children.entries()) {
        yield* state.fork(group.runBranch(index, child));
      }
      const woke = yield* Effect.raceFirst(
        Deferred.await(group.done).pipe(Effect.as("done" as const)),
        Deferred.await(state.endSignal).pipe(Effect.as("ended" as const))
      );
      if (woke === "ended") {
        return yield* ended;
      }
      if (group.decided !== undefined) {
        return Result.isSuccess(group.decided)
          ? ({ _tag: "Decided", row: group.decided.success } as const)
          : ({ _tag: "DecideFailed", error: group.decided.failure } as const);
      }
      return { _tag: "Settled", results: group.results } as const;
    });
  }

  private runBranch(
    index: number,
    child: Branch
  ): Effect.Effect<void, never, CoreServices> {
    const group = this;
    const branch = this.branches[index] as GroupBranch;
    return Effect.gen(function* () {
      let ending = yield* runCode(child, branch.code(child));
      let json: Json | undefined;
      if (ending._tag === "Value") {
        const value = yield* jsonOf(
          "The value of the branch",
          ending.value
        ).pipe(Effect.result);
        if (Result.isSuccess(value)) {
          json = value.success;
        } else {
          ending = { _tag: "Error", error: value.failure };
        }
      }
      group.results[index] = { label: branch.label, ending, json };
      const decides =
        ending._tag !== "Control" &&
        group.decider < 0 &&
        (group.options.kind === "race" ||
          (group.options.failFast && ending._tag === "Error"));
      if (decides) {
        group.decider = index;
        group.decided = yield* group
          .saveDecision(child, branch.label, ending, json)
          .pipe(Effect.result);
        group.stopOthers(index);
      }
      group.branchEnd(index, child);
    }).pipe(
      Effect.onInterrupt(() => Effect.sync(() => group.branchEnd(index, child)))
    );
  }

  /** Saves the row that decides the group. The client goes on with the saved row. */
  private saveDecision(
    child: Branch,
    label: string,
    ending: Ending,
    json: Json | undefined
  ): Effect.Effect<Row, Control | WorkflowFailure, CoreServices> {
    const group = this;
    const { state } = this.parent;
    return Effect.gen(function* () {
      yield* state.passGate(child, {
        id: group.id,
        type: group.options.kind,
      });
      const base = {
        ...(group.id.branch === "" ? {} : { branch: group.id.branch }),
        name: group.id.name,
        ...(group.id.counter === 0 ? {} : { counter: group.id.counter }),
        type: group.options.kind,
        decided_by: label,
      };
      const fields =
        ending._tag === "Value"
          ? yield* completedFields(state, json)
          : yield* failedFields(
              ending._tag === "Error" ? ending.error : ending
            );
      const write: StepWrite = { ...base, ...fields };
      return yield* child.saver.save(write);
    });
  }

  /** Tells every branch but the decider to stop. */
  private stopOthers(decider: number): void {
    for (const [index, child] of this.children.entries()) {
      if (index !== decider && !this.ended[index]) {
        child.aborted = true;
        Deferred.doneUnsafe(child.stop, Effect.succeed(aborted));
      }
    }
  }

  /** Whether fewer than the limit of branches before this one have not ended. */
  private hasPlace(index: number): boolean {
    let ahead = 0;
    for (const done of this.ended.slice(0, index)) {
      if (!done) {
        ahead += 1;
      }
    }
    return ahead < this.limit;
  }

  /** Gets the place of the branch before its new work: the places go to the first branches that have not ended. */
  private takePlace(
    index: number,
    branch: Branch
  ): Effect.Effect<void, Control> {
    if (this.hasPlace(index)) {
      return Effect.void;
    }
    const granted = Deferred.makeUnsafe<void>();
    this.placeWaiters.push({ index, branch, granted });
    return this.parent.state.waitPlace(branch, granted);
  }

  /** Wakes the branches that have a place now. They work from here, so the count of working branches never passes 0. */
  private grant(): void {
    const { state } = this.parent;
    if (state.quiet) {
      return;
    }
    const waiting: typeof this.placeWaiters = [];
    const granted: typeof this.placeWaiters = [];
    for (const waiter of this.placeWaiters) {
      if (this.hasPlace(waiter.index)) {
        state.setWorking(waiter.branch);
        granted.push(waiter);
      } else {
        waiting.push(waiter);
      }
    }
    this.placeWaiters = waiting;
    // Every granted branch works before any wakes: a woken fiber may run at once, up to its next wait.
    for (const waiter of granted) {
      Deferred.doneUnsafe(waiter.granted, Effect.void);
    }
  }

  /** Hands the work back to the parent when the group is decided or done. */
  private branchEnd(index: number, child: Branch): void {
    if (this.ended[index]) {
      return;
    }
    this.ended[index] = true;
    child.ended = true;
    if (this.limit > 0) {
      this.grant();
    }
    this.remaining -= 1;
    const { state } = this.parent;
    if (!this.resumed && (this.decider === index || this.remaining === 0)) {
      this.resumed = true;
      state.setWorking(this.parent);
      state.setIdle(child);
      Deferred.doneUnsafe(this.done, Effect.void);
      return;
    }
    state.setIdle(child);
  }
}

/** The label and value of a race, as the code sees them. @internal */
export const raceResult = (
  parent: Branch,
  id: StepId,
  end: GroupEnd
): Effect.Effect<
  { readonly label: string; readonly value: unknown },
  Control | WorkflowFailure,
  CoreServices
> =>
  Effect.gen(function* () {
    if (end._tag === "DecideFailed") {
      return yield* end.error;
    }
    if (end._tag === "Settled") {
      return yield* strongestControl(end.results) ?? suspend;
    }
    const { row } = end;
    const key = yield* keyOf(id);
    const value = yield* parent.state.rowResult(row, key);
    return { label: row.decided_by ?? "", value };
  });

/**
 * How each branch of an all ended, in item order. A row decides the all only with fail fast: then its error is the
 * error of the all, with the key of the all.
 *
 * @internal
 */
export const allResult = (
  parent: Branch,
  id: StepId,
  end: GroupEnd
): Effect.Effect<readonly Settled[], Control | WorkflowFailure, CoreServices> =>
  Effect.gen(function* () {
    if (end._tag === "DecideFailed") {
      return yield* end.error;
    }
    if (end._tag === "Settled") {
      const control = strongestControl(end.results);
      if (control !== undefined) {
        return yield* control;
      }
      return end.results;
    }
    const key = yield* keyOf(id);
    yield* parent.state.rowResult(end.row, key);
    return yield* clientError(
      ErrorType.protocolError,
      `The row of the all "${id.name}" is ${end.row.state}: an all is saved only when a branch failed.`
    );
  });
