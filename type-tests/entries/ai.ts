/**
 * T7 for `@strait/ts/ai`, with `skipLibCheck: true`: the declarations of the AI SDK do not compile with
 * `exactOptionalPropertyTypes`, on any TypeScript, so no app that uses them can check its libraries.
 */
export type * as ai from "@strait/ts/ai";
