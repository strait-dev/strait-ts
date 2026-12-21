import { Clock, Effect, Layer } from "effect";
import { Digest } from "effect/crypto";
import flowsFile from "../../contracts/protocol/workflow/v1/testdata/vectors/flows.json";
import type { StraitScript } from "../../src/workflow/adapters/in-memory-strait";
import { InMemoryStrait } from "../../src/workflow/adapters/in-memory-strait";
import { workflowCode } from "../../src/workflow/authoring/promise";
import type { WorkflowDefinition } from "../../src/workflow/authoring/types";
import { executeCall } from "../../src/workflow/core/call";
import type * as Wire from "../../src/workflow/protocol/wire";

/** The call at the top of flows.json, which every test call starts from. */
export const baseCall = flowsFile.call as unknown as Wire.Call;

/**
 * One run against the in-memory Strait: each `call()` sends the journal that Strait has now, as Strait does for the
 * next call of a run.
 */
export class Drive {
  readonly strait: InMemoryStrait;
  readonly outcomes: Wire.Outcome[] = [];
  private readonly over: Partial<Wire.Call>;

  constructor(
    options: {
      script?: StraitScript;
      journal?: readonly Wire.Row[];
      call?: Partial<Wire.Call>;
    } = {}
  ) {
    this.strait = new InMemoryStrait(
      options.script ?? {},
      options.journal ?? []
    );
    this.over = options.call ?? {};
  }

  /** Runs one call of the workflow and returns its outcome. */
  call(
    workflow: WorkflowDefinition<never, unknown>,
    over: Partial<Wire.Call> = {}
  ): Promise<Wire.Outcome> {
    const journal = this.strait.journal();
    const call: Wire.Call = {
      ...baseCall,
      journal,
      steps: journal.length,
      ...this.over,
      ...over,
    };
    const program = Effect.gen(function* () {
      const received = yield* Clock.currentTimeMillis;
      return yield* executeCall(call, workflowCode(workflow), received);
    }).pipe(
      // A test call is an entry point: it provides the in-memory Strait once.
      // @effect-diagnostics-next-line strictEffectProvide:off
      Effect.provide(
        this.strait.layer.pipe(Layer.provideMerge(Digest.layerWebCrypto))
      )
    );
    return Effect.runPromise(program).then((outcome) => {
      this.outcomes.push(outcome);
      return outcome;
    });
  }

  /** The save requests Strait got, parsed. */
  requests(): readonly Wire.SaveRequest[] {
    return this.strait.requests.map(
      (body) => JSON.parse(body) as Wire.SaveRequest
    );
  }
}
