import type { Fiber } from "effect";
import { Clock, Deferred, Effect } from "effect";
import { Digest } from "effect/crypto";
import { Hex } from "effect/encoding";
import type { WorkflowFailure } from "../errors";
import { clientError, errorFromBody, SdkErrorType } from "../errors";
import type { LinkError } from "../ports/link-error";
import type { StepsQuery } from "../ports/run-link";
import { RunLink } from "../ports/run-link";
import { ValueStore } from "../ports/value-store";
import { ErrorType } from "../protocol/errors";
import type { Json } from "../protocol/json";
import { jsonSize, jsonText, parseJson } from "../protocol/json";
import type { StepId } from "../protocol/key";
import { groupPath, idString, stepKey, utf8Bytes } from "../protocol/key";
import { Limits, PROTOCOL_VERSION } from "../protocol/limits";
import type { Call, Outcome, Row, ValueRef } from "../protocol/wire";
import type { StepCode } from "./branch";
import type { Control } from "./control";
import { aborted, ended, halt, suspend } from "./control";

/** The services one call needs. @internal */
export type CallServices = RunLink | ValueStore | Digest.Digest;

/** Why a sleeping branch woke. @internal */
export type Wake =
  | { readonly _tag: "Row"; readonly row: Row }
  | { readonly _tag: "Open" }
  | { readonly _tag: "Quiet" }
  | { readonly _tag: "Ended" };

/** A branch as the call state sees it: whether it runs code. @internal */
export interface Worker {
  working: boolean;
}

/**
 * One use of a step by the code of a branch, from its call to its end. `awaited` is whether the code asked for its
 * result, as far as the API flavor can see.
 *
 * @internal
 */
export interface StepUse {
  awaited: boolean;
  readonly branch: { readonly canceled: boolean };
  readonly kind: string;
  readonly name: string;
  state: "running" | "worked" | "failed";
}

/** A new step that waits for the check before new work. @internal */
export interface NewStep {
  readonly id: StepId;
  readonly type: string;
}

interface Sleeper {
  readonly branch: Worker;
  readonly id: string | undefined;
  readonly signal: Deferred.Deferred<Wake>;
}

interface GateWaiter extends Sleeper {
  readonly step: NewStep;
}

/** The id of a row. @internal */
export const rowId = (row: {
  readonly branch?: string;
  readonly name: string;
  readonly counter?: number;
}): StepId => ({
  branch: row.branch ?? "",
  name: row.name,
  counter: row.counter ?? 0,
});

const isFinal = (row: Row): boolean =>
  row.state === "completed" || row.state === "failed";

/** How many steps a message names. */
const NAMED_STEPS = 3;
/** The most code points of a name in a list of a message, so the message stays within its limit. */
const NAMED_CHARACTERS = 60;

const cutName = (name: string): string => {
  const points = [...name];
  return points.length > NAMED_CHARACTERS
    ? `${points.slice(0, NAMED_CHARACTERS).join("")}...`
    : name;
};

/** The first few texts of a list, and how many more there are. */
const firstFew = (texts: readonly string[]): string => {
  const more = texts.length - NAMED_STEPS;
  const named = texts.slice(0, NAMED_STEPS).join(", ");
  return more > 0 ? `${named} and ${more} more` : named;
};

/** A step as a message names it: its name, its number when the name repeats, and its branch. */
const placeText = (id: StepId): string => {
  const number =
    id.counter === 0 ? "" : ` (number ${id.counter + 1} of that name)`;
  const branch =
    id.branch === "" ? "" : ` in the branch "${cutName(id.branch)}"`;
  return `"${cutName(id.name)}"${number}${branch}`;
};

/** A step as a list of a message names it, after its type. */
const stepText = ({ id, type }: NewStep): string => `${type} ${placeText(id)}`;

/** The fix of a run whose code no longer meets its saved steps. */
const CODE_CHANGED_FIX =
  "Read clocks and random values inside step.run, and put a change of the steps behind step.patched.";

/** A cleanup that the code registered: the key of its defer row, its order, and its code. @internal */
export interface Deferral {
  readonly code: StepCode;
  readonly id: StepId;
  readonly order: number;
}

/**
 * How the code no longer fits the journal: a saved step has another type in the code, or the code met other steps than
 * the saved ones.
 *
 * @internal
 */
export type CodeMismatch =
  | { readonly row: Row; readonly type: string }
  | {
      /** The new steps the code met in place of the saved ones. */
      readonly instead: readonly { readonly step: NewStep }[];
      readonly unmet: readonly NewStep[];
    };

/** A JSON value kept inline, or a reference to it in object storage. @internal */
export type Stored =
  | { readonly _tag: "None" }
  | { readonly _tag: "Inline"; readonly value: Json }
  | { readonly _tag: "Ref"; readonly ref: ValueRef };

/**
 * One call of a workflow run: its journal, the check before new work, the branches that work, and the waits. Every
 * change of state happens in one synchronous section, so two fibers never see half of a change.
 *
 * @internal
 */
export class CallState {
  readonly call: Call;
  readonly received: number;
  readonly budgetEnd: number;
  readonly timeoutEnd: number;
  cleanupRun: boolean;

  readonly rows = new Map<string, Row>();
  readonly retryAt = new Map<string, number>();
  readonly values = new Map<string, string>();

  journalSize: number;
  readonly met = new Set<string>();
  decided: boolean;
  /** Why the call ended with `code_changed`, when the core found it. */
  declare mismatch?: CodeMismatch;
  private gateWaiters: GateWaiter[] = [];
  working: number;
  quiet: boolean;
  readonly blocked = new Map<string, { readonly id: StepId; count: number }>();
  private readonly sleepers = new Set<Sleeper>();
  halted: boolean;
  pause: boolean;
  end: Outcome | undefined;
  /** Done when the call has its outcome. */
  readonly endSignal: Deferred.Deferred<void> = Deferred.makeUnsafe<void>();
  private readonly onEnd: Array<() => void> = [];
  readonly fibers = new Set<Fiber.Fiber<unknown, unknown>>();
  /** The cleanups the code registered, in the order it met them. */
  readonly defers: Deferral[] = [];
  /** The steps the code called and is not known to have waited for. */
  private readonly uses = new Set<StepUse>();
  /** The steps nobody awaited, once the code returned: no new work starts then, and the run fails. */
  notAwaited: readonly string[] = [];

  seen: number;

  constructor(call: Call, received: number) {
    this.cleanupRun = false;
    this.journalSize = 0;
    this.decided = false;
    this.working = 0;
    this.quiet = false;
    this.halted = false;
    this.pause = false;
    this.call = call;
    this.received = received;
    this.budgetEnd = received + call.budget_ms;
    this.timeoutEnd = received + call.timeout_ms;
    this.seen = call.seen ?? 0;
  }

  /** The idempotency key that customer code gets for a step. */
  readonly idempotencyKey = (key: string): string =>
    `${this.call.idempotency_key}_${key}`;

  // The journal.

  /** Adds a row: a final row replaces one that is not, never the other way. `at` is when it came. */
  mergeRow(row: Row, at: number): Row {
    const key = idString(rowId(row));
    const old = this.rows.get(key);
    if (old !== undefined && isFinal(old) && !isFinal(row)) {
      return old;
    }
    this.rows.set(key, row);
    if (row.retry_in_ms !== undefined) {
      this.retryAt.set(key, at + row.retry_in_ms);
    }
    return row;
  }

  /** Reads the rows of a journal and its further pages, before the function starts. */
  readonly loadJournal = (
    rows: readonly Row[],
    next: string | undefined,
    of: "parent" | undefined
  ): Effect.Effect<void, LinkError, RunLink> => {
    const state = this;
    return Effect.gen(function* () {
      for (const row of rows) {
        state.mergeRow(row, state.received);
      }
      const link = yield* RunLink;
      let after = next;
      while (after !== undefined) {
        const query: StepsQuery = of === undefined ? { after } : { after, of };
        const page = yield* link.steps(query);
        for (const row of page.steps) {
          state.mergeRow(row, state.received);
        }
        if (page.next === after) {
          return yield* Effect.die(new Error("the journal did not move on"));
        }
        after = page.next;
      }
      state.journalSize = state.rows.size;
    });
  };

  /**
   * Finds the row of a step and counts it as met. A row of another type means that the code changed: the call ends at
   * once.
   */
  readonly lookup = (
    id: StepId,
    type: string
  ): Effect.Effect<Row | undefined, Control, Digest.Digest> => {
    const state = this;
    return Effect.gen(function* () {
      if (state.end !== undefined) {
        return yield* ended;
      }
      const key = idString(id);
      const row = state.rows.get(key);
      if (row === undefined) {
        return;
      }
      if (row.type !== type) {
        state.mismatch = { row, type };
        state.endWith(
          codeChanged(
            `the step ${placeText(id)} is a ${row.type} in the journal and a ${type} in the code. ${CODE_CHANGED_FIX}`
          )
        );
        return yield* ended;
      }
      state.met.add(key);
      return row;
    });
  };

  /** Counts the rows under a decided group as met with it. */
  markGroupMet(group: StepId): void {
    const prefix = groupPath(group);
    for (const [key, row] of this.rows) {
      if ((row.branch ?? "").startsWith(prefix)) {
        this.met.add(key);
      }
    }
  }

  /** Whether the journal has a row in this branch, or below it, that the code has not met. */
  unmetUnder(branch: string): boolean {
    for (const [key, row] of this.rows) {
      if (this.met.has(key)) {
        continue;
      }
      const path = row.branch ?? "";
      if (branch === "" || path === branch || path.startsWith(`${branch}/`)) {
        return true;
      }
    }
    return false;
  }

  // The steps nobody awaited.

  /** Follows a step from its call, so the end of the code can tell whether its result was lost. */
  use(
    branch: StepUse["branch"],
    kind: string,
    name: string,
    awaited: boolean
  ): StepUse {
    const use: StepUse = { branch, kind, name, awaited, state: "running" };
    this.uses.add(use);
    return use;
  }

  /** The end of a step. One the code waited for is forgotten. */
  usedStep(use: StepUse, state: "worked" | "failed"): void {
    use.state = state;
    if (use.awaited) {
      this.uses.delete(use);
    }
  }

  /**
   * The code of the workflow returned a value. A step that still runs, or that ended without anybody asking for its
   * result, is lost. These are not: a step of a branch that was canceled, and a cleanup, which gives no result, unless
   * it could not be registered.
   */
  codeReturned(): void {
    if (this.cleanupRun) {
      return;
    }
    const lost: string[] = [];
    for (const { awaited: seen, branch, kind, name, state } of this.uses) {
      const isLost =
        kind === "defer"
          ? state === "failed" && !seen
          : state === "running" || !seen;
      if (isLost && !branch.canceled) {
        lost.push(`step.${kind}("${cutName(String(name))}")`);
      }
    }
    this.notAwaited = lost;
  }

  /** The error of a run whose code returned with steps nobody awaited, or `undefined`. */
  notAwaitedError(): WorkflowFailure | undefined {
    if (this.notAwaited.length === 0) {
      return;
    }
    const steps =
      this.notAwaited.length === 1
        ? "a step that nobody awaited"
        : `${this.notAwaited.length} steps that nobody awaited`;
    return clientError(
      SdkErrorType.stepNotAwaited,
      `The workflow ended with ${steps}: ${firstFew(this.notAwaited)}. Such a step may not have run, and its result or error is lost. Await each step (yield* it in Effect code), or give steps that run at the same time to step.all.`
    );
  }

  // The branches that work.

  /** A branch runs code from now on. */
  setWorking(branch: Worker): void {
    if (!branch.working) {
      branch.working = true;
      this.working += 1;
    }
  }

  /** A branch stops running code: it waits, or it ended. */
  setIdle(branch: Worker): void {
    if (branch.working) {
      branch.working = false;
      this.working -= 1;
      this.zero();
    }
  }

  /**
   * Acts when no branch works. The first time it decides the check before new work; after that it wakes every
   * sleeping branch, because nothing can resolve their waits in this call.
   */
  private zero(): void {
    if (this.working > 0 || this.end !== undefined) {
      return;
    }
    if (!(this.decided || this.cleanupRun)) {
      this.decided = true;
      if (this.met.size !== this.journalSize) {
        this.endWith(codeChanged(this.changedText()));
        return;
      }
      const waiting = this.gateWaiters;
      this.gateWaiters = [];
      // Every waiter works before any wakes: a woken fiber may run at once, up to its next wait.
      for (const sleeper of waiting) {
        this.setWorking(sleeper.branch);
      }
      for (const sleeper of waiting) {
        this.wake(sleeper, { _tag: "Open" });
      }
      if (this.working > 0) {
        return;
      }
    }
    if (!this.quiet) {
      this.quiet = true;
      for (const sleeper of [...this.sleepers]) {
        this.wake(sleeper, { _tag: "Quiet" });
      }
    }
  }

  /** Which saved steps the code did not meet, and the new steps it met in their place. */
  private changedText(): string {
    const unmet: NewStep[] = [];
    for (const [key, row] of this.rows) {
      if (!this.met.has(key)) {
        unmet.push({ id: rowId(row), type: row.type });
      }
    }
    const fresh = this.gateWaiters.map(({ step }) => stepText(step));
    this.mismatch = { unmet, instead: this.gateWaiters };
    const instead =
      fresh.length === 0
        ? "It met no new step."
        : `New steps it met in their place: ${firstFew(fresh)}.`;
    return `the code met ${this.met.size} of the ${this.journalSize} rows of the journal. Saved steps it did not meet: ${firstFew(unmet.map(stepText))}. ${instead} ${CODE_CHANGED_FIX}`;
  }

  private wake(sleeper: Sleeper, wake: Wake): void {
    this.sleepers.delete(sleeper);
    Deferred.doneUnsafe(sleeper.signal, Effect.succeed(wake));
  }

  /** A new sleeper. After the call went quiet, or after its end, it is woken at once. */
  private sleeper(id: string | undefined, branch: Worker): Sleeper {
    const sleeper: Sleeper = {
      id,
      branch,
      signal: Deferred.makeUnsafe<Wake>(),
    };
    if (this.end !== undefined) {
      Deferred.doneUnsafe(
        sleeper.signal,
        Effect.succeed<Wake>({ _tag: "Ended" })
      );
    } else if (this.quiet) {
      Deferred.doneUnsafe(
        sleeper.signal,
        Effect.succeed<Wake>({ _tag: "Quiet" })
      );
    } else {
      this.sleepers.add(sleeper);
    }
    return sleeper;
  }

  /** Runs an effect on a fiber of its own, which the call waits for, or stops, before it answers. */
  readonly fork = <A, E, R>(
    effect: Effect.Effect<A, E, R>
  ): Effect.Effect<Fiber.Fiber<A, E>, never, R> =>
    Effect.forkDetach(effect).pipe(
      Effect.tap((fiber) =>
        Effect.sync(() => {
          this.fibers.add(fiber);
          fiber.addObserver(() => this.fibers.delete(fiber));
          if (fiber.pollUnsafe() !== undefined) {
            this.fibers.delete(fiber);
          }
        })
      )
    );

  /**
   * The check before a branch's first new work. Until every branch has walked over the journal it waits; then the
   * numbers are compared once, and new work starts or the call ends with `code_changed`.
   */
  readonly passGate = (
    branch: Worker,
    step: NewStep
  ): Effect.Effect<void, Control> => {
    if (this.end !== undefined) {
      return Effect.fail(ended);
    }
    if (this.decided) {
      return Effect.void;
    }
    if (this.cleanupRun) {
      return Effect.fail(suspend);
    }
    const sleeper: GateWaiter = {
      id: undefined,
      branch,
      step,
      signal: Deferred.makeUnsafe<Wake>(),
    };
    this.gateWaiters.push(sleeper);
    this.setIdle(branch);
    return Deferred.await(sleeper.signal).pipe(
      Effect.flatMap((wake) =>
        wake._tag === "Ended" ? Effect.fail(ended) : Effect.void
      )
    );
  };

  /**
   * The check before a new step: not after the end, not in a branch that lost, and not after the budget or a pause.
   * Once the code returned with steps nobody awaited the run fails, so only a cleanup is still saved, for the cleanup
   * run to find.
   */
  readonly mayStart = (
    branch: { readonly aborted: boolean },
    type: string
  ): Effect.Effect<void, Control> => {
    const state = this;
    return Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      if (state.end !== undefined) {
        return yield* ended;
      }
      if (branch.aborted || (state.notAwaited.length > 0 && type !== "defer")) {
        return yield* aborted;
      }
      if (state.pause || now >= state.budgetEnd) {
        state.halted = true;
        return yield* halt;
      }
    });
  };

  private block(key: string, id: StepId): void {
    const entry = this.blocked.get(key);
    if (entry === undefined) {
      this.blocked.set(key, { id, count: 1 });
    } else {
      entry.count += 1;
    }
  }

  private unblock(key: string): void {
    const entry = this.blocked.get(key);
    if (entry !== undefined) {
      entry.count -= 1;
      if (entry.count <= 0) {
        this.blocked.delete(key);
      }
    }
  }

  /**
   * Waits until the row of a wait is final. The answer to a save of another branch can resolve it. If no branch works
   * any more, the branch gives up and its key stays blocked.
   */
  readonly waitRow = (
    branch: Worker,
    id: StepId
  ): Effect.Effect<Row, Control> => {
    const key = idString(id);
    const row = this.rows.get(key);
    if (row !== undefined && isFinal(row)) {
      return Effect.succeed(row);
    }
    if (this.end !== undefined) {
      return Effect.fail(ended);
    }
    const sleeper = this.sleeper(key, branch);
    this.block(key, id);
    this.setIdle(branch);
    return Deferred.await(sleeper.signal).pipe(
      Effect.flatMap((wake): Effect.Effect<Row, Control> => {
        switch (wake._tag) {
          case "Row":
            return Effect.succeed(wake.row);
          case "Quiet":
            return Effect.fail(suspend);
          default:
            return Effect.fail(ended);
        }
      }),
      Effect.onInterrupt(() =>
        Effect.sync(() => {
          if (this.sleepers.delete(sleeper)) {
            this.unblock(key);
          }
        })
      )
    );
  };

  /** Takes a row that a save answer or a page brought, and wakes the branches that wait for it. */
  resolveRow(row: Row, at: number): void {
    const stored = this.mergeRow(row, at);
    if (!isFinal(stored)) {
      return;
    }
    const key = idString(rowId(stored));
    const woken = [...this.sleepers].filter((sleeper) => sleeper.id === key);
    // Every sleeper works before any wakes: a woken fiber may run at once, up to its next wait.
    for (const sleeper of woken) {
      this.setWorking(sleeper.branch);
      this.unblock(key);
    }
    for (const sleeper of woken) {
      this.wake(sleeper, { _tag: "Row", row: stored });
    }
  }

  /**
   * Waits until a step that failed may be tried again. While it waits, its key counts as blocked; if all branches
   * block, the call ends with `waiting`.
   */
  readonly waitRetry = (
    branch: Worker,
    id: StepId
  ): Effect.Effect<void, Control> => {
    const state = this;
    const key = idString(id);
    return Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const delay = (state.retryAt.get(key) ?? 0) - now;
      if (delay <= 0) {
        return;
      }
      const sleeper = state.sleeper(undefined, branch);
      state.block(key, id);
      state.setIdle(branch);
      const timer = Effect.sleep(delay).pipe(
        Effect.as<Wake | "timer">("timer")
      );
      const wake = yield* Effect.race(
        timer,
        Deferred.await(sleeper.signal)
      ).pipe(
        Effect.onInterrupt(() =>
          Effect.sync(() => {
            if (state.sleepers.delete(sleeper)) {
              state.unblock(key);
            }
          })
        )
      );
      if (wake === "timer") {
        if (state.quiet || state.end !== undefined) {
          return yield* state.end === undefined ? suspend : ended;
        }
        state.sleepers.delete(sleeper);
        state.unblock(key);
        state.setWorking(branch);
        return;
      }
      return yield* wake._tag === "Ended" ? ended : suspend;
    });
  };

  /** Waits for a place of a group with a limit. */
  readonly waitPlace = (
    branch: Worker,
    granted: Deferred.Deferred<void>
  ): Effect.Effect<void, Control> => {
    const sleeper = this.sleeper(undefined, branch);
    this.setIdle(branch);
    return Effect.race(
      Deferred.await(granted).pipe(Effect.as<Wake | "granted">("granted")),
      Deferred.await(sleeper.signal)
    ).pipe(
      Effect.flatMap((wake) => {
        this.sleepers.delete(sleeper);
        if (wake === "granted") {
          return Effect.void;
        }
        return Effect.fail(wake._tag === "Ended" ? ended : suspend);
      }),
      Effect.onInterrupt(() => Effect.sync(() => this.sleepers.delete(sleeper)))
    );
  };

  /**
   * Ends the walk of a cleanup call over the journal of the ended run: forgets that journal, so the journal of the
   * cleanup run can be read, and opens new work. The values read stay.
   */
  endCleanupWalk(): void {
    this.rows.clear();
    this.retryAt.clear();
    this.met.clear();
    this.blocked.clear();
    this.sleepers.clear();
    this.gateWaiters = [];
    this.cleanupRun = false;
    this.decided = true;
    this.quiet = false;
    this.working = 0;
    this.journalSize = 0;
  }

  // The end of the call.

  /** Runs `f` when the call ends. */
  whenEnded(f: () => void): void {
    this.onEnd.push(f);
  }

  /** Gives the call its outcome and stops every branch. The first outcome counts. */
  endWith(out: Outcome): void {
    if (this.end !== undefined) {
      return;
    }
    this.end = out;
    Deferred.doneUnsafe(this.endSignal, Effect.void);
    for (const sleeper of [...this.sleepers]) {
      this.wake(sleeper, { _tag: "Ended" });
    }
    for (const sleeper of this.gateWaiters) {
      this.wake(sleeper, { _tag: "Ended" });
    }
    this.gateWaiters = [];
    for (const f of this.onEnd) {
      f();
    }
  }

  /** The outcome of a call that stops before its end: `waiting` when steps are blocked, else `continue`. */
  readonly pausedOutcome = (
    met: number
  ): Effect.Effect<Outcome, never, Digest.Digest> => {
    const state = this;
    return Effect.gen(function* () {
      if (state.halted || state.pause || state.blocked.size === 0) {
        return {
          protocol: PROTOCOL_VERSION,
          outcome: "continue",
          met,
        } satisfies Outcome;
      }
      const keys: string[] = [];
      for (const { id } of state.blocked.values()) {
        keys.push(yield* stepKey(id));
      }
      keys.sort();
      return {
        protocol: PROTOCOL_VERSION,
        outcome: "waiting",
        met,
        blocked: keys,
      } satisfies Outcome;
    });
  };

  // Large values.

  /** Keeps a value inline up to the limit of the project, and uploads a larger one. */
  readonly storeValue = (
    value: Json | undefined
  ): Effect.Effect<Stored, WorkflowFailure, ValueStore> => {
    const state = this;
    return Effect.gen(function* () {
      if (value === undefined) {
        return { _tag: "None" } as const;
      }
      const text = yield* jsonText(value);
      const size = jsonSize(text);
      const inline = Math.min(
        state.call.limits.inline_bytes,
        Limits.inlineBytesMax
      );
      if (size > Limits.valueBytes) {
        return yield* clientError(
          ErrorType.valueTooLarge,
          `The value is ${size} bytes as JSON, larger than the 10 MiB a value of a workflow may have. Keep large data in your own storage and return a reference to it.`
        );
      }
      if (size <= inline) {
        return { _tag: "Inline", value } as const;
      }
      const store = yield* ValueStore;
      const ref = yield* store
        .upload(utf8Bytes(text))
        .pipe(
          Effect.mapError(() =>
            clientError(
              ErrorType.valueUnavailable,
              "The value could not be uploaded to the object storage of Strait."
            )
          )
        );
      state.values.set(ref.key, text);
      return { _tag: "Ref", ref } as const;
    });
  };

  /** Fetches a large value once, checks its size and hash, and keeps it for the call. */
  readonly readValue = (
    ref: ValueRef
  ): Effect.Effect<unknown, WorkflowFailure, ValueStore | Digest.Digest> => {
    const state = this;
    const unavailable = clientError(
      ErrorType.valueUnavailable,
      "A large value of the run could not be read: it is gone or does not have the size and hash of its reference."
    );
    return Effect.gen(function* () {
      const known = state.values.get(ref.key);
      let text = known;
      if (text === undefined) {
        const store = yield* ValueStore;
        const bytes = yield* store
          .download(ref)
          .pipe(Effect.mapError(() => unavailable));
        const digest = yield* Digest.Digest;
        const sum = Hex.encode(yield* digest.digest(Digest.sha256, bytes));
        if (bytes.length !== ref.size || sum !== ref.sha256) {
          return yield* unavailable;
        }
        text = yield* Effect.try({
          try: () => new TextDecoder("utf-8", { fatal: true }).decode(bytes),
          catch: () => unavailable,
        });
        state.values.set(ref.key, text);
      }
      return yield* parseJson(text).pipe(Effect.mapError(() => unavailable));
    });
  };

  /** What customer code gets for a final row: the result, or the error. */
  readonly rowResult = (
    row: Row,
    key: string
  ): Effect.Effect<unknown, WorkflowFailure, ValueStore | Digest.Digest> => {
    if (row.state === "failed") {
      return Effect.fail(errorFromBody(row.error, key, row.child?.run_id));
    }
    if (row.result_ref !== undefined) {
      return this.readValue(row.result_ref);
    }
    return Effect.succeed(row.result);
  };
}

/** The outcome `code_changed`. @internal */
export const codeChanged = (message: string): Outcome => ({
  protocol: PROTOCOL_VERSION,
  outcome: "code_changed",
  message,
});

/** A failed outcome with an error of the client. @internal */
export const failedWith = (type: string, message: string): Outcome => ({
  protocol: PROTOCOL_VERSION,
  outcome: "failed",
  error: { type, message, retry: false },
});

/** The outcome `stopped`. @internal */
export const stopped = (message: string): Outcome => ({
  protocol: PROTOCOL_VERSION,
  outcome: "stopped",
  message,
});
