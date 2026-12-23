/**
 * Why the network failed, in plain words. Every runtime says it in its own way: Node puts the code on the cause of
 * the error, Bun on the error, Deno only in its text. This module imports nothing.
 *
 * @module
 */

interface Reason {
  readonly code: RegExp;
  readonly text: RegExp;
  readonly words: string;
}

// The first that matches wins, so a certificate is told before the TLS it is part of.
const REASONS: readonly Reason[] = [
  {
    words: "the connection was refused",
    code: /^(?:ECONNREFUSED|ConnectionRefused)$/u,
    text: /ECONNREFUSED|connection refused/iu,
  },
  {
    words: "the host was not found",
    code: /^(?:ENOTFOUND|EAI_[A-Z]+)$/u,
    text: /ENOTFOUND|EAI_AGAIN|dns error|lookup address/iu,
  },
  {
    words: "the certificate of the server was not accepted",
    code: /CERT|SELF_SIGNED|UNABLE_TO_VERIFY/u,
    text: /certificate|UnknownIssuer/iu,
  },
  {
    words: "no secure connection could be made (TLS)",
    code: /^(?:EPROTO|ERR_SSL_\w+|ERR_TLS_\w+)$/u,
    text: /TLS handshake|SSL routines/iu,
  },
  {
    words: "the connection timed out",
    code: /^(?:ETIMEDOUT|UND_ERR_\w+_TIMEOUT)$/u,
    text: /ETIMEDOUT|TimeoutError|timed out/iu,
  },
  {
    words: "the network or the host cannot be reached",
    code: /^(?:ENETUNREACH|EHOSTUNREACH|ENETDOWN)$/u,
    text: /unreachable/iu,
  },
  {
    words: "the connection was closed before the answer was complete",
    code: /^(?:ECONNRESET|EPIPE|UND_ERR_SOCKET|ConnectionClosed)$/u,
    text: /ECONNRESET|connection (?:was )?(?:reset|closed)|socket hang up/iu,
  },
];

const MAX_DEPTH = 5;

/** An error, then the errors that caused it. */
const chainOf = (cause: unknown): readonly Record<string, unknown>[] => {
  const chain: Record<string, unknown>[] = [];
  let next: unknown = cause;
  while (
    typeof next === "object" &&
    next !== null &&
    chain.length < MAX_DEPTH
  ) {
    const error = next as Record<string, unknown>;
    chain.push(error);
    // Node tries every address of a host, and gives one error for each.
    next =
      error.cause ??
      (Array.isArray(error.errors) ? error.errors[0] : undefined);
  }
  return chain;
};

/**
 * Why a request failed, such as `the connection was refused (ECONNREFUSED)`. It never repeats the text of the error,
 * which can hold the whole URL.
 */
export const networkReason = (cause: unknown): string => {
  const chain = chainOf(cause);
  const codes = chain.flatMap(({ code }) =>
    typeof code === "string" ? [code] : []
  );
  for (const { code, words } of REASONS) {
    const found = codes.find((each) => code.test(each));
    if (found !== undefined) {
      return `${words} (${found})`;
    }
  }
  const texts = chain.map(({ name, message }) => `${name} ${message}`);
  return (
    REASONS.find(({ text }) => texts.some((each) => text.test(each)))?.words ??
    "the request got no answer"
  );
};

const HIDDEN = "<redacted>";
/** A shorter text is in a message by chance. The API key is longer. */
const MIN_SECRET = 6;

const isPlain = (value: object): boolean => {
  const proto: unknown = Object.getPrototypeOf(value);
  return Array.isArray(value) || proto === Object.prototype || proto === null;
};

/** The own fields of a value; an error has a text and a stack too, wherever the runtime keeps them. */
const fieldsOf = (value: object): readonly unknown[] => [
  ...Object.getOwnPropertyNames(value).map((key) => Reflect.get(value, key)),
  ...(value instanceof Error ? [value.message, value.stack] : []),
];

/** Whether a value surely holds none of the secrets. What cannot be looked into, such as a `Request`, may hold one. */
const isFree = (
  value: unknown,
  secrets: readonly string[],
  seen: Set<unknown>
): boolean => {
  if (typeof value === "string") {
    return !secrets.some((secret) => value.includes(secret));
  }
  if (typeof value !== "object" || value === null || seen.has(value)) {
    return true;
  }
  seen.add(value);
  return (
    (value instanceof Error || isPlain(value)) &&
    fieldsOf(value).every((field) => isFree(field, secrets, seen))
  );
};

const hide = (text: string, secrets: readonly string[]): string =>
  secrets.reduce((hidden, secret) => hidden.replaceAll(secret, HIDDEN), text);

/** A copy of an error with its texts, its code and its cause, and nothing else that could hold a secret. */
const copyWithout = (
  value: unknown,
  secrets: readonly string[],
  depth: number
): unknown => {
  if (!(value instanceof Error)) {
    return hide(String(value), secrets);
  }
  const copy = new Error(hide(value.message, secrets));
  const define = (key: string, given: unknown) =>
    Object.defineProperty(copy, key, {
      configurable: true,
      enumerable: key === "code",
      value: given,
      writable: true,
    });
  define("name", hide(value.name, secrets));
  define("stack", hide(value.stack ?? "", secrets));
  const { code } = value as { readonly code?: unknown };
  if (typeof code === "string" || typeof code === "number") {
    define("code", typeof code === "string" ? hide(code, secrets) : code);
  }
  if (value.cause !== undefined && depth < MAX_DEPTH) {
    define("cause", copyWithout(value.cause, secrets, depth + 1));
  }
  return copy;
};

/**
 * The error of a runtime or of a `fetch` of the user, to keep as a `cause`: the same error when it holds none of the
 * secrets, else a copy without them. A printed error shows its cause, and the cause may name what was sent.
 */
export const causeWithout = (
  cause: unknown,
  secrets: readonly string[]
): unknown => {
  const known = secrets.filter((secret) => secret.length >= MIN_SECRET);
  return isFree(cause, known, new Set()) ? cause : copyWithout(cause, known, 0);
};
