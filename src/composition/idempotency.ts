/** Any object that may carry HTTP headers. */
type HeaderCarrier = {
  readonly headers?: Readonly<Record<string, string>> | undefined;
};

/**
 * Configuration for {@link withIdempotency}.
 */
export type IdempotencyOptions = {
  /** Header name used to carry the idempotency key. */
  readonly headerName?: string | undefined;
};

/**
 * Returns a shallow-cloned input object with an idempotency header attached.
 *
 * @param input - The original request input.
 * @param key - The idempotency key value.
 * @param options - Optional header name override (defaults to `"Idempotency-Key"`).
 * @returns A new input object with the idempotency header merged in.
 *
 * @example
 * ```ts
 * const input = withIdempotency(
 *   { body: { payload: data } },
 *   "unique-key-123",
 * );
 * await client.triggerJob(input);
 * ```
 */
export const withIdempotency = <TInput extends HeaderCarrier>(
  input: TInput,
  key: string,
  options?: IdempotencyOptions
): TInput & { readonly headers: Readonly<Record<string, string>> } => {
  const headerName = options?.headerName ?? "Idempotency-Key";

  return {
    ...input,
    headers: {
      ...input.headers,
      [headerName]: key,
    },
  };
};
