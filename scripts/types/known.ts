/**
 * The list of known failures: what the type gates find today and a later phase removes. It may only get shorter.
 *
 * @module
 */
import { Schema } from "effect";

/**
 * What a gate found.
 *
 * @example
 * ```ts
 * const failure: Failure = { id: "step.race", state: "not-exact", place: "a.ts:3", detail: "" };
 * ```
 */
export interface Failure {
  readonly detail: string;
  readonly id: string;
  /** Where it is, as `file:line` of the repository. */
  readonly place: string;
  readonly state: string;
}

/**
 * The entries of `type-tests/known-failures.json`: the id of the failure, how it fails today, why, and the phase of
 * the 0.8.0 plan that removes it.
 *
 * @example
 * ```ts
 * const known = Schema.decodeUnknownEffect(Schema.fromJsonString(KnownFailures))(text);
 * ```
 */
export const KnownFailures = Schema.Array(
  Schema.Struct({
    id: Schema.String,
    state: Schema.String,
    why: Schema.String,
    until: Schema.String,
  })
);

/**
 * What is wrong between the known failures and the ones the gates found: a new failure, one that fails in another
 * way, one that is gone, or one listed twice.
 *
 * @example
 * ```ts
 * const problems = checkKnown([], [{ id: "a", state: "accepted", place: "a.ts:1", detail: "it compiles" }]);
 * ```
 */
export const checkKnown = (
  known: typeof KnownFailures.Type,
  failures: readonly Failure[]
): readonly string[] => {
  const states = new Map(known.map(({ id, state }) => [id, state]));
  const found = new Set(failures.map(({ id }) => id));
  const twice = known
    .filter((one, index) => known.findIndex(({ id }) => id === one.id) < index)
    .map(({ id }) => `[${id}] is in the list of known failures twice.`);
  const wrong = failures.flatMap(({ detail, id, place, state }) => {
    const before = states.get(id);
    if (before === state) {
      return [];
    }
    return before === undefined
      ? [`${place} [${id}] ${state}: ${detail}`]
      : [
          `${place} [${id}] is known as "${before}" and is now "${state}": ${detail}`,
        ];
  });
  const gone = known
    .filter(({ id }) => !found.has(id))
    .map(
      ({ id }) =>
        `[${id}] holds now. Remove it from type-tests/known-failures.json: the list may only get shorter.`
    );
  return [...twice, ...wrong, ...gone];
};
