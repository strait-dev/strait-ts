/**
 * Reads the body of a call up to a limit. A caller says what it likes in `Content-Length`, or nothing at all, so the
 * bytes are counted while they arrive.
 *
 * @module
 */
import { Effect, Stream } from "effect";

/** One array with the bytes of all chunks. */
export const concat = (chunks: readonly Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(
    chunks.reduce((size, chunk) => size + chunk.length, 0)
  );
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
};

const UNREADABLE = "unreadable" as const;
const TOO_LARGE = "too_large" as const;

/** The bytes of the body, or why there are none. What comes after `most` bytes is not read. */
export const readAtMost = Effect.fnUntraced(function* (
  request: Request,
  most: number
) {
  if (Number(request.headers.get("content-length") ?? "0") > most) {
    return yield* Effect.fail(TOO_LARGE);
  }
  const { body } = request;
  if (body === null) {
    return new Uint8Array();
  }
  if (request.bodyUsed || body.locked) {
    return yield* Effect.fail(UNREADABLE);
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  yield* Stream.fromReadableStream({
    evaluate: () => body,
    onError: () => UNREADABLE,
  }).pipe(
    Stream.runForEach((chunk) => {
      size += chunk.length;
      if (size > most) {
        return Effect.fail(TOO_LARGE);
      }
      chunks.push(chunk);
      return Effect.void;
    })
  );
  return concat(chunks);
});
