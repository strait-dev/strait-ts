import type { Effect } from "effect";
import { Context } from "effect";
import type { StepsPage } from "../protocol/wire";
import type { LinkError } from "./link-error";

/** The answer to one save request, as it came. @internal */
export interface SaveAnswer {
  readonly body: string;
  readonly status: number;
}

/**
 * How one call reaches the step journal of its run: the save requests and the pages of the journal. The adapters
 * are HTTP (`/v2/sdk/runs/{run_id}/steps` with the run token), the worker stream, and the in-memory Strait. A save is
 * sent as its bytes, so a send again is the same bytes.
 *
 * @internal
 */
export class RunLink extends Context.Service<
  RunLink,
  {
    /** Sends one save request and returns the status and the body of the answer. Fails when no answer came. */
    readonly save: (body: string) => Effect.Effect<SaveAnswer, LinkError>;
    /** Reads a page of the journal: `after` a key, of the `parent` run for a cleanup call, or the waits `seen` after. */
    readonly steps: (query: StepsQuery) => Effect.Effect<StepsPage, LinkError>;
  }
>()("@strait/ts/workflow/RunLink") {}

/** The query of a page of a journal. @internal */
export interface StepsQuery {
  readonly after?: string;
  readonly of?: "parent";
  readonly seen?: number;
}
