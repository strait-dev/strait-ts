import type { Effect } from "effect";
import { Context } from "effect";
import type { ValueRef } from "../protocol/wire";
import type { LinkError } from "./link-error";

/**
 * Where large values of a run go: a result, an input or an output above the inline limit of the call, as the bytes of
 * its JSON text. The adapters are HTTP (`/v2/sdk/runs/{run_id}/values`) and the in-memory Strait. The core checks the
 * size and the hash of what `download` gives.
 *
 * @internal
 */
export class ValueStore extends Context.Service<
  ValueStore,
  {
    /** Stores a value and returns its reference. */
    readonly upload: (value: Uint8Array) => Effect.Effect<ValueRef, LinkError>;
    /** Reads the bytes of a value. */
    readonly download: (ref: ValueRef) => Effect.Effect<Uint8Array, LinkError>;
  }
>()("@strait/ts/workflow/ValueStore") {}
