/**
 * Whether this code runs in the page of a browser. This module imports nothing.
 *
 * @module
 */

/** What tells a page from a server: a document, and no Node, Bun or Deno below it, as jsdom in a test has. */
interface Globals {
  readonly document?: unknown;
  readonly process?:
    | { readonly versions?: { readonly node?: string } | undefined }
    | undefined;
}

/** Whether this code runs in the page of a browser, where everybody can read what it holds. */
export const isBrowser = (globals: Globals = globalThis as Globals): boolean =>
  globals.document !== undefined &&
  globals.process?.versions?.node === undefined;
