import { Effect } from "effect";
import { Digest } from "effect/crypto";
import { Hex } from "effect/encoding";
import { Limits } from "./limits";

const STEP_KEY_VERSION = "strait.workflow.step-key.v1";

const utf8 = new TextEncoder();

/** The UTF-8 bytes of a string. @internal */
export const utf8Bytes = (text: string): Uint8Array => utf8.encode(text);

/** The number of UTF-8 bytes of a string. @internal */
export const utf8Length = (text: string): number => utf8.encode(text).length;

/**
 * Where a step is: its branch path, its name, and how many steps of that name came before it in the same branch.
 *
 * @internal
 */
export interface StepId {
  readonly branch: string;
  readonly counter: number;
  readonly name: string;
}

/** A map key for a step id; not the step key of the protocol. @internal */
export const idString = (id: StepId): string =>
  `${id.counter}\u0000${id.branch}\u0000${id.name}`;

/**
 * The bytes that are hashed for a step: each part with its length in UTF-8 bytes in front, as 8 bytes big endian,
 * so no two steps have the same bytes.
 *
 * @internal
 */
export const hashedBytes = (id: StepId): Uint8Array => {
  const parts = [STEP_KEY_VERSION, id.branch, id.name, String(id.counter)].map(
    utf8Bytes
  );
  const size = parts.reduce((total, part) => total + 8 + part.length, 0);
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  let at = 0;
  for (const part of parts) {
    view.setBigUint64(at, BigInt(part.length));
    out.set(part, at + 8);
    at += 8 + part.length;
  }
  return out;
};

/**
 * The key of a step: the first 16 bytes of SHA-256 of {@link hashedBytes}, as 32 lower case hex digits. The same in
 * every client and in Strait.
 *
 * @internal
 */
export const stepKey = Effect.fn("strait.workflow.stepKey")(function* (
  id: StepId
) {
  const digest = yield* Digest.Digest;
  const sum = yield* digest.digest(Digest.sha256, hashedBytes(id));
  return Hex.encode(sum.subarray(0, 16));
});

/** `%` is written `%25`, `/` is `%2F` and `:` is `%3A` in a branch path. @internal */
export const escapePath = (part: string): string =>
  part.replaceAll("%", "%25").replaceAll("/", "%2F").replaceAll(":", "%3A");

/** The start of the branch paths of a group, up to the label: `<group name>:<counter>:`. @internal */
export const groupPath = (group: StepId): string => {
  const path = `${escapePath(group.name)}:${group.counter}:`;
  return group.branch === "" ? path : `${group.branch}/${path}`;
};

/** The branch path of one branch of a group. @internal */
export const branchPath = (group: StepId, label: string): string =>
  groupPath(group) + escapePath(label);

const isControl = (codePoint: number): boolean =>
  codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f);

const isSurrogate = (codeUnit: number): boolean =>
  codeUnit >= 0xd8_00 && codeUnit <= 0xdf_ff;

/**
 * Whether a text is 1 to `most` code points, valid Unicode (no lone surrogate), and without control characters. It
 * is not normalized: two ways to write one letter are two texts.
 *
 * @internal
 */
export const validText = (text: string, most: number): boolean => {
  if (text.length === 0) {
    return false;
  }
  let count = 0;
  for (const char of text) {
    const codePoint = char.codePointAt(0) ?? 0;
    if (isControl(codePoint) || (char.length === 1 && isSurrogate(codePoint))) {
      return false;
    }
    count += 1;
    if (count > most) {
      return false;
    }
  }
  return true;
};

/**
 * Whether a step, a label, a patch id or a slug may have this name. It takes any value, since JavaScript code may
 * pass one that is not a string.
 *
 * @internal
 */
export const validName = (name: unknown): boolean =>
  typeof name === "string" && validText(name, Limits.nameCharacters);

/** Whether a branch path fits its limit. @internal */
export const validBranch = (branch: string): boolean =>
  utf8Length(branch) <= Limits.branchPathBytes;
