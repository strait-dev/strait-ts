/**
 * Shared fixtures for the serve tests: a signer written straight on `crypto.subtle` (so the tests never
 * sign with the code under test), signed v2 job calls built the way the server's dispatcher builds them
 * (`apps/strait/internal/dispatch/http_target.go`), and a job that records what it was given.
 */
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import vectors from "../../contracts/testdata/signing-vectors.json" with {
  type: "json",
};
import type { AnyServeJob, ServeJob } from "../../src/serve";
import type { CallContext } from "../../src/serve/job-call";

const encoder = new TextEncoder();

const toHex = (bytes: ArrayBuffer) =>
  Array.from(new Uint8Array(bytes), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");

/** `v1=` and the hex of HMAC-SHA256(secret, timestamp.runId.body), as `crypto.SignRequest` makes it. */
export const signV1 = async (
  secret: string,
  timestamp: string,
  runId: string | undefined,
  body: string | Uint8Array
): Promise<string> => {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const prefix = encoder.encode(
    runId === undefined ? `${timestamp}.` : `${timestamp}.${runId}.`
  );
  const bodyBytes = typeof body === "string" ? encoder.encode(body) : body;
  const data = new Uint8Array(prefix.length + bodyBytes.length);
  data.set(prefix);
  data.set(bodyBytes, prefix.length);
  return `v1=${toHex(await crypto.subtle.sign("HMAC", key, data))}`;
};

/** The first run vector of the pinned `signing-vectors.json`: a real v2 job call signature. */
export const RUN_VECTOR = vectors.run_vectors[0] as {
  readonly secret: string;
  readonly timestamp: string;
  readonly run_id: string;
  readonly body: string;
  readonly signature_v1: string;
};

export const SECRET = "whsec_serve_test_secret";
export const JOB_ID = "job_01J9Z3V6Q7";
export const IDEMPOTENCY_KEY = "idem_7c9e6679-7425-40de-944b-e07fc1f90ae7";
export const RUN_TOKEN =
  "eyJhbGciOiJIUzI1NiJ9.eyJydW4iOiJydW5fMTIzIn0.c2lnbmF0dXJl";
export const ENDPOINT = "https://app.example.com/api/strait";

export type CallOptions = {
  readonly secret?: string;
  readonly runId?: string;
  readonly body?: string | Uint8Array;
  readonly job?: string | undefined;
  readonly jobId?: string | undefined;
  readonly url?: string;
  readonly signedAt?: number;
  readonly deadline?: Date | undefined;
  readonly idempotencyKey?: string | undefined;
  readonly runToken?: string | undefined;
  readonly contentType?: string;
  readonly headers?: Record<string, string>;
  /** Replace the signature header; `null` leaves it out. */
  readonly signature?: string | null;
};

/** The URL Strait calls for a job: the endpoint with `?strait_job=<slug>`. */
export const jobUrl = (slug: string, base = ENDPOINT) =>
  `${base}?strait_job=${encodeURIComponent(slug)}`;

/** The headers and body of a signed v2 job call, as the dispatcher sends them. */
export const signedCall = async (options: CallOptions = {}) => {
  const runId = options.runId ?? "run_01J9Z3V6Q7RUN";
  const body = options.body ?? '{"to":"ada@example.com"}';
  const timestamp = String(options.signedAt ?? Math.floor(Date.now() / 1000));
  const headers: Record<string, string> = {
    "content-type": options.contentType ?? "application/json",
    "x-run-id": runId,
    "x-attempt": "1",
    "x-strait-timestamp": timestamp,
    traceparent: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
    ...options.headers,
  };
  if (options.jobId !== undefined) {
    headers["x-job-id"] = options.jobId;
  }
  if (options.idempotencyKey !== undefined || !("idempotencyKey" in options)) {
    headers["strait-idempotency-key"] =
      options.idempotencyKey ?? IDEMPOTENCY_KEY;
  }
  if (options.runToken !== undefined || !("runToken" in options)) {
    headers["x-run-token"] = options.runToken ?? RUN_TOKEN;
  }
  if (options.deadline !== undefined) {
    headers["strait-deadline"] = options.deadline.toISOString();
  }
  const signature =
    options.signature === undefined
      ? await signV1(options.secret ?? SECRET, timestamp, runId, body)
      : options.signature;
  if (signature !== null) {
    headers["x-strait-signature"] = signature;
  }
  const url =
    options.url ?? (options.job === undefined ? ENDPOINT : jobUrl(options.job));
  return { url, headers, body };
};

/** A signed v2 job call as a Web `Request`. */
export const signedRequest = async (options: CallOptions = {}) => {
  const call = await signedCall(options);
  return new Request(call.url, {
    method: "POST",
    headers: call.headers,
    body: call.body as BodyInit,
  });
};

/** A call that nobody signed, whose body says no length and goes on for 64 MiB. `sent` gives the bytes it was asked for. */
export const endlessRequest = () => {
  const chunk = new Uint8Array(65_536).fill(120);
  let sent = 0;
  const body = new ReadableStream<Uint8Array>({
    pull: (controller) => {
      if (sent >= 64 * 1024 * 1024) {
        controller.close();
        return;
      }
      sent += chunk.length;
      controller.enqueue(chunk);
    },
  });
  const init: RequestInit & { duplex: "half" } = {
    method: "POST",
    headers: { "x-run-id": "run_1" },
    body,
    duplex: "half",
  };
  return { request: new Request(jobUrl("j"), init), sent: () => sent };
};

export type Recorded = { input: unknown; ctx: CallContext };

/** A job that records each call and answers with `answer(input)`. */
export const recordingJob = <O>(
  slug: string,
  answer: (input: unknown, ctx: CallContext) => O | Promise<O>
) => {
  const calls: Recorded[] = [];
  const job: ServeJob<unknown, O> = {
    slug,
    run: (input, ctx) => {
      calls.push({ input, ctx });
      return answer(input, ctx);
    },
  };
  return { job, calls };
};

/** The checks every host test makes for a valid job call (SDK-001 to 009). */
export const expectJobCall = (
  calls: readonly Recorded[],
  response: {
    readonly status: number;
    readonly body: string;
    readonly contentType: string | null;
  },
  expected: { readonly input: unknown; readonly output: unknown }
) => {
  expect(response.status).toBe(200);
  expect(response.contentType).toBe("application/json");
  expect(JSON.parse(response.body)).toEqual(expected.output);
  expect(calls.length).toBe(1);
  expect(calls[0]?.input).toEqual(expected.input);
  expect(calls[0]?.ctx.idempotencyKey).toBe(IDEMPOTENCY_KEY);
};

/** The checks every host test makes for an unsigned or badly signed call (SDK-019 to 027). */
export const expectRefused = (
  calls: readonly Recorded[],
  response: { readonly status: number; readonly body: string },
  sentBody: string
) => {
  expect(response.status).toBe(401);
  expect(calls.length).toBe(0);
  expect(response.body).not.toContain(sentBody);
  expect(response.body).not.toContain(SECRET);
};

/** What a host answered, read back from its own response shape. */
export type HostAnswer = {
  readonly status: number;
  readonly body: string;
  readonly contentType: string | null;
};

/** Sends a Web `Request` through a host and reads the answer. */
export type HostSend = (request: Request) => Promise<HostAnswer>;

/** Reads a Web `Response` the way every host test compares answers. */
export const answerOf = async (response: Response): Promise<HostAnswer> => ({
  status: response.status,
  body: await response.text(),
  contentType: response.headers.get("content-type"),
});

type HostRows = { readonly call: string; readonly refused: string };

/**
 * The checks every host makes: a valid job call (SDK-001 to 009), an unsigned and a badly signed call
 * (SDK-019 to 027), and every run vector of `signing-vectors.json` through the host's body handling (DISP-152).
 * `mount` builds the host around the jobs and returns how to send it a request.
 */
export const hostSuite = (
  host: string,
  rows: HostRows,
  mount: (
    jobs: readonly AnyServeJob[],
    secret: string
  ) => Promise<HostSend> | HostSend
) => {
  describe(`serve() on ${host}`, () => {
    afterEach(() => {
      setSystemTime();
    });

    test(`${rows.call}: a signed job call on ${host} runs the job once with the idempotency key and answers its raw output`, async () => {
      const { job, calls } = recordingJob("send-email", (input) => ({
        sent: true,
        to: (input as { to: string }).to,
      }));
      const other = recordingJob("other", () => "wrong job");
      const send = await mount([other.job, job], SECRET);
      const answer = await send(await signedRequest({ job: "send-email" }));
      expectJobCall(calls, answer, {
        input: { to: "ada@example.com" },
        output: { sent: true, to: "ada@example.com" },
      });
      expect(other.calls.length).toBe(0);
      expect<string | undefined>(calls[0]?.ctx.runId).toBe("run_01J9Z3V6Q7RUN");
    });

    test(`${rows.refused}: an unsigned or badly signed call on ${host} gets 401 before any job code runs, with no body echo`, async () => {
      const { job, calls } = recordingJob("send-email", () => ({ sent: true }));
      const send = await mount([job], SECRET);
      const body = '{"to":"secret-body-marker@example.com"}';
      for (const options of [
        { job: "send-email", body, signature: null },
        { job: "send-email", body, secret: "whsec_wrong" },
        { job: "send-email", body, signature: "v1=" },
        {
          job: "send-email",
          body,
          signedAt: Math.floor(Date.now() / 1000) - 3600,
        },
      ] satisfies CallOptions[]) {
        // biome-ignore lint/performance/noAwaitInLoops: sequential by design
        expectRefused(calls, await send(await signedRequest(options)), body);
      }
    });

    test(`DISP-152: every run vector of signing-vectors.json passes through ${host} with its bytes unchanged`, async () => {
      for (const vector of vectors.run_vectors) {
        const { job, calls } = recordingJob("echo", (input) => input ?? null);
        // biome-ignore lint/performance/noAwaitInLoops: sequential by design
        const send = await mount([job], vector.secret);
        setSystemTime(new Date(Number(vector.timestamp) * 1000));
        const answer = await send(
          new Request(jobUrl("echo"), {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-run-id": vector.run_id,
              "x-strait-timestamp": vector.timestamp,
              "x-strait-signature": vector.signature_v1,
              "strait-idempotency-key": IDEMPOTENCY_KEY,
            },
            body: vector.body,
          })
        );
        setSystemTime();
        expect({ vector: vector.name, status: answer.status }).toEqual({
          vector: vector.name,
          status: 200,
        });
        expect(calls.length).toBe(1);
        expect(JSON.parse(answer.body)).toEqual(
          vector.body.trim() === "" ? null : JSON.parse(vector.body)
        );
      }
      for (const vector of vectors.run_rejected) {
        const { job, calls } = recordingJob("echo", (input) => input);
        // biome-ignore lint/performance/noAwaitInLoops: sequential by design
        const send = await mount([job], vector.secret);
        setSystemTime(new Date(vector.now * 1000));
        const answer = await send(
          new Request(jobUrl("echo"), {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-run-id": vector.run_id,
              "x-strait-timestamp": vector.timestamp,
              "x-strait-signature": vector.signature_v1,
              "strait-idempotency-key": IDEMPOTENCY_KEY,
            },
            body: vector.body,
          })
        );
        setSystemTime();
        expect(answer.status).toBe(401);
        expect(calls.length).toBe(0);
      }
    });
  });
};
