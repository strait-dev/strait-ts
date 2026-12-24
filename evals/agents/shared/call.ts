/**
 * Signed job calls as Strait's dispatcher sends them, written on `crypto.subtle` so the hidden tests never sign
 * with the SDK they check. Copied into each task's project as `.strait-eval/shared`.
 */
const encoder = new TextEncoder();

export const SECRET = "whsec_agent_eval_secret_0123456789abcdef";
export const ENDPOINT = "https://app.example.com/api/strait";

const hex = (bytes: ArrayBuffer): string =>
  Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");

/** `v1=` and the hex of HMAC-SHA256(secret, `ts.run_id.body`). */
export const sign = async (secret: string, timestamp: string, runId: string, body: string): Promise<string> => {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  return `v1=${hex(await crypto.subtle.sign("HMAC", key, encoder.encode(`${timestamp}.${runId}.${body}`)))}`;
};

const RUN_TOKEN = "eyJhbGciOiJIUzI1NiJ9.eyJydW4iOiJydW5fZXZhbCJ9.c2ln";

/**
 * A signed call of the job `slug` with `input`, as a Web `Request`. `secret: null` sends it unsigned. It has a run token,
 * as every call of Strait: a job that logs must pass, so point `STRAIT_API_URL` at {@link startFakeRunApi}.
 */
export const jobCall = async (
  slug: string,
  input: unknown,
  options: { readonly secret?: string | null; readonly endpoint?: string } = {}
): Promise<Request> => {
  const body = JSON.stringify(input);
  const runId = `run_eval${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`;
  const timestamp = String(Math.floor(Date.now() / 1000));
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-run-id": runId,
    "x-attempt": "1",
    "x-run-token": RUN_TOKEN,
    "x-strait-timestamp": timestamp,
    "strait-idempotency-key": `idem_${crypto.randomUUID()}`,
  };
  const secret = options.secret === undefined ? SECRET : options.secret;
  if (secret !== null) {
    headers["x-strait-signature"] = await sign(secret, timestamp, runId, body);
  }
  const url = `${options.endpoint ?? ENDPOINT}?strait_job=${encodeURIComponent(slug)}`;
  return new Request(url, { method: "POST", headers, body });
};

/**
 * A run API on localhost that answers every call of a job's run context (heartbeat, log, progress, ...) with an
 * empty success and records it. Set `STRAIT_API_URL` to its `url` before `serve()` is built.
 */
export const startFakeRunApi = () => {
  const calls: string[] = [];
  const server = Bun.serve({
    port: 0,
    fetch: (request) => {
      calls.push(`${request.method} ${new URL(request.url).pathname}`);
      return Response.json({});
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, calls, stop: () => server.stop(true) };
};
