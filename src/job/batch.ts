/**
 * What the run of a job with a `batch` gets: Strait puts the inputs of the triggers it collected in `{ "items": [...] }`.
 * A run that was not started by a collected trigger, such as one of a schedule or of `step.invoke`, has one input as it
 * is, and the handler gets a list of one.
 *
 * @module
 */
import { Predicate } from "effect";
import type {
  StandardIssue,
  StandardResult,
  StandardSchemaV1,
} from "../standard-schema";

type Checked = StandardResult<readonly unknown[]>;

/** The items of a collected payload, or `undefined` for a payload that is one input. */
const itemsOf = (payload: unknown): readonly unknown[] | undefined =>
  Predicate.hasProperty(payload, "items") &&
  Array.isArray(payload.items) &&
  Object.keys(payload).length === 1
    ? payload.items
    : undefined;

/** The schema of a collected payload, from the schema of one input: it gives the list of inputs. */
export const listOf = (
  schema: StandardSchemaV1<unknown, unknown>
): StandardSchemaV1<unknown, readonly unknown[]> => {
  const check = (value: unknown) =>
    Promise.resolve(schema["~standard"].validate(value));
  const one = (payload: unknown): Promise<Checked> =>
    check(payload).then((result) =>
      result.issues === undefined ? { value: [result.value] } : result
    );
  const all = (items: readonly unknown[]): Promise<Checked> =>
    Promise.all(items.map(check)).then((results) => {
      const values: unknown[] = [];
      const issues: StandardIssue[] = [];
      for (const [index, result] of results.entries()) {
        if (result.issues === undefined) {
          values.push(result.value);
        } else {
          issues.push(
            ...result.issues.map((issue) => ({
              ...issue,
              path: ["items", index, ...(issue.path ?? [])],
            }))
          );
        }
      }
      return issues.length === 0 ? { value: values } : { issues };
    });
  return {
    "~standard": {
      version: 1,
      vendor: "strait",
      validate: (payload) => {
        const items = itemsOf(payload);
        if (items === undefined) {
          return one(payload);
        }
        // One input may itself have the shape { items: [...] }: then the list is not of inputs.
        return all(items).then((collected) =>
          collected.issues === undefined
            ? collected
            : one(payload).then((single) =>
                single.issues === undefined ? single : collected
              )
        );
      },
    },
  };
};

/** The jobs with a `batch`, each with the schema of what Strait sends it. */
const collecting = new WeakMap<object, StandardSchemaV1<unknown, unknown>>();

/** Says that Strait sends a job collected payloads, which this schema takes. */
export const collects = (
  job: object,
  schema: StandardSchemaV1<unknown, unknown>
): void => {
  collecting.set(job, schema);
};

/** The schema of what Strait sends a job, when it is not that of one input. */
export const receivedBy = (
  job: object
): StandardSchemaV1<unknown, unknown> | undefined => collecting.get(job);
