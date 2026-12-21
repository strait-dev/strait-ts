/**
 * Every item of a list operation, page after page, following only the `next_cursor` the server gives.
 *
 * @module
 */
import { Effect, Option, Stream } from "effect";
import type { StraitError } from "../client/errors";

/**
 * The page envelope of every list operation of v2.
 *
 * @example
 * ```ts
 * import type { Page } from "@strait/ts";
 *
 * const empty: Page<string> = { data: [], has_more: false };
 * ```
 */
export interface Page<T> {
  readonly data?: readonly T[] | null | undefined;
  readonly has_more?: boolean | undefined;
  readonly next_cursor?: string | undefined;
}

/** The input of a list operation: its query takes a `cursor`. */
export interface PagedInput {
  readonly query?: { readonly cursor?: string | undefined } | undefined;
}

const withCursor = <I extends PagedInput>(
  input: I | undefined,
  cursor: string | undefined
): I =>
  (cursor === undefined
    ? (input ?? {})
    : { ...input, query: { ...input?.query, cursor } }) as I;

/**
 * Reads every item of a list operation as a `Stream`. It asks for the next page only with the `next_cursor` of the
 * last one, and stops when `has_more` is false or no cursor comes back.
 */
export const paginateEffect = <I extends PagedInput, T, R>(
  list: (input: I) => Effect.Effect<Page<T>, StraitError, R>,
  input?: I
): Stream.Stream<T, StraitError, R> =>
  Stream.paginate<string | undefined, T, StraitError, R>(
    input?.query?.cursor,
    (cursor) =>
      list(withCursor(input, cursor)).pipe(
        Effect.map((page) => {
          const next =
            page.has_more === true && page.next_cursor !== undefined
              ? Option.some<string | undefined>(page.next_cursor)
              : Option.none<string | undefined>();
          return [page.data ?? [], next] as const;
        })
      )
  );
