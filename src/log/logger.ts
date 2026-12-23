/**
 * The `logger` option of `createWorker` and `serve`: where the lines of the SDK go. It is the one place that prints,
 * and it cuts the known secrets out of everything before it is printed or given to the logger of the customer.
 *
 * @module
 */
import { Clock, Console, DateTime, Effect, Predicate, Schema } from "effect";
import type { LogLevel } from "../job/types";
import { cutSecrets } from "./secrets";

/**
 * One line of the SDK's log. Known secrets are cut out of every text of it, and inputs, outputs and headers are never
 * in it.
 *
 * @example
 * ```ts
 * import type { LogEntry } from "@strait/ts/worker";
 *
 * const logger = (entry: LogEntry) => {
 *   if (entry.event === "attempt_failed") console.error(entry.runId, entry.slug, entry.message, entry.stack);
 * };
 * ```
 */
export interface LogEntry {
  /** The gateway a worker connects to, for the events of its connection. */
  readonly address?: string | undefined;
  /** The attempt of the run, from 1. */
  readonly attempt?: number | undefined;
  /** The stable code of an error, such as `strait.job_failed`, or the type of a declared error. */
  readonly code?: string | undefined;
  /**
   * What happened:
   *
   * - `browser_call`: the browser route refused a call or could not answer it.
   * - `attempt_failed`: an attempt of a job, a workflow call, a step or a tool failed.
   * - `connected`, `connect_failed`, `disconnected`, `reconnected`: the connection of a worker.
   * - `stopped`: a worker stopped on an error.
   * - `unsigned_calls`: calls run whose signature nobody checks.
   * - `notice`: what `onNotice` gets, and the other things a person should know.
   */
  readonly event:
    | "attempt_failed"
    | "browser_call"
    | "connect_failed"
    | "connected"
    | "disconnected"
    | "notice"
    | "reconnected"
    | "stopped"
    | "unsigned_calls";
  readonly level: LogLevel;
  /** What happened, in one sentence; for a failed attempt with the message of its error. */
  readonly message: string;
  readonly runId?: string | undefined;
  /** The slug of the job or the workflow, or the name of the tool. */
  readonly slug?: string | undefined;
  /** The frames of the error, and the errors that caused it. */
  readonly stack?: string | undefined;
  /** The name of the step that failed, in a workflow. */
  readonly step?: string | undefined;
  /** The try of the step that failed, from 1. */
  readonly stepAttempt?: number | undefined;
}

/**
 * Where the SDK logs: the lowest level to print on the console (default `"info"`), a function that gets each entry, or
 * `false` for silence. On a terminal the console gets readable text, elsewhere one JSON object per line.
 *
 * @example
 * ```ts
 * import { createWorker, type LoggerOption } from "@strait/ts/worker";
 *
 * const logger: LoggerOption = process.env.CI ? "error" : (entry) => console.log(entry.level, entry.message);
 * const worker = createWorker({ jobs: [], logger });
 * ```
 */
export type LoggerOption = LogLevel | ((entry: LogEntry) => void) | false;

/** What only one entry needs to be clean. */
export interface LogDetail {
  /** Cuts more out of the message and the stack, after their secrets. */
  readonly cut?: (text: string) => string;
  /** The start of the message, which is of the SDK and stays as it is. */
  readonly lead?: string;
  /** Secrets that only this entry may hold, such as the token of its run. */
  readonly secrets?: readonly string[];
}

/** Logs an entry, after its secrets are cut. */
export type Log = (entry: LogEntry, detail?: LogDetail) => void;

const LEVELS: Readonly<Record<LogLevel, number>> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

/** The longest message and stack of an entry. */
const Longest = { message: 8192, stack: 16_384 } as const;

const encodeJson = Schema.encodeUnknownEffect(
  Schema.fromJsonString(Schema.Unknown)
);

// biome-ignore lint/suspicious/noControlCharactersInRegex: they are what must not reach a terminal
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/gu;

const FACTS = [
  ["run", "runId"],
  ["attempt", "attempt"],
  ["try", "stepAttempt"],
  ["code", "code"],
] as const;

/** An entry as text for a terminal: the level, the message, the facts of the call and the stack below. */
const textOf = (entry: LogEntry): string => {
  const facts = FACTS.flatMap(([label, key]) =>
    entry[key] === undefined ? [] : [`${label} ${entry[key]}`]
  ).join(", ");
  const stack = entry.stack === undefined ? "" : `\n${entry.stack}`;
  return `[strait] ${entry.level}: ${entry.message}${facts === "" ? "" : ` (${facts})`}${stack}`.replace(
    CONTROL,
    ""
  );
};

const isTerminal = (stream: "stdout" | "stderr"): boolean => {
  const host: unknown = Reflect.get(globalThis, "process");
  if (!(Predicate.isObject(host) && stream in host)) {
    return false;
  }
  const out: unknown = Reflect.get(host, stream);
  return Predicate.isObject(out) && Reflect.get(out, "isTTY") === true;
};

const printed = Effect.fn("strait.log")(function* (entry: LogEntry) {
  const high = LEVELS[entry.level] >= LEVELS.warn;
  const line = isTerminal(high ? "stderr" : "stdout")
    ? textOf(entry)
    : yield* encodeJson({
        time: DateTime.formatIso(
          DateTime.makeUnsafe(yield* Clock.currentTimeMillis)
        ),
        ...entry,
      });
  if (entry.level === "error") {
    yield* Console.error(line);
  } else if (high) {
    yield* Console.warn(line);
  } else {
    yield* Console.log(line);
  }
});

/** Runs code of the customer that must not break the SDK: what it throws, or rejects with, goes nowhere. */
export const guarded = (run: () => unknown): void => {
  try {
    const result = run();
    if (result instanceof Promise) {
      result.catch(() => undefined);
    }
  } catch {
    // A logger that throws must not end a worker or fail a call.
  }
};

/**
 * The {@link Log} of an option. `secrets` gives the secrets known now; it is read again for each entry, because the
 * tokens of a worker change.
 *
 * @internal
 */
export const makeLog = (
  option: LoggerOption | undefined,
  secrets: () => Iterable<string>
): Log => {
  if (option === false) {
    return () => undefined;
  }
  const lowest = typeof option === "function" ? "debug" : (option ?? "info");
  const write =
    typeof option === "function"
      ? option
      : (entry: LogEntry) => {
          Effect.runSync(printed(entry));
        };
  return (entry, detail = {}) => {
    if (LEVELS[entry.level] < LEVELS[lowest]) {
      return;
    }
    guarded(() => {
      const known = [...secrets(), ...(detail.secrets ?? [])];
      const cut = (text: string | undefined, limit: number) =>
        text === undefined || text === ""
          ? undefined
          : cutSecrets(text, known, limit);
      const also = detail.cut ?? ((text: string) => text);
      const stack = cut(entry.stack, Longest.stack);
      const clean = {
        ...entry,
        message: `${detail.lead ?? ""}${also(cut(entry.message, Longest.message) ?? "")}`,
        address: cut(entry.address, Longest.message),
        code: cut(entry.code, Longest.message),
        slug: cut(entry.slug, Longest.message),
        step: cut(entry.step, Longest.message),
        stack: stack === undefined ? undefined : also(stack),
      };
      return write(
        Object.fromEntries(
          Object.entries(clean).filter(([, value]) => value !== undefined)
        ) as unknown as LogEntry
      );
    });
  };
};
