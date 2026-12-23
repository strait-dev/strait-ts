/**
 * Whether this code runs in a browser. This module imports nothing.
 *
 * @module
 */

/**
 * What tells a browser from a server: a document, or the scope of a Web Worker and the name every browser gives itself,
 * since Cloudflare and Deno have that scope too. And no Node or Bun below it, as jsdom in a test has.
 */
interface Globals {
  readonly document?: unknown;
  readonly navigator?: { readonly userAgent?: string } | undefined;
  readonly process?:
    | { readonly versions?: { readonly node?: string } | undefined }
    | undefined;
  readonly WorkerGlobalScope?: unknown;
}

/** Whether this code runs in a browser, in a page or a Web Worker, where everybody can read what it holds. */
export const isBrowser = (globals: Globals = globalThis as Globals): boolean =>
  (globals.document !== undefined ||
    (globals.WorkerGlobalScope !== undefined &&
      globals.navigator?.userAgent?.startsWith("Mozilla/") === true)) &&
  globals.process?.versions?.node === undefined;
