/**
 * `strait.triggerMany` as an Effect. Jobs go through the bulk trigger of the API, as many inputs in a request as it
 * takes; workflows, and triggers that a job may buffer, go one by one, because the bulk trigger knows neither.
 *
 * Every input has an idempotency key of its own. A bulk request starts all of its runs or none, so after each request it
 * is known which inputs have a run, and the error of a call that did not get every input through says it for each.
 *
 * @module
 */
import { Effect, Result } from "effect";
import type { SecureRandom } from "effect/crypto";
import type {
  BulkTriggerItem,
  BulkTriggerResponse,
} from "../client/_generated/types";
import type { StraitError } from "../client/errors";
import { straitError } from "../client/errors";
import { keyProblem } from "../client/idempotency-key";
import { RunId } from "../client/ids";
import { jsonSize, jsonText } from "../workflow/protocol/json";
import type { AnyHandle, AnyTriggered, Target } from "./calls";
import type { TriggerManyItem, TriggerManyOptions } from "./types";

/** The most items of one bulk trigger, the default of the server. One that takes less answers 400. */
export const BULK_ITEMS = 500;
/** The most bytes of one bulk trigger. The server takes 1 MB by default; one that takes less answers 413. */
export const BULK_BYTES = 1_000_000;

/** What the bulk calls need of the client. */
export interface ManyDeps {
  readonly bulk: (
    target: Target,
    items: readonly BulkTriggerItem[]
  ) => Effect.Effect<BulkTriggerResponse, StraitError>;
  /** Finds the target in Strait, so that a slug it does not have fails before anything is sent. */
  readonly find: (target: Target) => Effect.Effect<void, StraitError>;
  readonly handleOf: (target: Target, id: RunId) => AnyHandle;
  readonly random: SecureRandom.SecureRandom["Service"];
  /** Triggers one run, from a payload that was checked. */
  readonly start: (
    target: Target,
    payload: unknown,
    options: Omit<TriggerManyOptions, "idempotencyKey" | "idempotencyKeys"> & {
      readonly idempotencyKey: string;
    }
  ) => Effect.Effect<AnyTriggered, StraitError>;
}

/** One input that was checked, with its place in the list. */
interface Input {
  readonly index: number;
  readonly key: string;
  readonly payload: unknown;
}

/** What one request sends: inputs for the bulk trigger, or one input on its own. */
interface Batch {
  readonly alone: boolean;
  readonly inputs: readonly Input[];
}

const invalid = (what: string, field: string) =>
  straitError("strait.invalid_input", what, { field });

/** The key of each input: those that were given, or new ones. */
export const keysOf = Effect.fnUntraced(function* (
  count: number,
  given: unknown,
  random: ManyDeps["random"]
) {
  if (given === undefined) {
    return yield* Effect.all(
      Array.from({ length: count }, () => random.uuidV4())
    );
  }
  if (!Array.isArray(given) || given.length !== count) {
    return yield* invalid(
      `idempotencyKeys takes one key for each input: a list of ${count}`,
      "idempotencyKeys"
    );
  }
  const seen = new Map<unknown, number>();
  for (const [index, key] of given.entries()) {
    const field = `idempotencyKeys.${index}`;
    const problem = keyProblem(key ?? null, field);
    if (problem !== undefined) {
      return yield* problem;
    }
    const first = seen.get(key);
    if (first !== undefined) {
      return yield* invalid(
        `The inputs ${first} and ${index} have the same idempotency key, so the second would get the run of the first and start none`,
        field
      );
    }
    seen.set(key, index);
  }
  return given as readonly string[];
});

/** Puts the inputs in requests that the server takes. An input too large for the bulk trigger goes on its own. */
const batchesOf = Effect.fnUntraced(function* (
  inputs: readonly Input[],
  itemOf: (input: Input) => BulkTriggerItem
) {
  const batches: Batch[] = [];
  let open: Input[] = [];
  let bytes = 0;
  const close = () => {
    if (open.length > 0) {
      batches.push({ alone: false, inputs: open });
    }
    open = [];
    bytes = 0;
  };
  for (const input of inputs) {
    const size = jsonSize(yield* jsonText(itemOf(input))) + 1;
    if (size > BULK_BYTES) {
      close();
      batches.push({ alone: true, inputs: [input] });
      continue;
    }
    if (open.length === BULK_ITEMS || bytes + size > BULK_BYTES) {
      close();
    }
    open.push(input);
    bytes += size;
  }
  close();
  return batches;
});

/** A batch that was too large for the server, as smaller ones. */
const smaller = ({ inputs }: Batch): readonly Batch[] => {
  if (inputs.length === 1) {
    return [{ alone: true, inputs }];
  }
  const half = Math.ceil(inputs.length / 2);
  return [
    { alone: false, inputs: inputs.slice(0, half) },
    { alone: false, inputs: inputs.slice(half) },
  ];
};

/** What a server with a lower limit of items than {@link BULK_ITEMS} answers, with the status 400. */
const TOO_MANY_ITEMS = /maximum \d+ items per bulk trigger/u;

/** Whether the server takes the inputs of a request in smaller requests. It started none of them. */
const wantsSmaller = (error: StraitError, { inputs }: Batch): boolean =>
  error.status === 413 ||
  (error.status === 400 &&
    inputs.length > 1 &&
    TOO_MANY_ITEMS.test(error.message));

/** The statuses that refuse what was sent. After any other error the next request would fail as well. */
const ABOUT_THE_INPUT: ReadonlySet<number | undefined> = new Set([
  400, 413, 422,
]);

/**
 * Whether the server refused the request, so that no run of it exists. Without an answer nobody knows, and a timeout or
 * a conflict may come from an earlier try that did start one.
 */
const wasRefused = ({ code, status }: StraitError): boolean =>
  code === "not_found" ||
  (status !== undefined &&
    status >= 400 &&
    status < 500 &&
    status !== 408 &&
    status !== 409);

/** What became of the inputs so far. */
class Outcomes {
  first: StraitError | undefined;
  readonly #items = new Map<number, TriggerManyItem>();
  readonly #triggered = new Map<number, AnyTriggered>();

  /** The inputs of a batch, each with what it started. */
  took({ inputs }: Batch, all: readonly AnyTriggered[]) {
    for (const [at, { index, key }] of inputs.entries()) {
      const one = all[at];
      if (one === undefined) {
        continue;
      }
      this.#triggered.set(index, one);
      this.#items.set(index, {
        idempotencyKey: key,
        ...(one.started
          ? { state: "started", runId: one.id }
          : { state: "buffered" }),
      });
    }
  }

  /** The inputs of a batch that failed. */
  failed(
    { inputs }: Batch,
    error: StraitError,
    state: TriggerManyItem["state"]
  ) {
    this.first ??= error;
    const from = inputs[0]?.index ?? 0;
    this.#set(
      inputs,
      state,
      error,
      inputs.length === 1
        ? error.message
        : `The inputs ${from} to ${from + inputs.length - 1} went in one request, where item 0 is input ${from}. ${error.message}`
    );
  }

  /** The inputs of a batch that was not sent, because of the error of an earlier one. */
  notSent({ inputs }: Batch, error: StraitError) {
    this.#set(
      inputs,
      "not_started",
      error,
      `Not sent, because an earlier request failed. ${error.message}`
    );
  }

  #set(
    inputs: readonly Input[],
    state: TriggerManyItem["state"],
    { code }: StraitError,
    message: string
  ) {
    for (const { index, key } of inputs) {
      this.#items.set(index, { state, idempotencyKey: key, code, message });
    }
  }

  /** The runs in the order of the inputs, or the error that says what became of each input. */
  end(target: Target): Effect.Effect<readonly AnyTriggered[], StraitError> {
    const inOrder = <A>(of: ReadonlyMap<number, A>) =>
      [...of].sort(([a], [b]) => a - b).map(([, value]) => value);
    if (this.first === undefined) {
      return Effect.succeed(inOrder(this.#triggered));
    }
    const items = inOrder(this.#items);
    const count = (state: TriggerManyItem["state"]) =>
      items.filter((item) => item.state === state).length;
    if (count("not_started") === items.length) {
      return Effect.fail(this.first);
    }
    return Effect.fail(
      straitError(
        "strait.trigger_many_failed",
        `Of ${items.length} inputs of the ${target.kind} "${target.slug}", ${count("started")} started a run, ${count("buffered")} are buffered, ${count("not_started")} started none and ${count("unknown")} may have started one. The first error: ${this.first.message}`,
        { items, cause: this.first }
      )
    );
  }
}

/** What became of the inputs of a request that failed. */
const stateAfter = (error: StraitError): TriggerManyItem["state"] => {
  if (error.code === "strait.trigger_buffered") {
    return "buffered";
  }
  return wasRefused(error) ? "not_started" : "unknown";
};

/** Sends the batches in order. Goes on after an error about an input, and stops at any other. */
const sendAll = Effect.fnUntraced(function* (
  batches: readonly Batch[],
  send: (batch: Batch) => Effect.Effect<readonly AnyTriggered[], StraitError>
) {
  const outcomes = new Outcomes();
  const queue = [...batches];
  for (let batch = queue.shift(); batch; batch = queue.shift()) {
    const sent = yield* Effect.result(send(batch));
    if (Result.isSuccess(sent)) {
      outcomes.took(batch, sent.success);
      continue;
    }
    const error = sent.failure;
    if (!batch.alone && wantsSmaller(error, batch)) {
      queue.unshift(...smaller(batch));
      continue;
    }
    const state = stateAfter(error);
    outcomes.failed(batch, error, state);
    if (state !== "buffered" && !ABOUT_THE_INPUT.has(error.status)) {
      for (const left of queue.splice(0)) {
        outcomes.notSent(left, error);
      }
    }
  }
  return outcomes;
});

/** Triggers a run for each input that was checked, in order. */
export const startMany = Effect.fn("strait.startMany")(function* (
  { bulk, find, handleOf, random, start }: ManyDeps,
  target: Target,
  payloads: readonly unknown[],
  options: TriggerManyOptions,
  fields: Omit<BulkTriggerItem, "idempotency_key" | "payload">
) {
  const { idempotencyKey: _, idempotencyKeys, ...shared } = options;
  const keys = yield* keysOf(payloads.length, idempotencyKeys, random);
  if (keys.length === 0) {
    return [];
  }
  yield* find(target);
  const inputs = keys.map(
    (key, index): Input => ({ index, key, payload: payloads[index] })
  );
  const itemOf = ({ key, payload }: Input): BulkTriggerItem => ({
    ...fields,
    idempotency_key: key,
    ...(payload === undefined ? {} : { payload }),
  });

  const send = Effect.fnUntraced(function* ({ alone, inputs: sent }: Batch) {
    if (alone) {
      return yield* Effect.forEach(sent, ({ key, payload }) =>
        start(target, payload, { ...shared, idempotencyKey: key })
      );
    }
    const { results } = yield* bulk(target, sent.map(itemOf));
    if (results?.length !== sent.length) {
      return yield* straitError(
        "strait.decode",
        `Strait answered a bulk trigger of ${sent.length} inputs with ${results?.length ?? 0} runs`
      );
    }
    return results.map(
      ({ id }): AnyTriggered => ({
        ...handleOf(target, RunId(id)),
        started: true,
      })
    );
  });

  const oneByOne =
    target.kind === "workflow" ||
    target.holds !== undefined ||
    options.batchKey !== undefined ||
    options.debounceKey !== undefined;
  const batches = oneByOne
    ? inputs.map((input): Batch => ({ alone: true, inputs: [input] }))
    : yield* batchesOf(inputs, itemOf);
  const outcomes = yield* sendAll(batches, send);
  return yield* outcomes.end(target);
});
