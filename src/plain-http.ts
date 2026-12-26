/**
 * The one rule of the client, the run API and the worker for an address of Strait: `https://`, or plain `http://` for
 * this machine. The API key and the run tokens go to that address, so another host over plain `http://` needs a yes.
 *
 * @module
 */

const LOCAL_HOSTS: ReadonlySet<string> = new Set([
  "localhost",
  "127.0.0.1",
  "[::1]",
]);

/** How to say yes, for an error that refuses an address. */
export const ALLOW_HTTP_HINT =
  "Plain http:// is only for localhost, as it sends the API key without encryption. For Strait in a private network, set STRAIT_ALLOW_HTTP=true, or the option allowHttp: true";

/** Whether the URL names this machine. */
export const isLocal = (url: URL): boolean => LOCAL_HOSTS.has(url.hostname);

/** Whether an API key may be sent to the URL. */
export const isSafeAddress = (url: URL, allowHttp: boolean): boolean =>
  url.protocol === "https:" ||
  (url.protocol === "http:" && (allowHttp || isLocal(url)));
