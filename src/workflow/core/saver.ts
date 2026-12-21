import { Clock, Deferred, Effect, Option, Random, Schema } from "effect";
import type { Digest } from "effect/crypto";
import { RunLink } from "../ports/run-link";
import { Telemetry } from "../ports/telemetry";
import { ValueStore } from "../ports/value-store";
import { ErrorType } from "../protocol/errors";
import { jsonSize, jsonText, parseJson } from "../protocol/json";
import { idString } from "../protocol/key";
import { Limits, PROTOCOL_VERSION } from "../protocol/limits";
import * as Wire from "../protocol/wire";
import type { Control } from "./control";
import { ended } from "./control";
import type { CallState } from "./state";
import { codeChanged, failedWith, rowId, stopped } from "./state";

/** What the client does with an answer to a save, as `errors.json` says. @internal */
export type SaveAction =
  | { readonly _tag: "Done" }
  | { readonly _tag: "SendAgain"; readonly retryAfterMs: number }
  | { readonly _tag: "UploadAgain" }
  | { readonly _tag: "End"; readonly outcome: Wire.Outcome };

const LooseAnswer = Schema.Struct({
  error: Schema.Struct({
    code: Schema.optionalKey(Schema.String),
    message: Schema.optionalKey(Schema.String),
    field: Schema.optionalKey(Schema.String),
    details: Schema.optionalKey(Schema.Array(Schema.String)),
    retry_after_ms: Schema.optionalKey(Schema.Number),
    minimum_version: Schema.optionalKey(Schema.String),
    maximum_version: Schema.optionalKey(Schema.String),
  }),
  request_id: Schema.optionalKey(Schema.String),
});
const readAnswer = Schema.decodeUnknownOption(LooseAnswer);

/** The most code points of {@link refusalDetail}, inside the limit of a message. */
const DETAIL_CHARACTERS = 800;

/**
 * What Strait said about a refusal, to follow its code: its message, the field it names, its details and the request
 * id, as far as the answer has them, in parentheses. Empty when it has none; at most 800 code points inside, so the
 * message of the outcome stays within its limit.
 *
 * @internal
 */
export const refusalDetail = (answer: unknown): string => {
  const read = Option.getOrUndefined(readAnswer(answer));
  const error = read?.error;
  const parts = [
    error?.message,
    error?.field === undefined ? undefined : `field ${error.field}`,
    ...(error?.details ?? []),
    read?.request_id === undefined ? undefined : `request ${read.request_id}`,
  ].filter((part): part is string => part !== undefined && part !== "");
  if (parts.length === 0) {
    return "";
  }
  const text = [...parts.join("; ")];
  const kept =
    text.length > DETAIL_CHARACTERS
      ? `${text.slice(0, DETAIL_CHARACTERS - 3).join("")}...`
      : text.join("");
  return ` (${kept})`;
};

/**
 * Says what the client does with an answer to a save: done, send the same bytes again, upload the values again once,
 * or end the call. A code the client does not know is read by its status.
 *
 * @internal
 */
export const saveActionOf = (status: number, answer: unknown): SaveAction => {
  if (status === 200) {
    return { _tag: "Done" };
  }
  const error = Option.getOrUndefined(readAnswer(answer))?.error;
  const code = error?.code ?? "";
  const retryAfterMs = error?.retry_after_ms ?? 0;
  const end = (outcome: Wire.Outcome): SaveAction => ({ _tag: "End", outcome });
  const detail = refusalDetail(answer);
  const stop = end(stopped(`Strait refused the save: ${code}${detail}`));
  const range =
    error?.maximum_version === undefined
      ? ""
      : `; Strait speaks protocol ${error.minimum_version ?? "?"} to ${error.maximum_version}`;
  switch (code) {
    case "upgrade_required":
      return end(
        failedWith(
          ErrorType.protocolError,
          `Strait needs a newer @strait/ts: this client speaks protocol ${PROTOCOL_VERSION}${range}. Update @strait/ts.`
        )
      );
    case "server_older":
      return end(
        failedWith(
          ErrorType.protocolError,
          `Strait is older than this @strait/ts: this client speaks protocol ${PROTOCOL_VERSION}${range}. Update the Strait server, or use a version of @strait/ts that speaks its protocol.`
        )
      );
    case "bad_request":
    case "too_large":
      return end(
        failedWith(
          ErrorType.protocolError,
          `Strait refused the save: ${code}${detail}`
        )
      );
    case "authentication_required":
    case "forbidden":
    case "not_found":
    case "claim_lost":
    case "run_ended":
      return stop;
    case "code_changed":
      return end(codeChanged("Strait found that the code changed"));
    case "too_many_steps":
      return end(
        failedWith(ErrorType.tooManySteps, "the journal of the run is full")
      );
    case "unsupported_step_type":
      return end(
        failedWith(
          ErrorType.unsupportedStepType,
          `Strait does not know this type of step${range}`
        )
      );
    case "value_missing":
      return { _tag: "UploadAgain" };
    case "rate_limited":
    case "internal_error":
    case "service_unavailable":
      return { _tag: "SendAgain", retryAfterMs };
    default:
      break;
  }
  if ([401, 403, 404, 409, 410].includes(status)) {
    return stop;
  }
  if (status === 408 || status === 425 || status === 429 || status >= 500) {
    return { _tag: "SendAgain", retryAfterMs };
  }
  return end(
    failedWith(
      ErrorType.protocolError,
      `Strait refused the save with status ${status}${detail}`
    )
  );
};

interface SaveItem {
  readonly done: Deferred.Deferred<Wire.Row, Control>;
  raw: string;
  readonly size: number;
  step: Wire.StepWrite;
  taken: boolean;
  readonly wait: boolean;
}

/** The overhead of a save request around its steps, with room for met and seen. */
const ENVELOPE_BYTES = 64;

/** The bytes of a save request, with each step as it was encoded once. @internal */
export const saveBody = (
  met: number | undefined,
  seen: number,
  steps: readonly string[]
): string => {
  let body = "{";
  if (met !== undefined) {
    body += `"met":${met},`;
  }
  if (seen !== 0) {
    body += `"seen":${seen},`;
  }
  return `${body}"steps":[${steps.join(",")}]}`;
};

/**
 * The row after a save: the state and the rest as Strait answered. A fresh row has what the client sent where the
 * answer leaves a field out.
 *
 * @internal
 */
export const rowOfSave = (
  step: Wire.StepWrite,
  saved: Wire.SavedStep
): Wire.Row => {
  const keepSent =
    saved.fresh === true &&
    !("result" in saved || "result_ref" in saved || "error" in saved);
  const from: Partial<Wire.Row> = keepSent ? step : saved;
  const attempt =
    saved.attempt ?? (saved.fresh === true ? step.attempt : undefined);
  const decidedBy =
    saved.decided_by ?? (saved.fresh === true ? step.decided_by : undefined);
  return {
    ...(step.branch === undefined ? {} : { branch: step.branch }),
    name: step.name,
    ...(step.counter === undefined ? {} : { counter: step.counter }),
    type: step.type,
    state: saved.state,
    ...(attempt === undefined ? {} : { attempt }),
    ...("result" in from ? { result: from.result } : {}),
    ...(from.result_ref === undefined ? {} : { result_ref: from.result_ref }),
    ...(from.error === undefined ? {} : { error: from.error }),
    ...(saved.retry_in_ms === undefined
      ? {}
      : { retry_in_ms: saved.retry_in_ms }),
    ...(decidedBy === undefined ? {} : { decided_by: decidedBy }),
    ...(saved.timed_out === undefined ? {} : { timed_out: saved.timed_out }),
    ...(saved.child === undefined ? {} : { child: saved.child }),
  };
};

const decodeReply = Schema.decodeUnknownEffect(Wire.SaveReply);

/** The services of the saver. @internal */
export type SaverServices = RunLink | ValueStore | Digest.Digest;

/**
 * Saves the steps of one call. Saves of branches that end together go in one request; the first save of a call goes
 * alone, and at most 8 are without an answer. A request that got no answer is sent again with the same bytes.
 *
 * @internal
 */
export class Saver {
  private readonly state: CallState;
  private pending: SaveItem[] = [];
  private inFlight: number;
  private firstSent: boolean;
  private firstDone: boolean;
  private signal = Deferred.makeUnsafe<void>();
  private requests: number;

  constructor(state: CallState) {
    this.state = state;
    this.inFlight = 0;
    this.firstSent = false;
    this.firstDone = false;
    this.requests = 0;
    state.whenEnded(() => this.signalSaves());
  }

  private signalSaves(): void {
    Deferred.doneUnsafe(this.signal, Effect.void);
    this.signal = Deferred.makeUnsafe<void>();
  }

  private canSend(): boolean {
    if (this.pending.length === 0) {
      return false;
    }
    if (!this.firstDone) {
      return !this.firstSent;
    }
    return this.inFlight < Limits.savesInFlight;
  }

  private takeBatch(): { readonly batch: SaveItem[]; readonly first: boolean } {
    const kind = this.pending[0]?.wait ?? false;
    const batch: SaveItem[] = [];
    const rest: SaveItem[] = [];
    let size = ENVELOPE_BYTES;
    for (const item of this.pending) {
      const fits =
        batch.length === 0 || size + item.size <= Limits.saveRequestBytes;
      if (
        item.wait === kind &&
        batch.length < Limits.saveRequestSteps &&
        fits
      ) {
        item.taken = true;
        batch.push(item);
        size += item.size;
      } else {
        rest.push(item);
      }
    }
    this.pending = rest;
    this.inFlight += 1;
    const first = !this.firstSent;
    this.firstSent = true;
    return { batch, first };
  }

  /** A request has its answer: the next saves may go. */
  private sent(first: boolean): void {
    this.inFlight -= 1;
    if (first) {
      this.firstDone = true;
    }
    this.signalSaves();
  }

  private drop(item: SaveItem): void {
    this.pending = this.pending.filter((other) => other !== item);
  }

  private nextRequest(): number {
    this.requests += 1;
    return this.requests;
  }

  /**
   * Saves one step and returns the row as it is in the journal now. The branch goes on with that row, not with what
   * it sent. A save that started finishes even when its branch is stopped.
   */
  readonly save = (
    step: Wire.StepWrite
  ): Effect.Effect<Wire.Row, Control, SaverServices> => {
    const saver = this;
    const { state } = this;
    return Effect.uninterruptible(
      Effect.gen(function* () {
        const raw = yield* jsonText(step);
        const item: SaveItem = {
          step,
          raw,
          size: jsonSize(raw) + 1,
          wait: step.state === "waiting",
          taken: false,
          done: Deferred.makeUnsafe<Wire.Row, Control>(),
        };
        saver.pending.push(item);
        while (!item.taken) {
          if (state.end !== undefined) {
            saver.drop(item);
            return yield* ended;
          }
          if (saver.canSend()) {
            const { batch, first } = saver.takeBatch();
            yield* saver.send(batch, first);
            saver.sent(first);
          } else {
            yield* Deferred.await(saver.signal);
          }
        }
        return yield* Deferred.await(item.done);
      })
    );
  };

  /** Sends one request until it has an answer, and gives each step of it its row. */
  private readonly send = (
    batch: SaveItem[],
    first: boolean
  ): Effect.Effect<void, never, SaverServices> => {
    const saver = this;
    const { state } = this;
    return Effect.gen(function* () {
      const met = first ? state.met.size : undefined;
      const { seen } = state;
      const result = yield* saver.sendRequest(batch, met, seen).pipe(
        Effect.flatMap((reply) => saver.applyReply(reply, batch)),
        Effect.exit
      );
      if (result._tag === "Failure") {
        for (const item of batch) {
          Deferred.doneUnsafe(item.done, Effect.fail(ended));
        }
      }
    });
  };

  /**
   * Sends the same bytes again after a failure, after 100 ms and doubling up to 5 s, with jitter, never before
   * `retry_after_ms`, until the timeout of the call.
   */
  private readonly sendRequest = (
    batch: SaveItem[],
    met: number | undefined,
    seen: number
  ): Effect.Effect<Wire.SaveReply, Control, SaverServices> => {
    const saver = this;
    const { state } = this;
    return Effect.gen(function* () {
      let delay: number = Limits.saveRetryFirstMs;
      let uploadedAgain = false;
      while (true) {
        const body = saveBody(
          met,
          seen,
          batch.map((item) => item.raw)
        );
        const action = yield* saver.sendOnce(body);
        switch (action._tag) {
          case "Reply":
            return yield* saver.readReply(action.parsed, batch.length);
          case "End":
            state.endWith(action.outcome);
            return yield* ended;
          case "UploadAgain":
            if (uploadedAgain || !(yield* saver.uploadAgain(batch))) {
              state.endWith(
                failedWith(
                  ErrorType.valueUnavailable,
                  "a value of the save is gone and could not be uploaded again"
                )
              );
              return yield* ended;
            }
            uploadedAgain = true;
            break;
          default:
            yield* saver.waitToSendAgain(delay, action.retryAfterMs);
            delay = Math.min(delay * 2, Limits.saveRetryMostMs);
        }
      }
    });
  };

  /** Sends one request and says what to do with its answer. No answer in time is sent again. */
  private readonly sendOnce = (
    body: string
  ): Effect.Effect<
    | { readonly _tag: "Reply"; readonly parsed: Option.Option<unknown> }
    | Exclude<SaveAction, { readonly _tag: "Done" }>,
    Control,
    RunLink
  > => {
    const saver = this;
    const { state } = this;
    return Effect.gen(function* () {
      saver.nextRequest();
      if (state.end !== undefined) {
        return yield* ended;
      }
      const link = yield* RunLink;
      const answer = yield* Effect.raceFirst(
        link
          .save(body)
          .pipe(
            Effect.timeoutOption(Limits.saveAnswerTimeoutMs),
            Effect.option,
            Effect.map(Option.flatten)
          ),
        Deferred.await(state.endSignal).pipe(Effect.as(undefined))
      );
      if (answer === undefined) {
        return yield* ended;
      }
      if (Option.isNone(answer)) {
        return { _tag: "SendAgain", retryAfterMs: 0 } as const;
      }
      const parsed = yield* parseJson(answer.value.body).pipe(Effect.option);
      const action = saveActionOf(
        answer.value.status,
        Option.getOrUndefined(parsed)
      );
      return action._tag === "Done"
        ? ({ _tag: "Reply", parsed } as const)
        : action;
    });
  };

  /** Sleeps before the same save goes again. The call stops when the wait would pass its timeout. */
  private readonly waitToSendAgain = (
    delay: number,
    retryAfterMs: number
  ): Effect.Effect<void, Control> => {
    const saver = this;
    const { state } = this;
    return Effect.gen(function* () {
      const telemetry = yield* Telemetry;
      const half = Math.floor(delay / 2);
      const wait = Math.max(
        half + (yield* Random.nextIntBetween(0, half)),
        retryAfterMs
      );
      const now = yield* Clock.currentTimeMillis;
      if (now + wait > state.timeoutEnd) {
        state.endWith(
          stopped("the saves failed until the timeout of the call")
        );
        return yield* ended;
      }
      yield* telemetry.emit({
        kind: "save_sent_again",
        request: saver.requests,
        delayMs: wait,
      });
      const woke = yield* Effect.raceFirst(
        Effect.sleep(wait).pipe(Effect.as("timer" as const)),
        Deferred.await(state.endSignal).pipe(Effect.as("ended" as const))
      );
      if (woke === "ended") {
        return yield* ended;
      }
    });
  };

  /** Reads the answer to a save that Strait took. An answer the client cannot read ends the call. */
  private readonly readReply = (
    parsed: Option.Option<unknown>,
    steps: number
  ): Effect.Effect<Wire.SaveReply, Control> => {
    const { state } = this;
    const refuse = Effect.suspend(() => {
      state.endWith(
        failedWith(
          ErrorType.protocolError,
          "Strait answered a save with a message the client cannot read"
        )
      );
      return Effect.fail(ended);
    });
    if (Option.isNone(parsed)) {
      return refuse;
    }
    return decodeReply(parsed.value).pipe(
      Effect.orElseSucceed(() => undefined),
      Effect.flatMap((reply) =>
        reply === undefined || reply.saved.length !== steps
          ? refuse
          : Effect.succeed(reply)
      )
    );
  };

  /** Uploads the value under a reference again and returns its new reference. */
  private readonly uploadRefAgain = (
    ref: Wire.ValueRef
  ): Effect.Effect<Wire.ValueRef, "gone", ValueStore> => {
    const { state } = this;
    return Effect.gen(function* () {
      const text = state.values.get(ref.key);
      if (text === undefined) {
        return yield* Effect.fail("gone" as const);
      }
      const store = yield* ValueStore;
      const next = yield* store
        .upload(new TextEncoder().encode(text))
        .pipe(Effect.mapError(() => "gone" as const));
      state.values.set(next.key, text);
      return next;
    });
  };

  /** A copy of a wait whose input is uploaded again, or the wait itself when it names none. */
  private readonly waitAgain = (
    wait: Wire.WaitBody
  ): Effect.Effect<Wire.WaitBody, "gone", ValueStore> =>
    wait.input_ref === undefined
      ? Effect.succeed(wait)
      : this.uploadRefAgain(wait.input_ref).pipe(
          Effect.map((ref) => ({ ...wait, input_ref: ref }))
        );

  /** A copy of a step whose values are uploaded again. */
  private readonly stepAgain = (
    step: Wire.StepWrite
  ): Effect.Effect<Wire.StepWrite, "gone", ValueStore> => {
    const saver = this;
    return Effect.gen(function* () {
      let updated: Wire.StepWrite = step;
      if (step.result_ref !== undefined) {
        updated = {
          ...updated,
          result_ref: yield* saver.uploadRefAgain(step.result_ref),
        };
      }
      if (step.wait !== undefined) {
        updated = { ...updated, wait: yield* saver.waitAgain(step.wait) };
      }
      if (step.branches !== undefined) {
        const branches: Record<string, Wire.WaitBody> = {};
        for (const [label, body] of Object.entries(step.branches)) {
          branches[label] = yield* saver.waitAgain(body);
        }
        updated = { ...updated, branches };
      }
      return updated;
    });
  };

  /**
   * Uploads once more the values that the steps of a request refer to, after Strait said one is missing: the result
   * of a step, the input of an invoke, and the inputs of the branches of a select.
   */
  private readonly uploadAgain = (
    batch: SaveItem[]
  ): Effect.Effect<boolean, never, ValueStore> => {
    const saver = this;
    return Effect.forEach(batch, (item) =>
      Effect.gen(function* () {
        const updated = yield* saver.stepAgain(item.step);
        item.step = updated;
        item.raw = yield* jsonText(updated);
      })
    ).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false)
    );
  };

  /**
   * Takes the rows of an answer: the saved steps, the waits that resolved meanwhile, and a pause. If the answer has
   * more resolved rows than fit, it reads them before the branches go on.
   */
  private readonly applyReply = (
    reply: Wire.SaveReply,
    batch: SaveItem[]
  ): Effect.Effect<void, Control, RunLink | Digest.Digest> => {
    const { state } = this;
    return Effect.gen(function* () {
      const telemetry = yield* Telemetry;
      let at = yield* Clock.currentTimeMillis;
      for (const row of reply.resolved ?? []) {
        state.resolveRow(row, at);
      }
      state.seen = Math.max(state.seen, reply.seen ?? 0);
      if (reply.pause === true) {
        state.pause = true;
      }
      const rows = batch.map((item, i) => {
        const saved = reply.saved[i] as Wire.SavedStep;
        const row = state.mergeRow(rowOfSave(item.step, saved), at);
        state.met.add(idString(rowId(row)));
        return row;
      });
      let more = reply.more === true;
      const link = yield* RunLink;
      while (more) {
        const { seen } = state;
        const page = yield* link.steps({ seen }).pipe(
          Effect.catch(() => {
            state.endWith(stopped("the resolved waits could not be read"));
            return Effect.fail(ended);
          })
        );
        at = yield* Clock.currentTimeMillis;
        for (const row of page.steps) {
          state.resolveRow(row, at);
        }
        if ((page.seen ?? 0) <= seen && page.more === true) {
          state.endWith(
            failedWith(
              ErrorType.protocolError,
              "the page of resolved waits did not move on"
            )
          );
          return yield* ended;
        }
        state.seen = Math.max(state.seen, page.seen ?? 0);
        more = page.more === true;
      }
      for (const [i, item] of batch.entries()) {
        const row = rows[i] as Wire.Row;
        yield* telemetry.emit({
          kind: "step_saved",
          name: row.name,
          branch: row.branch ?? "",
          state: row.state,
        });
        Deferred.doneUnsafe(item.done, Effect.succeed(row));
      }
    });
  };
}
