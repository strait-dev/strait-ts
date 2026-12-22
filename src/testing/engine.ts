/**
 * The test engine: one run of a workflow against the in-memory Strait, the same core that runs in production, and a
 * clock that moves only when the test moves it. It sends the calls Strait would send, and decides each outcome as
 * the server does (`internal/workflows/outcome.go`): a run ends, waits, is queued again, or counts a failed call.
 *
 * @module
 * @internal
 */
import {
  Cause,
  Clock,
  Context,
  DateTime,
  Deferred,
  Effect,
  Exit,
  Layer,
  Option,
  Result,
  Schema,
} from "effect";
import type { Digest } from "effect/crypto";
import type { WorkflowRetry } from "../register/request";
import { InMemoryStrait } from "../workflow/adapters/in-memory-strait";
import { workflowCode } from "../workflow/authoring/engine";
import type { WorkflowCode } from "../workflow/core/call";
import { executeCall } from "../workflow/core/call";
import { rowId } from "../workflow/core/state";
import type { OutputCheck } from "../workflow/ports/child-outputs";
import { ChildOutputs } from "../workflow/ports/child-outputs";
import type { LinkError } from "../workflow/ports/link-error";
import type { SaveAnswer } from "../workflow/ports/run-link";
import { RunLink } from "../workflow/ports/run-link";
import { ValueStore } from "../workflow/ports/value-store";
import { ErrorType } from "../workflow/protocol/errors";
import type { Json } from "../workflow/protocol/json";
import {
  jsonSize,
  jsonText,
  parseJson,
  toJson,
} from "../workflow/protocol/json";
import { idString, stepKey } from "../workflow/protocol/key";
import { Limits, PROTOCOL_VERSION } from "../workflow/protocol/limits";
import * as Wire from "../workflow/protocol/wire";
import type { TestEngineErrorCode } from "./errors";
import { TestEngineErrorClass } from "./errors";
import { DEFAULT_ATTEMPTS, fits, nextTry, retryDelay } from "./rules";
import type {
  CrashPoint,
  InvokeResult,
  JournalRow,
  TestCleanup,
  TestEndReason,
  TestError,
  TestOutcome,
  TestStatus,
  TestWait,
  TestWorkflowOptions,
} from "./types";

const RUN_ID = "run_test";
const CLEANUP_RUN_ID = "run_test_cleanup";
const IDEMPOTENCY_KEY = "ik_test";
/** The budget and the timeout of a call over HTTP, as the server's defaults. */
const BUDGET_MS = 20_000;
const TIMEOUT_MS = 60_000;
/** A run that takes this many calls without waiting or ending is a loop. */
const MAX_CALLS = 1000;

const fail = (code: TestEngineErrorCode, message: string) =>
  new TestEngineErrorClass({ code, message });

const iso = (ms: number): string => DateTime.formatIso(DateTime.makeUnsafe(ms));

/** The milliseconds of a time of the protocol, or `undefined` when it is not one. */
const millisOf = (time: string): number | undefined =>
  Option.getOrUndefined(
    Option.map(DateTime.make(time), DateTime.toEpochMillis)
  );

const decodeRow = Schema.decodeUnknownEffect(Wire.Row);
const decodeCodeVersion = Schema.decodeUnknownEffect(Wire.CodeVersion);

/** A wait as it opened: its step write, and the time of the engine then. */
interface Opened {
  readonly at: number;
  readonly step: Wire.StepWrite;
}

/** An event the run was sent, kept until a wait takes it. */
interface StoredEvent {
  readonly event: string;
  readonly payload: Json;
  used: boolean;
}

/** A time the run waits for, and what happens when it comes. */
interface Timer {
  readonly at: number;
  readonly fire: () => void;
}

/** What one call gave: its outcome, or a crash. */
type CallEnd = Wire.Outcome | "crash";

const units: Readonly<Record<string, number>> = {
  ms: 1,
  s: 1000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};
const DURATION = /^(?<amount>\d+(?:\.\d+)?)(?<unit>ms|s|m|h|d)$/u;

/** The milliseconds of a duration of `advance`. */
const durationMs = (
  by: number | string
): Effect.Effect<number, TestEngineErrorClass> => {
  let ms = Number.NaN;
  if (typeof by === "number") {
    ms = by;
  } else {
    const match = DURATION.exec(by);
    const { amount = "", unit = "" } = match?.groups ?? {};
    ms = match === null ? Number.NaN : Number(amount) * (units[unit] ?? 1);
  }
  return Number.isFinite(ms) && ms >= 0
    ? Effect.succeed(Math.round(ms))
    : Effect.fail(
        fail(
          "strait.test_invalid_option",
          `advance(${String(by)}) cannot be read: pass milliseconds, or a number and ms, s, m, h or d, such as "10m".`
        )
      );
};

/** The retry policy of the protocol, from the options of the engine. */
const policyOf = (retry: WorkflowRetry | undefined): Wire.RetryPolicy => ({
  ...(retry?.maxAttempts === undefined
    ? {}
    : { max_attempts: retry.maxAttempts }),
  ...(retry?.backoff === undefined ? {} : { backoff: retry.backoff }),
  ...(retry?.initialDelaySecs === undefined
    ? {}
    : { initial_delay_secs: retry.initialDelaySecs }),
  ...(retry?.maxDelaySecs === undefined
    ? {}
    : { max_delay_secs: retry.maxDelaySecs }),
  ...(retry?.delaysSecs === undefined
    ? {}
    : { delays_secs: [...retry.delaysSecs] }),
  ...(retry?.giveUpAfterSecs === undefined
    ? {}
    : { give_up_after_secs: retry.giveUpAfterSecs }),
  ...(retry?.retryOn === undefined ? {} : { retry_on: [...retry.retryOn] }),
});

/** One wait of an open row, as the outcome says it. */
const waitOf = (
  row: Wire.Row,
  at: number,
  wait: Wire.WaitBody,
  label: string | undefined
): TestWait => {
  const place = placeOf(row, label);
  const timeoutAt =
    wait.timeout_ms === undefined
      ? {}
      : { timeoutAt: iso(at + wait.timeout_ms) };
  if (wait.event !== undefined) {
    return {
      kind: "event",
      ...place,
      event: wait.event,
      ...(wait.filter === undefined ? {} : { filter: wait.filter }),
      ...timeoutAt,
    };
  }
  if (wait.invoke !== undefined) {
    return {
      kind: "invoke",
      ...place,
      target: { kind: wait.invoke.kind, slug: wait.invoke.slug },
      ...("input" in wait ? { input: wait.input } : {}),
      ...timeoutAt,
    };
  }
  const until =
    wait.ms === undefined ? (millisOf(wait.until ?? "") ?? at) : at + wait.ms;
  return { kind: "sleep", ...place, until: iso(until) };
};

/** The names of the steps of a save request. */
const namesOf = (body: string): Effect.Effect<readonly string[]> =>
  parseJson(body).pipe(
    Effect.map((request) => {
      const { steps } = request as { readonly steps?: unknown };
      return Array.isArray(steps)
        ? steps.map((step: unknown) =>
            String((step as { readonly name?: unknown }).name ?? "")
          )
        : [];
    }),
    Effect.orElseSucceed((): readonly string[] => [])
  );

/** Where a row is, for a wait of the outcome. */
const placeOf = (row: Wire.Row, label?: string) => ({
  step: row.name,
  ...(row.branch === undefined || row.branch === ""
    ? {}
    : { branch: row.branch }),
  ...(label === undefined ? {} : { label }),
});

/** The map key of the child of a step, or of one wait of a select. */
const childKey = (key: string, label: string | undefined): string =>
  label === undefined ? key : `${key}\u0000${label}`;

/** The fields of a row that resolved, with the label of a select when it is one. */
const decided = (
  fields: Partial<Wire.Row>,
  label: string | undefined
): Partial<Wire.Row> =>
  label === undefined ? fields : { ...fields, decided_by: label };

/**
 * One run of a workflow under test.
 *
 * @internal
 */
export class TestEngine {
  private code: WorkflowCode;
  private readonly name: string;
  readonly strait: InMemoryStrait;
  private readonly input: Json | undefined;
  private readonly codeVersion: string;
  private readonly policy: Wire.RetryPolicy;
  private now: number;
  private status: TestStatus = "queued";
  private due: number;
  private dueIsCall = false;
  private output: Json | undefined;
  private error: TestError | undefined;
  private reason: TestEndReason | undefined;
  private cleanup: TestCleanup | undefined;
  private calls = 0;
  private claim = 0;
  private attempt = 1;
  private empty = 0;
  private children = 0;
  private crashPoint: CrashPoint | undefined;
  private readonly opened = new Map<string, Opened>();
  private readonly childOf = new Map<string, string>();
  /** How the code checks the output of each child it waits for, by the key of the child. */
  private readonly checks = new Map<string, OutputCheck>();
  private readonly retryAt = new Map<string, number>();
  private readonly events: StoredEvent[] = [];

  private constructor(fields: {
    readonly code: WorkflowCode;
    readonly name: string;
    readonly input: Json | undefined;
    readonly codeVersion: string;
    readonly policy: Wire.RetryPolicy;
    readonly now: number;
    readonly journal: readonly Wire.Row[];
  }) {
    this.code = fields.code;
    this.name = fields.name;
    this.input = fields.input;
    this.codeVersion = fields.codeVersion;
    this.policy = fields.policy;
    this.now = fields.now;
    this.due = fields.now;
    this.strait = new InMemoryStrait({}, fields.journal, {
      open: (step, key) => this.opens(step, key),
      retry: (step, attempt) => this.retryOf(step, attempt),
    });
    for (const row of fields.journal) {
      if (row.state === "running") {
        this.retryAt.set(
          idString(rowId(row)),
          this.now + (row.retry_in_ms ?? 0)
        );
      }
    }
  }

  /** The delay before the next try of a failed try, by the policy, and the time it comes, as Strait keeps it. */
  private retryOf(step: Wire.StepWrite, attempt: number): number | undefined {
    const delay = nextTry(step, attempt, this.policy);
    if (delay !== undefined) {
      this.retryAt.set(idString(rowId(step)), this.now + delay);
    }
    return delay;
  }

  /** A run of a workflow, before its first call. It fails on an option it cannot read. */
  static readonly make = (
    workflow: object,
    options: TestWorkflowOptions<unknown>
  ): Effect.Effect<TestEngine, TestEngineErrorClass> =>
    Effect.gen(function* () {
      const code = yield* codeOf(workflow);
      const input = toJson(options.input);
      if (Result.isFailure(input)) {
        return yield* fail(
          "strait.test_not_json",
          `The input of the run is not JSON: ${input.failure}. Pass an input that JSON can carry, as Strait stores it.`
        );
      }
      const journal = yield* Effect.forEach(
        options.journal ?? [],
        (row, index) =>
          decodeRow(row).pipe(
            Effect.mapError((error) =>
              fail(
                "strait.test_invalid_journal",
                `Row ${index} of options.journal is not a row of the protocol: ${error.message}. Give each row a name, a type and a state, with the fields that state has.`
              )
            )
          )
      );
      const codeVersion = yield* decodeCodeVersion(
        options.codeVersion ?? "test"
      ).pipe(
        Effect.mapError(() =>
          fail(
            "strait.test_invalid_option",
            `The code version "${options.codeVersion ?? ""}" is not valid: use 1 to 128 letters, digits and ._:+/@-, starting with a letter or a digit.`
          )
        )
      );
      const now = yield* nowOf(options.now);
      return new TestEngine({
        code,
        name: (workflow as { readonly name: string }).name,
        input: input.success,
        codeVersion,
        policy: policyOf(options.retry),
        now,
        journal,
      });
    });

  /** Sends the calls that are due, until the run ends or waits. */
  readonly drive: Effect.Effect<void, TestEngineErrorClass, Digest.Digest> =
    Effect.suspend(() => this.driveLoop());

  private driveLoop(): Effect.Effect<
    void,
    TestEngineErrorClass,
    Digest.Digest
  > {
    const engine = this;
    return Effect.gen(function* () {
      while (engine.status === "queued" && engine.due <= engine.now) {
        if (engine.calls >= MAX_CALLS) {
          return yield* fail(
            "strait.test_runaway",
            `The run took ${MAX_CALLS} calls without waiting or ending: the code loops, such as a step that always asks for another call. ${engine.describe()}`
          );
        }
        engine.calls += 1;
        engine.claim += 1;
        const before = engine.strait.saves.length;
        const end = yield* engine.callOnce();
        yield* engine.decide(end, engine.strait.saves.length > before);
      }
    });
  }

  /** Moves the clock by `by`, or to the next time the run waits for, and lets the run go on at each time. */
  advance(
    by: number | string | undefined
  ): Effect.Effect<void, TestEngineErrorClass, Digest.Digest> {
    const engine = this;
    return Effect.gen(function* () {
      const target =
        by === undefined
          ? (engine.nextTimer()?.at ?? engine.now)
          : engine.now + (yield* durationMs(by));
      for (
        let next = engine.nextTimer();
        next !== undefined && next.at <= target;
        next = engine.nextTimer()
      ) {
        engine.now = Math.max(engine.now, next.at);
        next.fire();
        yield* engine.drive;
      }
      engine.now = Math.max(engine.now, target);
      yield* engine.drive;
    });
  }

  /** Sends an event: the oldest open wait for its key whose filter fits takes it, or it is kept. */
  sendEvent(
    event: string,
    payload: unknown
  ): Effect.Effect<void, TestEngineErrorClass, Digest.Digest> {
    const engine = this;
    return Effect.gen(function* () {
      const json = toJson(payload);
      if (Result.isFailure(json)) {
        return yield* fail(
          "strait.test_not_json",
          `The payload of the event "${event}" is not JSON: ${json.failure}. Send a payload that JSON can carry.`
        );
      }
      const value: Json = json.success ?? null;
      if (!(engine.ended() || engine.giveEvent(event, value))) {
        engine.events.push({ event, payload: value, used: false });
      }
      yield* engine.drive;
    });
  }

  /** Ends the oldest open invoke of a step with the output or the error of its child. */
  resolveInvoke(
    step: string,
    result: InvokeResult
  ): Effect.Effect<void, TestEngineErrorClass, Digest.Digest> {
    const engine = this;
    return Effect.gen(function* () {
      const found = engine.openInvoke(step, result.label);
      if (found === undefined) {
        return yield* fail(
          "strait.test_no_wait",
          `No invoke of the step "${step}"${result.label === undefined ? "" : ` with the label "${result.label}"`} is open. ${engine.describe()} Call drive() first, or name a step the run waits on.`
        );
      }
      const fields = yield* childEnd(found.child, result);
      const check = engine.checks.get(childKey(found.key, found.label));
      if (check !== undefined && fields.state === "completed") {
        const checked = yield* check(fields.result);
        if (Result.isFailure(checked)) {
          return yield* fail(
            "strait.test_invalid_output",
            `The output given for the child of the step "${step}" does not fit the output schema of the child: ${checked.failure}. Give the JSON that a run of the child ends with.`
          );
        }
      }
      engine.resolve(found.key, decided(fields, found.label));
      yield* engine.drive;
    });
  }

  /** Arms a crash of a call at a save. */
  crash(at: CrashPoint): void {
    this.crashPoint = at;
  }

  /** Runs other code of the same workflow from the next call on. */
  replaceCode(workflow: object): Effect.Effect<void, TestEngineErrorClass> {
    const engine = this;
    return Effect.gen(function* () {
      const code = yield* codeOf(workflow);
      const { name } = workflow as { readonly name: string };
      if (name !== engine.name) {
        return yield* fail(
          "strait.test_not_a_workflow",
          `replaceCode got the workflow "${name}", but the run is of "${engine.name}". Pass new code of the same workflow.`
        );
      }
      engine.code = code;
    });
  }

  /** The rows of the journal. */
  journal(): readonly JournalRow[] {
    return this.strait.journal();
  }

  /** Where the run stands. */
  outcome(): TestOutcome<unknown> {
    return {
      status: this.status,
      calls: this.calls,
      now: iso(this.now),
      waits: this.waits(),
      ...(this.status === "completed" ? { output: this.output ?? null } : {}),
      ...(this.error === undefined ? {} : { error: this.error }),
      ...(this.reason === undefined ? {} : { reason: this.reason }),
      ...(this.cleanup === undefined ? {} : { cleanup: this.cleanup }),
    };
  }

  private ended(): boolean {
    return (
      this.status === "completed" ||
      this.status === "failed" ||
      this.status === "dead_letter"
    );
  }

  /** One line on where the run stands, for the message of an error. */
  private describe(): string {
    const waits = this.waits().map((wait) =>
      wait.kind === "call"
        ? `the next call at ${wait.at}`
        : `${wait.kind} "${wait.step}"${"label" in wait && wait.label !== undefined ? ` (${wait.label})` : ""}`
    );
    return waits.length === 0
      ? `The run is ${this.status}.`
      : `The run is ${this.status}, waiting for ${waits.join(", ")}.`;
  }

  /** What a wait finds as it opens, as the server decides it: a time that passed, a kept event. */
  private opens(
    step: Wire.StepWrite,
    key: string
  ): Partial<Wire.Row> | undefined {
    this.opened.set(key, { step, at: this.now });
    if (step.type === "invoke") {
      this.startChild(key);
    }
    if (step.wait !== undefined) {
      return this.doneAtOpen(step.wait, undefined);
    }
    for (const [label, wait] of Object.entries(step.branches ?? {})) {
      if (wait.invoke !== undefined) {
        this.startChild(childKey(key, label));
      }
      const done = this.doneAtOpen(wait, label);
      if (done !== undefined) {
        return done;
      }
    }
  }

  private startChild(key: string): void {
    this.children += 1;
    this.childOf.set(key, `${RUN_ID}_child_${this.children}`);
  }

  private doneAtOpen(
    wait: Wire.WaitBody,
    label: string | undefined
  ): Partial<Wire.Row> | undefined {
    if (wait.ms !== undefined) {
      return wait.ms <= 0 ? decided({ state: "completed" }, label) : undefined;
    }
    if (wait.until !== undefined) {
      const until = millisOf(wait.until);
      return until !== undefined && until <= this.now
        ? decided({ state: "completed" }, label)
        : undefined;
    }
    if (wait.event !== undefined) {
      const kept = this.events.find(
        (stored) =>
          !stored.used &&
          stored.event === wait.event &&
          fits(wait.filter, stored.payload)
      );
      if (kept !== undefined) {
        kept.used = true;
        return decided({ state: "completed", result: kept.payload }, label);
      }
    }
  }

  /** The open waiting rows, oldest first, with how they opened. */
  private openRows(): readonly {
    readonly key: string;
    readonly row: Wire.Row;
    readonly opened: Opened | undefined;
  }[] {
    return this.strait
      .journal()
      .filter((row) => row.state === "waiting")
      .map((row) => {
        const key = idString(rowId(row));
        return { key, row, opened: this.opened.get(key) };
      })
      .sort(
        (a, b) =>
          (a.opened?.at ?? Number.NEGATIVE_INFINITY) -
          (b.opened?.at ?? Number.NEGATIVE_INFINITY)
      );
  }

  /** Gives an event to the oldest open wait that takes it. Returns whether one did. */
  private giveEvent(event: string, payload: Json): boolean {
    for (const { key, opened } of this.openRows()) {
      const waits =
        opened?.step.wait === undefined
          ? Object.entries(opened?.step.branches ?? {})
          : [[undefined, opened.step.wait] as const];
      for (const [label, wait] of waits) {
        if (wait.event === event && fits(wait.filter, payload)) {
          this.resolve(
            key,
            decided({ state: "completed", result: payload }, label)
          );
          return true;
        }
      }
    }
    return false;
  }

  /** The open invoke of a step, oldest first: its key, its child run, and its label in a select. */
  private openInvoke(
    step: string,
    label: string | undefined
  ):
    | { readonly key: string; readonly child: string; readonly label?: string }
    | undefined {
    for (const { key, row, opened } of this.openRows()) {
      if (row.name !== step) {
        continue;
      }
      if (row.type === "invoke" && label === undefined) {
        return { key, child: this.childOf.get(key) ?? `${RUN_ID}_child` };
      }
      const branches = Object.entries(opened?.step.branches ?? {}).filter(
        ([name, wait]) =>
          wait.invoke !== undefined && (label === undefined || name === label)
      );
      const [first] = branches;
      if (
        first !== undefined &&
        (label !== undefined || branches.length === 1)
      ) {
        return {
          key,
          label: first[0],
          child: this.childOf.get(childKey(key, first[0])) ?? `${RUN_ID}_child`,
        };
      }
    }
  }

  /** Resolves a waiting row, as Strait does: a waiting run is queued at once. */
  private resolve(key: string, fields: Partial<Wire.Row>): void {
    if (this.strait.resolveRow(key, fields) && this.status === "waiting") {
      this.queue(this.now, false);
    }
  }

  private queue(at: number, isCall: boolean): void {
    this.status = "queued";
    this.due = at;
    this.dueIsCall = isCall;
  }

  /** The times the run waits for, with what each does when it comes. */
  private timers(): readonly Timer[] {
    if (this.ended()) {
      return [];
    }
    const timers: Timer[] = [];
    if (this.status === "queued" && this.due > this.now) {
      timers.push({ at: this.due, fire: () => undefined });
    }
    for (const { key, opened } of this.openRows()) {
      if (opened === undefined) {
        continue;
      }
      const waits =
        opened.step.wait === undefined
          ? Object.entries(opened.step.branches ?? {})
          : [[undefined, opened.step.wait] as const];
      for (const [label, wait] of waits) {
        const timer = this.timerOf(key, opened.at, wait, label);
        if (timer !== undefined) {
          timers.push(timer);
        }
      }
    }
    return timers;
  }

  private timerOf(
    key: string,
    at: number,
    wait: Wire.WaitBody,
    label: string | undefined
  ): Timer | undefined {
    const done = decided({ state: "completed" }, label);
    if (wait.ms !== undefined) {
      return { at: at + wait.ms, fire: () => this.resolve(key, done) };
    }
    if (wait.until !== undefined) {
      const until = millisOf(wait.until) ?? at;
      return { at: until, fire: () => this.resolve(key, done) };
    }
    if (wait.event !== undefined && wait.timeout_ms !== undefined) {
      return {
        at: at + wait.timeout_ms,
        fire: () =>
          this.resolve(
            key,
            decided(
              { state: "completed", result: null, timed_out: true },
              label
            )
          ),
      };
    }
  }

  private nextTimer(): Timer | undefined {
    let next: Timer | undefined;
    for (const timer of this.timers()) {
      if (next === undefined || timer.at < next.at) {
        next = timer;
      }
    }
    return next;
  }

  /** What the run waits for, as the outcome says it. */
  private waits(): readonly TestWait[] {
    if (this.ended()) {
      return [];
    }
    const waits: TestWait[] = [];
    if (this.status === "queued" && this.dueIsCall) {
      waits.push({ kind: "call", at: iso(this.due) });
    }
    for (const row of this.strait.journal()) {
      if (row.state === "running") {
        waits.push({
          kind: "retry",
          ...placeOf(row),
          attempt: (row.attempt ?? 1) + 1,
          at: iso(this.retryAt.get(idString(rowId(row))) ?? this.now),
        });
      }
    }
    for (const { row, opened } of this.openRows()) {
      if (opened?.step.wait !== undefined) {
        waits.push(waitOf(row, opened.at, opened.step.wait, undefined));
      }
      for (const [label, wait] of Object.entries(opened?.step.branches ?? {})) {
        waits.push(waitOf(row, opened?.at ?? this.now, wait, label));
      }
    }
    return waits;
  }

  /** A row as a call carries it: a try that waits says how long it still waits, 0 once its time came. */
  private sentRow(row: Wire.Row): Wire.Row {
    const at = this.retryAt.get(idString(rowId(row)));
    return row.state !== "running" || at === undefined
      ? row
      : { ...row, retry_in_ms: Math.max(at - this.now, 0) };
  }

  /** The call Strait sends now: the journal it holds, and the input of the run. */
  private callOf(): Effect.Effect<Wire.Call, never, Digest.Digest> {
    const engine = this;
    return Effect.gen(function* () {
      const journal = engine.strait.journal().map((row) => engine.sentRow(row));
      return {
        protocol: PROTOCOL_VERSION,
        run_id: RUN_ID,
        workflow: engine.name,
        code_version: engine.codeVersion,
        claim: engine.claim,
        attempt: engine.attempt,
        idempotency_key: IDEMPOTENCY_KEY,
        budget_ms: BUDGET_MS,
        timeout_ms: TIMEOUT_MS,
        ...(yield* engine.inputFields()),
        journal,
        steps: journal.length,
        limits: {
          inline_bytes: Limits.inlineBytes,
          steps: Limits.saveRequestSteps * 10,
          branches: 200,
        },
      };
    });
  }

  /** The input inline, or by reference when it is over the inline limit, as Strait sends it. */
  private inputFields(): Effect.Effect<
    Partial<Pick<Wire.Call, "input" | "input_ref">>,
    never,
    Digest.Digest
  > {
    const engine = this;
    return Effect.gen(function* () {
      if (engine.input === undefined) {
        return {};
      }
      const text = yield* jsonText(engine.input);
      if (jsonSize(text) <= Limits.inlineBytes) {
        return { input: engine.input };
      }
      const services = yield* Layer.build(engine.strait.layer);
      const store = Context.get(services, ValueStore);
      const ref = yield* store
        .upload(new TextEncoder().encode(text))
        .pipe(Effect.orDie);
      return { input_ref: ref };
    }).pipe(Effect.scoped);
  }

  /** Sends one call, through a link that crashes the call at the armed point. */
  private callOnce(): Effect.Effect<CallEnd, never, Digest.Digest> {
    const engine = this;
    return Effect.gen(function* () {
      const call = yield* engine.callOf();
      const services = yield* Layer.build(engine.strait.layer);
      const link = Context.get(services, RunLink);
      const crashed = yield* Deferred.make<void>();
      const context = Context.add(
        services,
        RunLink,
        RunLink.of({
          ...link,
          save: (body) => engine.crashingSave(link.save, body, crashed),
        })
      ).pipe(
        Context.add(
          ChildOutputs,
          ChildOutputs.of({
            awaited: (id, label, check) => {
              engine.checks.set(childKey(idString(id), label), check);
            },
          })
        )
      );
      const received = yield* Clock.currentTimeMillis;
      return yield* Effect.raceFirst(
        executeCall(call, engine.code, received).pipe(Effect.provide(context)),
        Deferred.await(crashed).pipe(Effect.as<CallEnd>("crash"))
      );
    }).pipe(Effect.scoped);
  }

  /** A save, or the crash of the call at it when the armed point is this save. */
  private crashingSave(
    save: (body: string) => Effect.Effect<SaveAnswer, LinkError>,
    body: string,
    crashed: Deferred.Deferred<void>
  ): Effect.Effect<SaveAnswer, LinkError> {
    const engine = this;
    return Effect.gen(function* () {
      const point = engine.crashPoint;
      const names = point?.step === undefined ? [] : yield* namesOf(body);
      if (
        point === undefined ||
        (point.step !== undefined && !names.includes(point.step))
      ) {
        return yield* save(body);
      }
      engine.crashPoint = undefined;
      if (point.when !== "before_save") {
        yield* Effect.ignore(save(body));
      }
      yield* Deferred.succeed(crashed, undefined);
      return yield* Effect.never;
    });
  }

  /** Decides what a call's end does to the run, as the server does. */
  private decide(
    end: CallEnd,
    saved: boolean
  ): Effect.Effect<void, never, Digest.Digest> {
    const engine = this;
    return Effect.gen(function* () {
      if (end === "crash") {
        return yield* engine.failedCall(saved, "crash", "the call crashed");
      }
      const rows = yield* engine.rowsByKey();
      switch (end.outcome) {
        case "completed":
          engine.output = yield* engine.outputOf(end);
          return yield* engine.endRun("completed", undefined, undefined);
        case "failed":
          return yield* engine.decideFailed(end, rows, saved);
        case "waiting":
          return yield* engine.decideWaiting(end, rows, saved);
        case "continue":
          return saved
            ? engine.queue(engine.now, false)
            : yield* engine.failedCall(
                saved,
                "job_error",
                "the call ended with continue and saved nothing"
              );
        case "code_changed":
          return yield* engine.endRun("dead_letter", "code_changed", {
            message: `the code of the workflow no longer matches the saved steps: ${end.message ?? ""}`,
          });
        default:
          return yield* engine.failedCall(
            saved,
            "job_error",
            `the call stopped: ${end.message ?? ""}`
          );
      }
    });
  }

  private rowsByKey(): Effect.Effect<
    ReadonlyMap<string, Wire.Row>,
    never,
    Digest.Digest
  > {
    return Effect.forEach(this.strait.journal(), (row) =>
      stepKey(rowId(row)).pipe(Effect.map((key) => [key, row] as const))
    ).pipe(Effect.map((pairs) => new Map(pairs)));
  }

  private outputOf(
    outcome: Wire.Outcome
  ): Effect.Effect<Json | undefined, never, never> {
    if (outcome.output_ref === undefined) {
      return Effect.succeed(outcome.output as Json | undefined);
    }
    const bytes = this.strait.values.get(outcome.output_ref.key);
    return bytes === undefined
      ? Effect.succeed(undefined)
      : parseJson(new TextDecoder().decode(bytes)).pipe(
          Effect.map((value) => value as Json),
          Effect.orElseSucceed(() => undefined)
        );
  }

  private decideFailed(
    outcome: Wire.Outcome,
    rows: ReadonlyMap<string, Wire.Row>,
    saved: boolean
  ): Effect.Effect<void, never, Digest.Digest> {
    const error = outcome.error ?? { message: "the call failed" };
    if (outcome.step !== undefined) {
      const row = rows.get(outcome.step);
      return row?.state === "failed"
        ? this.endFailed(error, row.name)
        : this.failedCall(
            saved,
            "job_error",
            "the call named a failed step that the journal does not hold"
          );
    }
    return error.retry === false
      ? this.endFailed(error, undefined)
      : this.failedCall(saved, "job_error", error.message);
  }

  /** Ends a run with the error that left its function: `failed` for a declared error that says no retry. */
  private endFailed(
    error: Wire.StepErrorBody,
    step: string | undefined
  ): Effect.Effect<void, never, Digest.Digest> {
    const declared =
      error.type !== undefined &&
      !error.type.startsWith("strait.") &&
      error.retry === false;
    return this.endRun(
      declared ? "failed" : "dead_letter",
      declared ? "non_retryable" : "job_error",
      {
        message: error.message,
        ...(error.type === undefined ? {} : { type: error.type }),
        ...(error.data === undefined ? {} : { data: error.data }),
        ...(error.retry === undefined ? {} : { retry: error.retry }),
        ...(step === undefined ? {} : { step }),
      }
    );
  }

  private decideWaiting(
    outcome: Wire.Outcome,
    rows: ReadonlyMap<string, Wire.Row>,
    saved: boolean
  ): Effect.Effect<void, never, Digest.Digest> {
    let retryAt: number | undefined;
    let waits = 0;
    for (const key of outcome.blocked ?? []) {
      const row = rows.get(key);
      if (row === undefined) {
        return this.failedCall(
          saved,
          "job_error",
          "the call is blocked on a step the journal does not hold"
        );
      }
      if (row.state === "completed" || row.state === "failed") {
        this.queue(this.now, false);
        return Effect.void;
      }
      if (row.state === "running") {
        const at = this.retryAt.get(idString(rowId(row))) ?? this.now;
        retryAt = retryAt === undefined ? at : Math.min(retryAt, at);
      } else {
        waits += 1;
      }
    }
    if (retryAt !== undefined) {
      this.queue(retryAt, false);
      return Effect.void;
    }
    if (waits === 0) {
      return this.failedCall(
        saved,
        "job_error",
        "the call is blocked on nothing"
      );
    }
    this.status = "waiting";
    return Effect.void;
  }

  /**
   * Counts a call that failed. One that saved a step made progress, and the run is queued at once. Otherwise it is
   * one more empty call in a row: at the limit of the policy the run is a dead letter, else it is tried again
   * after the delay of the policy.
   */
  private failedCall(
    saved: boolean,
    reason: "job_error" | "crash",
    message: string
  ): Effect.Effect<void, never, Digest.Digest> {
    if (saved) {
      this.empty = 0;
      this.queue(this.now, false);
      return Effect.void;
    }
    this.empty += 1;
    this.attempt += 1;
    if (
      this.empty >= Math.max(this.policy.max_attempts ?? DEFAULT_ATTEMPTS, 1)
    ) {
      return this.endRun("dead_letter", reason, { message });
    }
    this.queue(this.now + retryDelay(this.policy, this.empty), true);
    return Effect.void;
  }

  /** Ends the run, then runs its cleanups as Strait's cleanup run does, unless the code changed. */
  private endRun(
    status: "completed" | "failed" | "dead_letter",
    reason: TestEndReason | undefined,
    error: TestError | undefined
  ): Effect.Effect<void, never, Digest.Digest> {
    this.status = status;
    this.reason = reason;
    this.error = error;
    const journal = this.strait.journal();
    if (
      reason === "code_changed" ||
      !journal.some((row) => row.type === "defer")
    ) {
      return Effect.void;
    }
    return this.runCleanup(journal);
  }

  private runCleanup(
    parent: readonly Wire.Row[]
  ): Effect.Effect<void, never, Digest.Digest> {
    const engine = this;
    return Effect.gen(function* () {
      const strait = new InMemoryStrait({}, [], {
        retry: (step, attempt) => nextTry(step, attempt, engine.policy),
      });
      const call: Wire.Call = {
        ...(yield* engine.callOf()),
        run_id: CLEANUP_RUN_ID,
        claim: 1,
        attempt: 1,
        journal: [],
        steps: 0,
        cleanup: { run_id: RUN_ID, journal: parent, steps: parent.length },
      };
      const received = yield* Clock.currentTimeMillis;
      const services = yield* Layer.build(strait.layer);
      const outcome = yield* executeCall(call, engine.code, received).pipe(
        Effect.provide(services)
      );
      engine.cleanup =
        outcome.outcome === "completed"
          ? { status: "completed", journal: strait.journal() }
          : {
              status: "failed",
              journal: strait.journal(),
              error: {
                message:
                  outcome.error?.message ??
                  outcome.message ??
                  "the cleanup run failed",
                ...(outcome.error?.type === undefined
                  ? {}
                  : { type: outcome.error.type }),
              },
            };
    }).pipe(Effect.scoped);
  }
}

/** The code of a workflow that `defineWorkflow` made, or the error that says it was not. */
const codeOf = (
  workflow: object
): Effect.Effect<WorkflowCode, TestEngineErrorClass> =>
  Effect.try({
    try: () => workflowCode(workflow),
    catch: () =>
      fail(
        "strait.test_not_a_workflow",
        "testWorkflow takes a workflow that defineWorkflow of @strait/ts or @strait/ts/effect made."
      ),
  });

/** The start time of the engine: the option, or the time of the machine. */
const nowOf = (
  now: Date | string | number | undefined
): Effect.Effect<number, TestEngineErrorClass> =>
  now === undefined
    ? Clock.currentTimeMillis
    : Option.match(DateTime.make(now), {
        onNone: () =>
          Effect.fail(
            fail(
              "strait.test_invalid_option",
              `options.now is not a time: pass a Date, an ISO string such as "2026-01-01T00:00:00Z", or epoch milliseconds.`
            )
          ),
        onSome: (time) => Effect.succeed(DateTime.toEpochMillis(time)),
      });

/** The row of an invoke whose child ended, as Strait writes it. */
const childEnd = (
  child: string,
  result: InvokeResult
): Effect.Effect<Partial<Wire.Row>, TestEngineErrorClass> => {
  if ("output" in result) {
    const output = toJson(result.output);
    return Result.isFailure(output)
      ? Effect.fail(
          fail(
            "strait.test_not_json",
            `The output of the child is not JSON: ${output.failure}. A child run ends with a JSON output.`
          )
        )
      : Effect.succeed({
          state: "completed",
          result: output.success ?? null,
          child: { run_id: child, state: "completed" },
        });
  }
  const data = toJson(result.error.data);
  if (Result.isFailure(data)) {
    return Effect.fail(
      fail(
        "strait.test_not_json",
        `The data of the child's error is not JSON: ${data.failure}.`
      )
    );
  }
  return Effect.succeed({
    state: "failed",
    error: {
      type: result.error.type ?? ErrorType.childFailed,
      message: result.error.message,
      ...(data.success === undefined ? {} : { data: data.success }),
      ...(result.error.retry === undefined
        ? {}
        : { retry: result.error.retry }),
    },
    child: { run_id: child, state: "failed" },
  });
};

/** Runs an effect of the engine and gives its value, or throws its error as it is. @internal */
export const runSyncOrThrow = <A>(
  effect: Effect.Effect<A, TestEngineErrorClass>
): A => {
  const exit = Effect.runSyncExit(effect);
  if (Exit.isSuccess(exit)) {
    return exit.value;
  }
  throw Cause.squash(exit.cause);
};
