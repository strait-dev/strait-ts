import { Context, Effect, Layer } from "effect";

/** What happened in a call, for logs, traces and tests. @internal */
export type TelemetryEvent =
  | {
      readonly kind: "step_ran";
      readonly name: string;
      readonly branch: string;
      readonly attempt: number;
    }
  | {
      readonly kind: "step_saved";
      readonly name: string;
      readonly branch: string;
      readonly state: string;
    }
  | {
      readonly kind: "save_sent_again";
      readonly request: number;
      readonly delayMs: number;
    }
  | {
      readonly kind: "call_ended";
      readonly outcome: string;
      readonly met: number | undefined;
    };

/**
 * Where the core reports what a call did. The adapters: none (the default), the Effect logger, and in memory for
 * tests. Spans of the core use Effect tracing, so an OpenTelemetry layer of the customer exports them.
 *
 * @internal
 */
export const Telemetry: Context.Reference<TelemetryService> =
  Context.Reference<TelemetryService>("@strait/ts/workflow/Telemetry", {
    defaultValue: () => ({ emit: () => Effect.void }),
  });

/** The shape of the Telemetry port. @internal */
export interface TelemetryService {
  readonly emit: (event: TelemetryEvent) => Effect.Effect<void>;
}

/** Reports each event to the Effect logger, at debug level. @internal */
export const TelemetryLog: Layer.Layer<never> = Layer.succeed(Telemetry, {
  emit: (event) => Effect.logDebug("strait.workflow", event),
});

/** Keeps the events in a list, for tests. @internal */
export const telemetryInMemory = (): {
  readonly events: readonly TelemetryEvent[];
  readonly layer: Layer.Layer<never>;
} => {
  const events: TelemetryEvent[] = [];
  return {
    events,
    layer: Layer.succeed(Telemetry, {
      emit: (event) =>
        Effect.sync(() => {
          events.push(event);
        }),
    }),
  };
};
