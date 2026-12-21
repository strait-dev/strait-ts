import { Clock, Effect, Layer } from "effect";
import { Digest } from "effect/crypto";
import flowsFile from "../../contracts/protocol/workflow/v1/testdata/vectors/flows.json";
import type { StraitScript } from "../../src/workflow/adapters/in-memory-strait";
import { InMemoryStrait } from "../../src/workflow/adapters/in-memory-strait";
import type { AnyDeclaredError } from "../../src/workflow/authoring/declared";
import { workflowCode } from "../../src/workflow/authoring/promise";
import type { WorkflowDefinition } from "../../src/workflow/authoring/types";
import { executeCall } from "../../src/workflow/core/call";
import type * as Wire from "../../src/workflow/protocol/wire";

/** Any workflow of `defineWorkflow`. */
export type AnyWorkflow = WorkflowDefinition<
  never,
  unknown,
  readonly AnyDeclaredError[]
>;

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

  /** The next call of the run: the journal Strait has now, with the fields of `over`. */
  nextCall(over: Partial<Wire.Call> = {}): Wire.Call {
    const journal = this.strait.journal();
    return {
      ...baseCall,
      journal,
      steps: journal.length,
      ...this.over,
      ...over,
    };
  }

  /** One call of the workflow as an effect, against this Strait. */
  program(call: Wire.Call, workflow: AnyWorkflow): Effect.Effect<Wire.Outcome> {
    return Effect.gen(function* () {
      const received = yield* Clock.currentTimeMillis;
      return yield* executeCall(call, workflowCode(workflow), received);
    }).pipe(
      // A test call is an entry point: it provides the in-memory Strait once.
      // @effect-diagnostics-next-line strictEffectProvide:off
      Effect.provide(
        this.strait.layer.pipe(Layer.provideMerge(Digest.layerWebCrypto))
      )
    );
  }

  /** Runs one call of the workflow and returns its outcome. */
  call(
    workflow: AnyWorkflow,
    over: Partial<Wire.Call> = {}
  ): Promise<Wire.Outcome> {
    return this.send(this.nextCall(over), workflow);
  }

  /** Runs this exact call of the workflow and returns its outcome. */
  send(call: Wire.Call, workflow: AnyWorkflow): Promise<Wire.Outcome> {
    return Effect.runPromise(this.program(call, workflow)).then((outcome) => {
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
