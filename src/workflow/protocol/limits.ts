/**
 * The limits of workflow protocol 1.0 that a client keeps. They are those of
 * `contracts/protocol/workflow/v1/limits.json`, and `test/workflow/vectors.test.ts` compares the two.
 *
 * @internal
 */
export const Limits = {
  /** Start value of `limits.inline_bytes`: a larger result is uploaded. */
  inlineBytes: 32_768,
  /** No result, input or output is taken inline above this. */
  inlineBytesMax: 262_144,
  /** The largest value at all: 10 MiB. */
  valueBytes: 10_485_760,
  /** `type`, `message` and `data` of an error together. */
  errorBytes: 65_536,
  /** The body of one save. */
  saveRequestBytes: 1_048_576,
  /** The steps of one save. */
  saveRequestSteps: 100,
  /** The saves of one call without an answer. */
  savesInFlight: 8,
  /** The body of a call. */
  callBytes: 4_194_304,
  /** The most branches of one group a project may set. */
  branchesMax: 1000,
  /** A step name, a label, a slug, in code points. */
  nameCharacters: 255,
  /** A branch path, in bytes of UTF-8. */
  branchPathBytes: 2048,
  /** An event key, in code points. */
  eventKeyCharacters: 512,
  /** A code version. */
  codeVersionCharacters: 128,
  /** How deep a value nests. */
  jsonDepth: 100,
  /** A sleep or a timeout: 30 days. */
  waitMs: 2_592_000_000,
  /** The age of a signature, either way. */
  signatureWindowSeconds: 300,
  /** How long a handler remembers the claims it has seen. */
  duplicateMemorySeconds: 600,
  /** The first delay of a save that is sent again. It doubles. */
  saveRetryFirstMs: 100,
  /** The longest of these delays. */
  saveRetryMostMs: 5000,
  /** How long a client waits for one answer. */
  saveAnswerTimeoutMs: 10_000,
  /** A message of an outcome or a refusal, in code points. */
  messageCharacters: 1024,
  /** The largest integer of the wire. */
  maxInteger: 9_007_199_254_740_991,
} as const;

/** The protocol version this client speaks. @internal */
export const PROTOCOL_VERSION = "1.0";
