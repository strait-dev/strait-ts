/**
 * Why a worker could not connect, in plain words: the code of the network, TLS or HTTP/2 error behind what the
 * Connect transport threw.
 *
 * @module
 */
import { Predicate } from "effect";

const CERTIFICATE =
  /^(?:CERT_|ERR_TLS_CERT|DEPTH_ZERO|SELF_SIGNED|UNABLE_TO_(?:VERIFY|GET))/u;

const BY_CODE: Readonly<Record<string, string>> = {
  ECONNREFUSED: "the connection was refused: nothing listens there",
  ENOTFOUND: "the host was not found",
  EAI_AGAIN: "the host could not be looked up: DNS does not answer",
  ETIMEDOUT: "the connection timed out",
  ERR_SOCKET_CONNECTION_TIMEOUT: "the connection timed out",
  EHOSTUNREACH: "the host cannot be reached from this network",
  ENETUNREACH: "the network cannot be reached",
  ECONNRESET: "the connection was closed by the other side",
  EPIPE: "the connection was closed by the other side",
  ERR_SSL_WRONG_VERSION_NUMBER:
    "the server does not speak TLS on this port; plain http:// is only for localhost",
  EPROTO: "TLS could not be set up with the server",
  ERR_HTTP2_ERROR:
    "the server does not speak gRPC over HTTP/2: this may be the address of the API or of a proxy",
};

const MOST_CAUSES = 8;

/** The error codes of an error, of its causes and of the errors it gathers. */
const codesOf = (error: unknown): readonly string[] => {
  const codes: string[] = [];
  const left: unknown[] = [error];
  for (let read = 0; read < MOST_CAUSES && left.length > 0; read += 1) {
    const next = left.shift();
    if (!Predicate.isObject(next)) {
      continue;
    }
    const code: unknown = Reflect.get(next, "code");
    if (typeof code === "string") {
      codes.push(code);
    }
    const errors: unknown = Reflect.get(next, "errors");
    left.push(
      Reflect.get(next, "cause"),
      ...(Array.isArray(errors) ? (errors as readonly unknown[]) : [])
    );
  }
  return codes;
};

/** The reason in plain words, or nothing when no error behind `error` has a code that is known. */
export const networkReason = (error: unknown): string | undefined => {
  for (const code of codesOf(error)) {
    if (CERTIFICATE.test(code)) {
      return `the certificate of the server was refused (${code})`;
    }
    const known = BY_CODE[code];
    if (known !== undefined) {
      return known;
    }
  }
};

const BY_STATUS: Readonly<Record<string, string>> = {
  unauthenticated: "the API key was refused",
  permission_denied: "the API key may not connect workers",
  unimplemented:
    "the server is no worker gateway: this may be the address of the API",
  deadline_exceeded: "the connection timed out",
};

/** Why a stream ended, in plain words, from its reason, its status and what the gateway said. */
export const closedReason = (closed: {
  readonly message: string;
  readonly reason?: string | undefined;
  readonly status: string;
}): string => {
  if (closed.reason !== undefined) {
    return closed.reason;
  }
  const known = BY_STATUS[closed.status];
  const said = closed.message === "" ? "" : closed.message;
  return [known, said].filter(Boolean).join(": ") || closed.status;
};
