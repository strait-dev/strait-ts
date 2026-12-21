/**
 * The rules of worker protocol 1.0 that a `.proto` file cannot hold: the version, the limits and
 * what a worker does for each error code. They mirror the gateway's `internal/workers/protocol`
 * package of the pinned strait commit (`contracts/pin.json`).
 *
 * @module
 */
import { ErrorCode } from "./_generated/worker/v1/worker_pb";

/**
 * The protocol version this SDK speaks, as `major.minor`.
 *
 * @example
 * ```ts
 * import { PROTOCOL_VERSION } from "@strait/ts/worker";
 *
 * console.log(`worker protocol ${PROTOCOL_VERSION}`);
 * ```
 */
export const PROTOCOL_VERSION = "1.0";

/** The language this SDK reports in its registration. */
export const SDK_LANGUAGE = "typescript";

/** The limits of protocol 1.0, from the gateway's `limits.go` and `stream.go`. */
const CUT_CHARACTER = /\uFFFD$/u;

export const Limits = {
  /** The largest output a result carries inline. A larger one is uploaded and goes by reference. */
  inlineOutputBytes: 1024 * 1024,
  /** The largest value the SDK uploads (`strait.value_too_large` above it). */
  valueBytes: 10 * 1024 * 1024,
  /** The longest error text the gateway keeps; the SDK cuts longer text with {@link TRUNCATION_MARKER}. */
  errorMessageBytes: 8192,
  /** The most calls one worker holds at once. */
  credits: 1024,
  /** The longest worker id, run id or assignment id. */
  idBytes: 128,
  /** How long a worker waits for a `connection_token` before it asks again. */
  tokenRetryMs: 10_000,
  /** How long a worker waits for `drain_confirmed`; an older gateway sends none. */
  drainConfirmMs: 5000,
  /** The most tools one worker serves. */
  tools: 128,
  /** The longest description of a tool, in bytes. */
  toolDescriptionBytes: 4 * 1024,
  /** The largest input schema of a tool, in bytes. */
  toolSchemaBytes: 64 * 1024,
  /** How deep an input schema of a tool may nest. */
  toolSchemaDepth: 64,
  /** The most hidden fields of a tool. */
  toolHiddenFields: 64,
  /** The longest hidden field pointer, in bytes. */
  toolHiddenFieldBytes: 512,
  /** The largest tool catalog, in bytes. */
  toolCatalogBytes: 512 * 1024,
  /** The longest timeout of a tool, the same as for an attempt of a job. */
  toolTimeoutMs: 24 * 60 * 60 * 1000,
} as const;

/** The text the gateway, and this SDK, put at the end of a text cut at its byte limit. */
export const TRUNCATION_MARKER = "...[truncated]";

/**
 * What a worker does when the gateway refuses something with an error code:
 *
 * - `stop`: the worker stops with a typed error; connecting again cannot help.
 * - `stop_unless_retry_after`: stop, unless the refusal has `retry_after_ms`; then wait that long and connect again.
 * - `reconnect`: connect again with backoff.
 * - `drop_message`: do not send the refused message again; the stream stays open.
 * - `drop_call`: forget the call; Strait gave it to another attempt or ended it.
 */
export type ErrorAction =
  | "stop"
  | "stop_unless_retry_after"
  | "reconnect"
  | "drop_message"
  | "drop_call";

/** What the SDK does for one error code, and the fix it tells the person who runs the worker. */
export interface ErrorRule {
  readonly action: ErrorAction;
  /** The stable code of the SDK's error, the lower-case name of the protocol's code. */
  readonly code: string;
  /** What to do about it. */
  readonly fix: string;
  /** What went wrong, for a person. */
  readonly what: string;
}

const rule = (
  code: string,
  action: ErrorAction,
  what: string,
  fix: string
): ErrorRule => ({ code, action, what, fix });

/**
 * The error table of protocol 1.0, in the order of the `.proto` file. It follows `errors.go` of the
 * gateway: the same codes, the same choice to stop or to connect again.
 */
export const ERROR_RULES: ReadonlyMap<ErrorCode, ErrorRule> = new Map([
  [
    ErrorCode.AUTH_FAILED,
    rule(
      "auth_failed",
      "stop",
      "The gateway refused the API key",
      "Check that STRAIT_API_KEY is an active key with the workers:connect scope"
    ),
  ],
  [
    ErrorCode.CREDENTIAL_ENDED,
    rule(
      "credential_ended",
      "stop",
      "The API key of the open stream was revoked or expired",
      "Start the worker again with a new API key"
    ),
  ],
  [
    ErrorCode.VERSION_INVALID,
    rule(
      "version_invalid",
      "stop",
      "The gateway could not read the protocol version of this SDK",
      "Upgrade @strait/ts to the latest version"
    ),
  ],
  [
    ErrorCode.UPGRADE_REQUIRED,
    rule(
      "upgrade_required",
      "stop",
      "This SDK speaks a protocol version the gateway no longer accepts",
      "Upgrade @strait/ts to a version that speaks the minimum version of the gateway or later"
    ),
  ],
  [
    ErrorCode.SERVER_OLDER,
    rule(
      "server_older",
      "stop",
      "This SDK speaks a newer protocol version than the gateway",
      "Upgrade the Strait server, or use a version of @strait/ts that speaks the maximum version of the gateway"
    ),
  ],
  [
    ErrorCode.QUOTA_EXCEEDED,
    rule(
      "quota_exceeded",
      "stop_unless_retry_after",
      "A worker connection limit of the project or of the key is reached",
      "Stop other workers of the project, or raise the limit of the project"
    ),
  ],
  [
    ErrorCode.INVALID_MESSAGE,
    rule(
      "invalid_message",
      "drop_message",
      "The gateway refused a message of the worker as malformed",
      "Upgrade @strait/ts; report the field to Strait if it persists"
    ),
  ],
  [
    ErrorCode.OUTPUT_TOO_LARGE,
    rule(
      "output_too_large",
      "drop_message",
      "The output of a result is larger than Strait accepts, and the run failed",
      "Return a smaller output"
    ),
  ],
  [
    ErrorCode.STALE_ASSIGNMENT,
    rule(
      "stale_assignment",
      "drop_call",
      "The message is about a call the worker no longer holds",
      "Nothing: Strait gave the call to another attempt or ended it"
    ),
  ],
  [
    ErrorCode.WORKER_ID_IN_USE,
    rule(
      "worker_id_in_use",
      "stop",
      "Another live worker has this worker id",
      "Give each worker process its own workerId"
    ),
  ],
  [
    ErrorCode.STREAM_STALLED,
    rule(
      "stream_stalled",
      "reconnect",
      "The gateway closed the stream because the worker stopped reading it or sending heartbeats",
      "Nothing: the worker connects again"
    ),
  ],
  [
    ErrorCode.UNAVAILABLE,
    rule(
      "unavailable",
      "reconnect",
      "The gateway cannot serve the worker now",
      "Nothing: the worker connects again"
    ),
  ],
  [
    ErrorCode.DRAINING,
    rule(
      "draining",
      "reconnect",
      "The gateway is shutting down",
      "Nothing: the worker connects again and reaches another gateway"
    ),
  ],
  [
    ErrorCode.DISCONNECTED,
    rule(
      "disconnected",
      "reconnect",
      "A person disconnected the worker",
      "Nothing: the worker connects again"
    ),
  ],
]);

const UNKNOWN_RULE = rule(
  "unavailable",
  "reconnect",
  "The stream ended without an error code",
  "Nothing: the worker connects again"
);

/** The rule of an error code. A code this SDK does not know is handled as a lost connection. */
export const ruleOf = (code: ErrorCode): ErrorRule =>
  ERROR_RULES.get(code) ?? UNKNOWN_RULE;

const ENCODER = new TextEncoder();
const DECODER = new TextDecoder();

/**
 * Cuts `text` to at most `maxBytes` UTF-8 bytes, marker included, at a character boundary, the way
 * the gateway does.
 */
export const truncateText = (text: string, maxBytes: number): string => {
  const bytes = ENCODER.encode(text);
  if (bytes.length <= maxBytes) {
    return text;
  }
  const room = maxBytes - ENCODER.encode(TRUNCATION_MARKER).length;
  if (room <= 0) {
    return TRUNCATION_MARKER.slice(0, maxBytes);
  }
  // A decoder in non-fatal mode turns a cut character into U+FFFD; drop it.
  const cut = DECODER.decode(bytes.subarray(0, room)).replace(
    CUT_CHARACTER,
    ""
  );
  return `${cut}${TRUNCATION_MARKER}`;
};
