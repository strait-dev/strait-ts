import { Effect, Layer, Result, Schema } from "effect";
import { Digest } from "effect/crypto";
import { Hex } from "effect/encoding";
import { rowId } from "../core/state";
import { LinkError } from "../ports/link-error";
import type { SaveAnswer, StepsQuery } from "../ports/run-link";
import { RunLink } from "../ports/run-link";
import { ValueStore } from "../ports/value-store";
import { ErrorType } from "../protocol/errors";
import type { Json } from "../protocol/json";
import { jsonText, parseJson } from "../protocol/json";
import { escapePath, groupPath, idString } from "../protocol/key";
import * as Wire from "../protocol/wire";

/**
 * How the in-memory Strait answers, beyond the rules of the protocol. The names are those of `flows.json`.
 *
 * @internal
 */
export interface StraitScript {
  /** The save request of that number, counted from 1, gets this error. */
  readonly errors?: ReadonlyArray<{
    readonly request: number;
    readonly status: number;
    readonly code: string;
  }>;
  /** The row that a wait gets when it opens, by name: it resolved already. */
  readonly open?: Readonly<Record<string, Partial<Wire.Row>>>;
  /** The pages of the journal after a key. */
  readonly pages?: Readonly<Record<string, Wire.StepsPage>>;
  /** The save of that number, counted from 1, is answered with a pause. */
  readonly pause_on_save?: number;
  /** The waits to resolve, by name, when the step of the key is saved. */
  readonly resolve_after?: Readonly<Record<string, readonly string[]>>;
  /** The delay before the next try, by name. Absent means 0. */
  readonly retry_in_ms?: Readonly<Record<string, number>>;
  /** The number of tries of a step, by name. Absent means 1. */
  readonly tries?: Readonly<Record<string, number>>;
}

/**
 * Rules a test engine adds to the in-memory Strait, as the server has them: what a wait that opens finds already
 * done, and whether a failed try gets another try.
 *
 * @internal
 */
export interface StraitRules {
  /** The fields of a wait that resolved as it opened, such as a sleep until a time that passed, or `undefined`. */
  readonly open?: (
    step: Wire.StepWrite,
    key: string
  ) => Partial<Wire.Row> | undefined;
  /** The delay before the next try of a failed try, in milliseconds, or `undefined` when it gets none. */
  readonly retry?: (
    step: Wire.StepWrite,
    attempt: number
  ) => number | undefined;
}

type MutableRow = { -readonly [K in keyof Wire.Row]: Wire.Row[K] };

const isFinal = (row: Wire.Row): boolean =>
  row.state === "completed" || row.state === "failed";
const triesOf = (row: Wire.Row): number => row.attempt ?? 1;
const retryable = (error: Wire.StepErrorBody | undefined): boolean =>
  error?.retry !== false;

const decodeRequest = Schema.decodeUnknownEffect(Wire.SaveRequest);

const errorText = (code: string): string =>
  `{"error":{"code":"${code}","message":"in-memory Strait"},"request_id":"req_memory"}`;

/**
 * Strait in memory, for one run: the journal, the save rules, the pages and the values. It is what the tests of the
 * core run against, and what the test engine of `@strait/ts/testing` is made of.
 *
 * @internal
 */
export class InMemoryStrait {
  readonly script: StraitScript;
  private readonly rules: StraitRules;
  private readonly rows = new Map<string, MutableRow>();
  private readonly order: string[] = [];
  /** Every save request, as sent. */
  readonly requests: string[] = [];
  /** The save requests that were saved. */
  readonly saves: string[] = [];
  private readonly resolved = new Set<string>();
  private seen: number;
  /** The values in object storage, by key. A test may change one. */
  readonly values = new Map<string, Uint8Array>();
  uploads: number;
  downloads: number;
  badBodies: number;

  constructor(
    script: StraitScript = {},
    journal: readonly Wire.Row[] = [],
    rules: StraitRules = {}
  ) {
    this.script = script;
    this.rules = rules;
    this.seen = 0;
    this.uploads = 0;
    this.downloads = 0;
    this.badBodies = 0;
    for (const row of journal) {
      this.put({ ...row });
    }
  }

  /** The rows of the journal, in the order they were first saved. */
  journal(): readonly Wire.Row[] {
    return this.order.map((key) => ({ ...(this.rows.get(key) as MutableRow) }));
  }

  /**
   * Resolves the open wait of that name, as Strait does when its time comes, its event is sent or its child ends:
   * it becomes `completed`, or what `fields` say. Returns whether a wait was open.
   */
  resolveWait(
    name: string,
    fields: Partial<Wire.Row> = {},
    branch?: string
  ): boolean {
    for (const row of this.rows.values()) {
      if (
        row.name === name &&
        row.state === "waiting" &&
        (branch === undefined || (row.branch ?? "") === branch)
      ) {
        row.state = "completed";
        Object.assign(row, fields);
        this.seen += 1;
        return true;
      }
    }
    return false;
  }

  /**
   * Resolves the open wait of the row with that key, as Strait does when it decides it: the row takes `fields`.
   * Returns whether the row was waiting.
   */
  resolveRow(key: string, fields: Partial<Wire.Row>): boolean {
    const row = this.rows.get(key);
    if (row?.state !== "waiting") {
      return false;
    }
    Object.assign(row, fields);
    this.seen += 1;
    return true;
  }

  /** The `RunLink` and `ValueStore` of this Strait. */
  get layer(): Layer.Layer<RunLink | ValueStore, never, Digest.Digest> {
    const strait = this;
    const link = Layer.succeed(RunLink, {
      save: (body) => strait.save(body),
      steps: (query) => Effect.sync(() => strait.page(query)),
    });
    const store = Layer.effect(
      ValueStore,
      Effect.gen(function* () {
        const digest = yield* Digest.Digest;
        return {
          upload: (bytes: Uint8Array) =>
            Effect.gen(function* () {
              const sum = Hex.encode(
                yield* digest.digest(Digest.sha256, bytes)
              );
              strait.uploads += 1;
              const key = `values/v${strait.uploads}`;
              strait.values.set(key, bytes);
              return {
                key,
                size: bytes.length,
                sha256: sum,
              } satisfies Wire.ValueRef;
            }),
          download: (ref: Wire.ValueRef) =>
            Effect.suspend(() => {
              strait.downloads += 1;
              const bytes = strait.values.get(ref.key);
              return bytes === undefined
                ? Effect.fail(
                    new LinkError({
                      message: `no value ${ref.key}`,
                      status: 404,
                    })
                  )
                : Effect.succeed(bytes);
            }),
        };
      })
    );
    return Layer.merge(link, store);
  }

  private put(row: MutableRow): void {
    const key = idString(rowId(row));
    if (!this.rows.has(key)) {
      this.order.push(key);
    }
    this.rows.set(key, row);
  }

  private save(body: string): Effect.Effect<SaveAnswer> {
    const strait = this;
    return Effect.gen(function* () {
      strait.requests.push(body);
      const scripted = strait.script.errors?.find(
        (error) => error.request === strait.requests.length
      );
      if (scripted !== undefined) {
        return { status: scripted.status, body: errorText(scripted.code) };
      }
      const request = yield* parseJson(body).pipe(
        Effect.flatMap(decodeRequest),
        Effect.result
      );
      if (Result.isFailure(request)) {
        strait.badBodies += 1;
        return { status: 400, body: errorText("bad_request") };
      }
      strait.saves.push(body);
      const resolved: Wire.Row[] = [];
      const saved = request.success.steps.map((step) =>
        strait.saveStep(step, resolved)
      );
      const reply: Wire.SaveReply = {
        saved,
        ...(resolved.length === 0 ? {} : { resolved }),
        ...(strait.seen === 0 ? {} : { seen: strait.seen }),
        ...(strait.script.pause_on_save === strait.saves.length
          ? { pause: true }
          : {}),
      };
      return { status: 200, body: yield* jsonText(reply as unknown as Json) };
    });
  }

  /** Saves one step as Strait does: the first save wins, and a repeat gets the saved row. */
  private saveStep(step: Wire.StepWrite, resolved: Wire.Row[]): Wire.SavedStep {
    const old = this.rows.get(idString(rowId(step)));
    if (old !== undefined && keepsOld(old, step)) {
      return savedOf(old, false);
    }
    const row = rowOfStep(step);
    if (
      step.state === "failed" &&
      (step.type === "run" || step.type === "cleanup")
    ) {
      this.retryRow(row, step);
    } else if (step.state === "waiting") {
      this.openWait(row, step);
    } else if (step.type === "defer") {
      row.order =
        1 +
        [...this.rows.values()].filter((other) => other.type === "defer")
          .length;
    }
    this.put(row);
    if (step.type === "race" || step.type === "all") {
      this.closeLosers(rowId(step), step.decided_by ?? "");
    }
    for (const name of this.script.resolve_after?.[step.name] ?? []) {
      this.resolve(name, resolved);
    }
    return savedOf(row, true);
  }

  /** Turns a failed attempt with tries left into a running row with a retry time. */
  private retryRow(row: MutableRow, step: Wire.StepWrite): void {
    if (this.rules.retry !== undefined) {
      const delay = retryable(step.error)
        ? this.rules.retry(step, triesOf(row))
        : undefined;
      if (delay !== undefined) {
        row.state = "running";
        row.attempt = triesOf(row);
        row.retry_in_ms = delay;
      }
      return;
    }
    if (
      retryable(step.error) &&
      triesOf(row) < Math.max(this.script.tries?.[step.name] ?? 1, 1)
    ) {
      row.state = "running";
      row.attempt = triesOf(row);
      row.retry_in_ms = this.script.retry_in_ms?.[step.name] ?? 0;
    }
  }

  /** Opens a wait: closed at once under a losing branch, or resolved by the script. */
  private openWait(row: MutableRow, step: Wire.StepWrite): void {
    const open = this.script.open?.[step.name];
    if (this.loserBranch(step.branch ?? "")) {
      row.state = "failed";
      row.error = {
        type: ErrorType.branchCanceled,
        message: "another branch decided",
      };
      return;
    }
    const decided = this.rules.open?.(step, idString(rowId(step)));
    if (decided !== undefined) {
      Object.assign(row, decided);
    } else if (open !== undefined) {
      Object.assign(row, open);
    } else if (this.resolved.has(step.name)) {
      row.state = "completed";
    }
  }

  /** Closes the open waits under the branches of a group that did not decide it. */
  private closeLosers(
    group: { branch: string; name: string; counter: number },
    winner: string
  ): void {
    const prefix = groupPath(group);
    for (const row of this.rows.values()) {
      const branch = row.branch ?? "";
      if (
        branch.startsWith(prefix) &&
        !branch.startsWith(prefix + escapePath(winner)) &&
        row.state === "waiting"
      ) {
        row.state = "failed";
        row.error = {
          type: ErrorType.branchCanceled,
          message: "another branch decided",
        };
      }
    }
  }

  /** Whether a branch is under a decided group, in another branch than the one that decided it. */
  private loserBranch(branch: string): boolean {
    for (const row of this.rows.values()) {
      if ((row.type !== "race" && row.type !== "all") || !isFinal(row)) {
        continue;
      }
      const prefix = groupPath(rowId(row));
      if (
        branch.startsWith(prefix) &&
        !branch.startsWith(prefix + escapePath(row.decided_by ?? ""))
      ) {
        return true;
      }
    }
    return false;
  }

  /** Resolves the open wait of that name now, or the next one that opens. */
  private resolve(name: string, resolved: Wire.Row[]): void {
    for (const row of this.rows.values()) {
      if (row.name === name && row.state === "waiting") {
        row.state = "completed";
        this.seen += 1;
        resolved.push({ ...row });
        return;
      }
    }
    this.resolved.add(name);
  }

  private page(query: StepsQuery): Wire.StepsPage {
    if (query.after !== undefined) {
      return this.script.pages?.[query.after] ?? { steps: [] };
    }
    return { steps: [] };
  }
}

/** The row of a save as the answer has it. */
const savedOf = (row: Wire.Row, fresh: boolean): Wire.SavedStep => {
  const echo = !fresh || (row.state === "completed" && row.type !== "run");
  return {
    fresh,
    state: row.state,
    ...((row.attempt ?? 1) > 1 ? { attempt: row.attempt } : {}),
    ...(echo && "result" in row ? { result: row.result } : {}),
    ...(echo && row.result_ref !== undefined
      ? { result_ref: row.result_ref }
      : {}),
    ...((!fresh || row.state === "failed") && row.error !== undefined
      ? { error: row.error }
      : {}),
    ...(row.retry_in_ms === undefined ? {} : { retry_in_ms: row.retry_in_ms }),
    ...(row.decided_by === undefined ? {} : { decided_by: row.decided_by }),
    ...(row.timed_out === undefined ? {} : { timed_out: row.timed_out }),
    ...(row.child === undefined ? {} : { child: row.child }),
  };
};

/** Whether a saved row stands against a new write: final, waiting, or not an older attempt. */
const keepsOld = (old: MutableRow, step: Wire.StepWrite): boolean =>
  isFinal(old) ||
  old.state === "waiting" ||
  (step.attempt ?? 1) <= triesOf(old);

/** The row a step write makes, before the save rules apply. */
const rowOfStep = (step: Wire.StepWrite): MutableRow => ({
  ...(step.branch === undefined ? {} : { branch: step.branch }),
  name: step.name,
  ...(step.counter === undefined ? {} : { counter: step.counter }),
  type: step.type,
  state: step.state,
  ...(step.attempt === undefined ? {} : { attempt: step.attempt }),
  ...("result" in step ? { result: step.result } : {}),
  ...(step.result_ref === undefined ? {} : { result_ref: step.result_ref }),
  ...(step.error === undefined ? {} : { error: step.error }),
  ...(step.decided_by === undefined ? {} : { decided_by: step.decided_by }),
});
