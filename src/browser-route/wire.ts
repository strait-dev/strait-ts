/**
 * What the browser route and the hooks of `@strait/react` say to each other. Both are built from this module, which
 * imports nothing, so the two sides cannot drift.
 *
 * - `POST <url>` with `{ slug, input }` triggers, and answers `201` with {@link TriggerAnswer}.
 * - `GET <url>?slug=...&run=...` answers an event stream of {@link RunWire}: the run as it is, then each change. It
 *   closes once the run has ended.
 * - `GET <url>?slug=...&run=...&text=default` answers an event stream of {@link TextWire}, or `204` when the run has
 *   ended.
 * - Every refusal is an {@link ErrorWire}.
 *
 * @module
 */

/** The names in the query of a read. */
export const Query = { run: "run", slug: "slug", text: "text" } as const;

/** The code of a run that ended with no declared error: failed, canceled, expired or timed out. */
export const RUN_FAILED = "strait.run_failed";
/** The code of a run whose output does not fit the output schema of its definition. */
export const INVALID_OUTPUT = "strait.invalid_output";

/** The body of a trigger. */
export interface TriggerBody {
  readonly input?: unknown;
  readonly slug: string;
}

/** The answer of a trigger. */
export interface TriggerAnswer {
  readonly id: string;
}

/** A run as the browser gets it. */
export interface RunWire {
  readonly attempt?: number;
  readonly error?: {
    readonly data?: unknown;
    readonly message: string;
    readonly type: string;
  };
  readonly id: string;
  readonly output?: unknown;
  readonly status: string;
}

/** A piece of the text of a run. */
export interface TextWire {
  readonly chunk?: string;
  readonly done?: boolean;
}

/** Why the route refused. */
export interface ErrorWire {
  readonly error: { readonly code: string; readonly message: string };
}
