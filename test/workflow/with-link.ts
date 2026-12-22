import { Clock, Context, Effect, Layer } from "effect";
import { Digest } from "effect/crypto";
import { workflowCode } from "../../src/workflow/authoring/engine";
import { executeCall } from "../../src/workflow/core/call";
import { RunLink } from "../../src/workflow/ports/run-link";
import type { TelemetryEvent } from "../../src/workflow/ports/telemetry";
import { telemetryInMemory } from "../../src/workflow/ports/telemetry";
import { ValueStore } from "../../src/workflow/ports/value-store";
import type * as Wire from "../../src/workflow/protocol/wire";
import type { AnyWorkflow, Drive } from "./drive";

/** What a test puts in the place of a port of the run: it gets the port of the in-memory Strait. */
export interface Overrides {
  readonly link?: (link: RunLink["Service"]) => Partial<RunLink["Service"]>;
  readonly store?: (
    store: ValueStore["Service"]
  ) => Partial<ValueStore["Service"]>;
}

/** One call of the workflow of a drive with changed ports, and what the call reported to telemetry. */
export const callWith = async (
  drive: Drive,
  workflow: AnyWorkflow,
  overrides: Overrides,
  over: Partial<Wire.Call> = {}
): Promise<{
  readonly events: readonly TelemetryEvent[];
  readonly outcome: Wire.Outcome;
}> => {
  const telemetry = telemetryInMemory();
  const program = Effect.gen(function* () {
    const services = yield* Layer.build(drive.strait.layer);
    const link = Context.get(services, RunLink);
    const store = Context.get(services, ValueStore);
    const context = services.pipe(
      Context.add(RunLink, RunLink.of({ ...link, ...overrides.link?.(link) })),
      Context.add(
        ValueStore,
        ValueStore.of({ ...store, ...overrides.store?.(store) })
      )
    );
    const received = yield* Clock.currentTimeMillis;
    return yield* executeCall(
      drive.nextCall(over),
      workflowCode(workflow),
      received
    ).pipe(Effect.provide(context));
  });
  const outcome = await Effect.runPromise(
    program.pipe(
      Effect.scoped,
      Effect.provide(Layer.merge(Digest.layerWebCrypto, telemetry.layer))
    )
  );
  return { outcome, events: telemetry.events };
};
