/**
 * The jobs of the conformance app. The same five run over `serve()` and over the worker.
 */
import { defineError, defineJob } from "@strait/ts";
import { Schema } from "effect";

/** The declared error of the app: not retried, with the reason as its data. */
export const ConformanceDeclined = defineError("conformance_declined", {
  data: Schema.toStandardSchemaV1(Schema.Struct({ reason: Schema.String })),
  retry: false,
});

/** `conformance-echo`: returns its message. */
export const echoJob = defineJob(
  {
    slug: "conformance-echo",
    input: Schema.Struct({ message: Schema.String }),
  },
  async (input) => ({ echo: input.message })
);

/** `conformance-decline`: throws the declared error `conformance_declined`, which Strait does not retry. */
export const declineJob = defineJob(
  {
    slug: "conformance-decline",
    input: Schema.Struct({ reason: Schema.String }),
  },
  (input): never => {
    throw new ConformanceDeclined(
      { reason: input.reason },
      `declined: ${input.reason}`
    );
  }
);

/**
 * `conformance-context`: uses the run context. It sends a heartbeat, saves a checkpoint, writes `value` to the run
 * data under `key` and reads it back.
 */
export const contextJob = defineJob(
  {
    slug: "conformance-context",
    input: Schema.Struct({ key: Schema.String, value: Schema.Json }),
  },
  async (input, ctx) => {
    await ctx.heartbeat();
    await ctx.checkpoint({ attempt: ctx.attempt, key: input.key });
    await ctx.data.set(input.key, input.value);
    const stored = await ctx.data.get(input.key);
    return {
      attempt: ctx.attempt,
      previousCheckpoint: ctx.lastCheckpoint ?? null,
      stored: stored ?? null,
    };
  }
);

/** Waits `ms` milliseconds, or rejects when the signal aborts. */
const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener("abort", stop, { once: true });
  });

/**
 * `conformance-slow`: waits `ms` milliseconds and returns `{ slept: ms }`. With a deadline shorter than `ms`, its
 * signal aborts at the deadline and the attempt ends `strait.deadline_exceeded`.
 */
export const slowJob = defineJob(
  {
    slug: "conformance-slow",
    input: Schema.Struct({ ms: Schema.Number }),
  },
  async (input, ctx) => {
    await wait(input.ms, ctx.signal);
    return { slept: input.ms };
  }
);

/**
 * `conformance-flaky`: fails on attempt 1 with a plain error, which Strait retries, and returns `{ attempt: 2 }` on
 * attempt 2 (`{ attempt: n }` on any later attempt). It keeps no state: the attempt number decides.
 */
export const flakyJob = defineJob(
  {
    slug: "conformance-flaky",
    input: Schema.Struct({}),
  },
  (_input, ctx) => {
    if (ctx.attempt === 1) {
      throw new Error("conformance-flaky fails on attempt 1");
    }
    return { attempt: ctx.attempt };
  }
);

/** Every job of the app. */
export const jobs = [
  echoJob,
  declineJob,
  contextJob,
  slowJob,
  flakyJob,
] as const;
