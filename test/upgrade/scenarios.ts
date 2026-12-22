/**
 * The runs of the upgrade fixtures: which workflow runs, and what Strait does between two calls of it. Each place
 * where a call ends is a place where a run may be when its owner deploys a new version of the SDK.
 */
import { createHash } from "node:crypto";
import type {
  InMemoryStrait,
  StraitScript,
} from "../../src/workflow/adapters/in-memory-strait";
import type * as Wire from "../../src/workflow/protocol/wire";

/** What Strait does after a call ended, before the next one. */
export interface Turn {
  readonly act?: (strait: InMemoryStrait) => void;
  /** The rows of the journal that stay in the call; the rest is on one more page. */
  readonly inCall?: number;
  readonly note: string;
  /** How long a try that failed must still wait, by step name. Absent means its time came. */
  readonly retryInMs?: Readonly<Record<string, number>>;
  /** The code from this call on, when the owner deployed other code. */
  readonly workflow?: string;
}

export interface Scenario {
  readonly call?: Partial<Wire.Call>;
  /** The turns of the cleanup run, after its first call. */
  readonly cleanup?: readonly Turn[];
  /** The input of the run by reference. */
  readonly largeInput?: unknown;
  readonly script?: StraitScript;
  readonly title: string;
  readonly turns: readonly Turn[];
  readonly workflow: string;
}

type Fields = Partial<Wire.Row>;

/** Ends the open wait of that name, as Strait does. */
const end =
  (name: string, fields: Fields = {}, branch?: string) =>
  (strait: InMemoryStrait): void => {
    if (!strait.resolveWait(name, fields, branch)) {
      throw new Error(`no open wait "${name}" ${branch ?? ""}`);
    }
  };

const slept = (name: string, branch?: string): Turn => ({
  note: `The time of the sleep ${name} came.`,
  act: end(name, {}, branch),
});
const event = (name: string, result: unknown, fields: Fields = {}): Turn => ({
  note: `The event of ${name} was sent.`,
  act: end(name, { result, ...fields } as Fields),
});
const timedOut = (name: string, fields: Fields = {}): Turn => ({
  note: `The wait ${name} reached its timeout.`,
  act: end(name, { result: null, timed_out: true, ...fields } as Fields),
});
const child = (name: string, fields: Fields): Turn => ({
  note: `The child run of ${name} ended.`,
  act: end(name, {
    child: { run_id: `run_child_${name}`, state: fields.state ?? "completed" },
    ...fields,
  } as Fields),
});
const retried = (name: string): Turn => ({
  note: `The time of the next try of ${name} came.`,
});

/** Puts a value in object storage, as Strait does for a large payload or a child's output. */
export const stored = (
  strait: InMemoryStrait,
  id: string,
  value: unknown
): Wire.ValueRef => {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const key = `values/${id}`;
  strait.values.set(key, bytes);
  return {
    key,
    size: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
};
const LARGE = "large ".repeat(200);

export const scenarios: Readonly<Record<string, Scenario>> = {
  sleep: {
    title: "Two sleeps, in milliseconds and in days",
    workflow: "sleep",
    turns: [slept("short"), slept("long")],
  },
  "sleep-until": {
    title: "A sleep until a Date and one until a text with an offset",
    workflow: "sleep-until",
    turns: [slept("date"), slept("text")],
  },
  event: {
    title:
      "Waits for events: with a filter and a schema, plain, one that times out, one whose payload the schema refuses",
    workflow: "event",
    call: { input: { order: "ord_1" } },
    turns: [
      event("paid", { amount: "21", currency: "EUR" }),
      event("raw", { any: ["thing", null] }),
      timedOut("never"),
      event("refused", { amount: "not a number" }),
    ],
  },
  invoke: {
    title:
      "Child runs: a job, a workflow, a declared error, a failure, and an input with a Date",
    workflow: "invoke",
    turns: [
      child("email", { result: { id: "em_1", extra: true } }),
      child("charge", { result: { paid: "1250" } }),
      child("declined", {
        state: "failed",
        error: {
          type: "card_declined",
          message: "card_declined",
          data: { code: "stolen" },
          retry: false,
        },
      }),
      child("broken", {
        state: "failed",
        error: { type: "strait.child_failed", message: "the child run failed" },
      }),
      child("echo", { result: { at: "2026-12-22T00:00:00.000Z" } }),
    ],
  },
  select: {
    title: "Selects that an event, a sleep, a timeout and a child run decide",
    workflow: "select",
    turns: [
      event("first", { yes: true }, { decided_by: "reply" }),
      {
        note: "The sleep of second came first.",
        act: end("second", { decided_by: "nap" }),
      },
      timedOut("third", { decided_by: "reply" }),
      child("fourth", { result: { id: "em_2" }, decided_by: "child" }),
    ],
  },
  race: {
    title:
      "Races that a wait, a step and an error decide, with the waits of the losers closed",
    workflow: "race",
    turns: [event("reply", "hello"), slept("before"), slept("end")],
  },
  all: {
    title:
      "Parallel branches: a list, names with a concurrency, and failFast with an error",
    workflow: "all",
    turns: [
      event("reply", { ok: true }),
      slept("nap", "list:0:0"),
      slept("nap", "named:0:a"),
      slept("nap", "named:0:b"),
      slept("nap", "fast:0:bad"),
      slept("end"),
    ],
  },
  defer: {
    title:
      "Cleanups of a run that ends with a declared error: one works, one needs two tries, one never works",
    workflow: "defer",
    script: { tries: { notify: 3 }, retry_in_ms: { notify: 1000 } },
    turns: [slept("nap"), slept("nap")],
    cleanup: [retried("notify")],
  },
  retry: {
    title:
      "A step that waits for its next try, alone and beside a branch that goes on",
    workflow: "retry",
    script: { tries: { flaky: 5 }, retry_in_ms: { flaky: 60_000 } },
    turns: [
      retried("flaky"),
      retried("flaky"),
      {
        note: "The time of the sleep nap came; the next try of flaky still waits.",
        retryInMs: { flaky: 45_000 },
        act: end("nap", {}, "both:0:nap"),
      },
      retried("flaky"),
    ],
  },
  caught: {
    title:
      "Failed steps whose errors the code caught: any error, and a declared one",
    workflow: "caught",
    turns: [slept("nap"), slept("nap")],
  },
  fails: {
    title: "A step that fails its last try and ends the run",
    workflow: "fails",
    turns: [slept("nap")],
  },
  nested: {
    title:
      "Branches in branches, with one name at every level and names that a path must escape",
    workflow: "nested",
    turns: [
      slept("nap", "a%2Fb%3Ac%25:0:left%2F1/inner:0:deep/inner:0:0"),
      slept("nap", "a%2Fb%3Ac%25:0:righté"),
      event("reply", null),
    ],
  },
  repeated: {
    title: "One step name and one group name used again and again",
    workflow: "repeated",
    turns: [
      slept("pause"),
      slept("pause"),
      slept("pause"),
      slept("pause", "group:0:1"),
      slept("pause", "group:1:1"),
    ],
  },
  large: {
    title:
      "Large values by reference: the input, a result, a payload, the input and output of a child, the output",
    workflow: "large",
    call: { limits: { inline_bytes: 1024, steps: 1000, branches: 200 } },
    largeInput: { text: LARGE },
    turns: [
      slept("nap"),
      {
        note: "The event was sent with a large payload.",
        act: (strait) =>
          end("event", {
            result_ref: stored(strait, "event", { payload: LARGE }),
          })(strait),
      },
      {
        note: "The child run ended with a large output.",
        act: (strait) =>
          end("child", {
            child: { run_id: "run_child_child", state: "completed" },
            result_ref: stored(strait, "child", { note: LARGE }),
          })(strait),
      },
      {
        note: "The child run of the select ended with a large output.",
        act: (strait) =>
          end("chosen", {
            decided_by: "child",
            child: { run_id: "run_child_chosen", state: "completed" },
            result_ref: stored(strait, "chosen", { note: LARGE }),
          })(strait),
      },
    ],
  },
  values: {
    title:
      "Results that JSON changes: Date, undefined, null, what a schema encodes and what it strips",
    workflow: "values",
    turns: [slept("nap")],
  },
  "no-output": {
    title: "A run that gives no output",
    workflow: "no-output",
    turns: [slept("nap")],
  },
  "date-output": {
    title: "A run whose output is a Date",
    workflow: "date-output",
    turns: [slept("nap")],
  },
  schemas: {
    title: "An input that its schema decodes and an output that it encodes",
    workflow: "schemas",
    call: { input: { cents: "41", due: "2027-01-01T00:00:00.000Z" } },
    turns: [slept("nap")],
  },
  "bad-output": {
    title: "An output that its schema refuses",
    workflow: "bad-output",
    turns: [slept("nap")],
  },
  "patched-new": {
    title: "A run that began after a patch: its marker is saved",
    workflow: "patched",
    turns: [slept("nap")],
  },
  "patched-old": {
    title: "A run that began before a patch keeps the old way",
    workflow: "before-patch",
    turns: [{ ...slept("nap"), workflow: "patched" }],
  },
  "code-changed": {
    title: "A run whose code no longer fits its saved steps",
    workflow: "sleep",
    turns: [{ ...slept("short"), workflow: "steps" }],
  },
  "late-await": {
    title: "Steps that start first and are awaited later",
    workflow: "late-await",
    turns: [slept("nap")],
  },
  "not-awaited": {
    title: "A run that ends with a step nobody awaited",
    workflow: "not-awaited",
    turns: [slept("nap")],
  },
  "claim-lost": {
    title: "A call that lost its claim after a save: the next one goes on",
    workflow: "steps",
    script: { errors: [{ request: 2, status: 409, code: "claim_lost" }] },
    turns: [{ note: "Strait sent the run to another claim." }],
  },
  paused: {
    title: "A run paused after a save, then resumed",
    workflow: "steps",
    script: { pause_on_save: 1 },
    turns: [{ note: "The run was resumed." }],
  },
  pages: {
    title: "A journal that comes in two pages",
    workflow: "repeated",
    turns: [
      slept("pause"),
      { ...slept("pause"), inCall: 2 },
      { ...slept("pause"), inCall: 3 },
      slept("pause", "group:0:1"),
      slept("pause", "group:1:1"),
    ],
  },
};
