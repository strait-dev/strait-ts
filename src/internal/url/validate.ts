/**
 * URL validation helpers used across the SDK to enforce safe schemes on
 * outbound and configured URLs.
 *
 * The Strait SDK refuses to send credentials or signed payloads over
 * cleartext channels. These helpers centralise that policy so every
 * URL-accepting surface (`baseUrl`, worker gRPC `baseUrl`, server-bound
 * callback URLs like `notifyUrl` / `endpointUrl`) applies the same rules.
 */

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

const isLocalHost = (hostname: string): boolean =>
  LOCAL_HOSTS.has(hostname) || hostname.startsWith("[::1");

/** Result of {@link parseSafeUrl}. */
export type SafeUrlResult =
  | { readonly ok: true; readonly url: URL }
  | { readonly ok: false; readonly reason: string };

/**
 * Parses a string and returns it as a {@link URL} only when its scheme is
 * `https:` or `http:` against a recognised loopback host.
 */
export const parseSafeUrl = (value: string): SafeUrlResult => {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return { ok: false, reason: "is not a valid URL" };
  }

  if (parsed.protocol === "https:") {
    return { ok: true, url: parsed };
  }

  if (parsed.protocol === "http:" && isLocalHost(parsed.hostname)) {
    return { ok: true, url: parsed };
  }

  return {
    ok: false,
    reason: `must use https:// (http:// is only allowed for localhost), got ${parsed.protocol}//${parsed.hostname}`,
  };
};

/**
 * Throws when `value` is not an `https://` URL (or an `http://` URL pointing
 * to a recognised loopback host).
 *
 * Used at every SDK boundary that forwards a URL to the Strait control
 * plane — callback URLs, registration endpoints, worker transports — so a
 * misconfigured caller cannot trigger a plaintext or `file://` connection.
 */
export const assertHttpsUrl = (value: string, field: string): void => {
  const result = parseSafeUrl(value);
  if (!result.ok) {
    throw new Error(`${field} ${result.reason}`);
  }
};

/**
 * Throws when `path` is not a safe relative URL path — i.e. when it does
 * not begin with a single `/`, or when it begins with `//` (which the URL
 * parser treats as a protocol-relative reference and could override the
 * base host).
 */
export const assertSafePath = (path: string): void => {
  if (path.length === 0 || path[0] !== "/") {
    throw new Error(
      `HTTP path must start with '/' (got ${JSON.stringify(path)})`
    );
  }
  if (path[1] === "/") {
    throw new Error(
      `HTTP path must not start with '//' (would override base host): ${JSON.stringify(path)}`
    );
  }
};
