/**
 * Following a run as it goes: the messages of its stream, opened again when it drops or closes early, until the run
 * has ended.
 *
 * @module
 */
import { Duration, Effect, Random, Stream } from "effect";
import type { HttpClient } from "effect/http";
import type { Run } from "../client/_generated/types";
import type { StraitError } from "../client/errors";
import type { ClientSettings } from "../client/http";
import type { RunId } from "../client/ids";
import { openRunStream, STATUS_CHANGE } from "../client/sse";
import { ENDED_RUN_STATUSES, isRunEnded } from "../client/status";
import type { RunStreamMessage } from "../client/types";

const FIRST_PAUSE_MS = 500;
const LONGEST_PAUSE_MS = 30_000;
/** How many tries in a row may fail: about a minute and a half of an API that is away. */
const MAX_FAILURES = 10;

const isWorthRetrying = ({ code, status }: StraitError): boolean =>
  code === "strait.transport" ||
  code === "strait.timeout" ||
  status === 408 ||
  status === 429 ||
  (status !== undefined && status >= 500 && status !== 501);

const ENDED: ReadonlySet<string | undefined> = new Set(ENDED_RUN_STATUSES);

/** The run has ended: nothing comes after it. */
const END: unique symbol = Symbol("the run has ended");
type Item = RunStreamMessage | typeof END;

/** What following one run remembers from one connection to the next. */
interface Memory {
  /** The message that said the run has ended, until the run is read for its result. */
  end: RunStreamMessage | undefined;
  /** Tries in a row that failed. */
  failures: number;
  /** The last status given. */
  given: string | undefined;
  /** Whether the stream was asked for before. */
  opened: boolean;
  /** Pauses since the last message. */
  pauses: number;
  /** The status the run had when it was read after a reopen, until the stream gives a status. */
  read: string | undefined;
  /** How long the server asked to wait before the next try. */
  retryAfterMs: number;
  /** The highest number of a status change: the server may send one twice. */
  seq: number;
}

const messageOf = (run: Run, runId: RunId): RunStreamMessage => ({
  type: STATUS_CHANGE,
  runId,
  status: run.status,
  ...(run.attempt === undefined ? {} : { attempt: run.attempt }),
  ...(run.error === undefined ? {} : { error: run.error }),
  ...(run.result === undefined ? {} : { result: run.result }),
});

/**
 * Gives the messages of a run's stream until the run has ended.
 *
 * - A message that says the run has ended has no result, so the run is read once, and the last message has both. The
 *   server does not close the stream then: this does.
 * - The server replays no message, so after each reopen the run is read once, and its status is given when it is not
 *   the last one given. A run that had ended before the first connection has no stream: it is read as well.
 * - Before each reopen there is a pause that doubles, with jitter, and starts again after a message. A `Retry-After`
 *   that is longer is waited for.
 * - A stream that cannot be opened, or a run that cannot be read, is tried again when that can help, and ends the
 *   stream with its error after {@link MAX_FAILURES} in a row; after the first when the retries of the client are off.
 */
export const subscribeEffect = (
  settings: ClientSettings,
  getRun: (input: {
    readonly path: { readonly run_id: RunId };
  }) => Effect.Effect<Run, StraitError>,
  runId: RunId
): Stream.Stream<RunStreamMessage, StraitError, HttpClient.HttpClient> => {
  const limit = settings.maxRetries === 0 ? 1 : MAX_FAILURES;

  const follow = (memory: Memory) => {
    const pause = Effect.gen(function* () {
      const longest = Math.min(
        LONGEST_PAUSE_MS,
        FIRST_PAUSE_MS * 2 ** memory.pauses
      );
      const jittered = yield* Random.nextBetween(longest / 2, longest);
      const wait = Math.max(jittered, memory.retryAfterMs);
      memory.pauses += 1;
      memory.retryAfterMs = 0;
      yield* Effect.sleep(Duration.millis(wait));
    });

    /** Fails with the error, or gives nothing when another try can help. */
    const failed = (
      error: StraitError
    ): Effect.Effect<Stream.Stream<Item>, StraitError> => {
      memory.failures += 1;
      if (!isWorthRetrying(error) || memory.failures >= limit) {
        return Effect.fail(error);
      }
      memory.retryAfterMs = error.retryAfterMs ?? 0;
      return Effect.succeed(Stream.empty);
    };

    /** The status of the run when it is new, then the end when the run has ended. */
    const itemsOf = (run: Run): readonly Item[] => {
      const items: Item[] =
        run.status === memory.given
          ? []
          : [
              {
                ...(memory.end?.status === run.status ? memory.end : {}),
                ...messageOf(run, runId),
              },
            ];
      memory.given = run.status;
      if (isRunEnded(run.status)) {
        items.push(END);
      }
      return items;
    };

    const readRun = Effect.map(getRun({ path: { run_id: runId } }), (run) => {
      memory.read = run.status;
      return itemsOf(run);
    });

    /** A status change that was not here before. Any other message has no number to go by. */
    const isFirst = ({ seq, type }: RunStreamMessage): boolean => {
      if (type !== STATUS_CHANGE || seq === undefined) {
        return true;
      }
      const isNew = seq > memory.seq;
      memory.seq = Math.max(memory.seq, seq);
      return isNew;
    };

    /** Whether the run goes on after this message. The one that ends it is kept for {@link itemsOf}. */
    const goesOn = (message: RunStreamMessage): boolean => {
      if (!ENDED.has(message.status)) {
        return true;
      }
      memory.end = message;
      return false;
    };

    /** A message of the stream, unless the read of the run gave its status already. */
    const isNews = (message: RunStreamMessage): boolean => {
      memory.pauses = 0;
      if (message.status === undefined) {
        return true;
      }
      const isRepeated = message.status === memory.read;
      memory.read = undefined;
      memory.given = message.status;
      return !isRepeated;
    };

    /** The messages of a stream until it or the run ends, then what the run says. */
    const messagesOf = (
      stream: Stream.Stream<RunStreamMessage, StraitError>
    ): Stream.Stream<Item, StraitError> => {
      let hasDropped = false;
      return stream.pipe(
        Stream.filter(isFirst),
        Stream.takeWhile(goesOn),
        Stream.filter(isNews),
        // It dropped: the next connection says what was missed.
        Stream.catchTag("StraitError", () => {
          hasDropped = true;
          return Stream.empty;
        }),
        Stream.concat(
          Stream.suspend(() =>
            hasDropped
              ? Stream.empty
              : // The run has ended, or the server closed a stream that was open for long.
                Stream.unwrap(
                  readRun.pipe(
                    Effect.map(Stream.fromIterable),
                    Effect.catchTag("StraitError", failed)
                  )
                )
          )
        )
      );
    };

    /** The stream of the run, or nothing when it has none because it has ended. */
    const open = openRunStream(settings, runId).pipe(
      Effect.catchIf(
        (error) => error.code === "gone",
        () => Effect.succeed(undefined)
      )
    );

    /** One connection, from its pause to its end. */
    const connection = Effect.gen(function* () {
      if (!memory.opened) {
        memory.opened = true;
        const stream = yield* open;
        return stream === undefined
          ? Stream.fromIterable(yield* readRun)
          : messagesOf(stream);
      }
      yield* pause;
      const stream = yield* open;
      const missed = yield* readRun;
      memory.failures = 0;
      return stream === undefined || missed.includes(END)
        ? Stream.fromIterable(missed)
        : Stream.concat(Stream.fromIterable(missed), messagesOf(stream));
    });

    return Stream.unwrap(Effect.catchTag(connection, "StraitError", failed));
  };

  return Stream.suspend(() =>
    follow({
      end: undefined,
      failures: 0,
      given: undefined,
      opened: false,
      pauses: 0,
      read: undefined,
      retryAfterMs: 0,
      seq: Number.NEGATIVE_INFINITY,
    }).pipe(
      Stream.forever,
      Stream.takeWhile((item): item is RunStreamMessage => item !== END)
    )
  );
};
