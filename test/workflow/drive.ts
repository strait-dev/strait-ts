import { Clock, Effect, Layer } from "effect";
import { Digest } from "effect/crypto";
import flowsFile from "../../contracts/protocol/workflow/v1/testdata/vectors/flows.json";
import { serve } from "../../src/serve";
import type { StraitScript } from "../../src/workflow/adapters/in-memory-strait";
import { InMemoryStrait } from "../../src/workflow/adapters/in-memory-strait";
import type { AnyDeclaredError } from "../../src/workflow/authoring/declared";
import { workflowCode } from "../../src/workflow/authoring/engine";
import type { WorkflowDefinition } from "../../src/workflow/authoring/types";
import { executeCall } from "../../src/workflow/core/call";
import type * as Wire from "../../src/workflow/protocol/wire";
import { signV1 } from "../serve/harness";
import type { ExposedStrait, SeenRequest } from "./http-strait";
import { exposeStrait, STRAIT_API } from "./http-strait";
import { sendOnStream } from "./stream-gateway";

/** Any workflow of `defineWorkflow`, of either flavor. */
export type AnyWorkflow = WorkflowDefinition<
  string,
  never,
  unknown,
  readonly AnyDeclaredError[],
  unknown
>;

/** How a call reaches the code: the core called directly, `serve()` over HTTP, or a worker over its stream. */
export type Intake = "direct" | "http" | "stream";

/** The endpoint signing secret of the HTTP intake. */
export const WORKFLOW_SECRET = "whsec_workflow_test_secret";

/** The call at the top of flows.json, which every test call starts from. */
export const baseCall = flowsFile.call as unknown as Wire.Call;

/**
 * One run against the in-memory Strait: each `call()` sends the journal that Strait has now, as Strait does for the
 * next call of a run.
 */
export class Drive {
  readonly strait: InMemoryStrait;
  readonly outcomes: Wire.Outcome[] = [];
  readonly intake: Intake;
  private readonly digest: Layer.Layer<Digest.Digest>;
  /** The requests the fake Strait API saw, for the HTTP intake. */
  seen: readonly SeenRequest[] = [];
  private readonly over: Partial<Wire.Call>;
  private exposed: ExposedStrait | undefined;

  constructor(
    options: {
      script?: StraitScript;
      journal?: readonly Wire.Row[];
      call?: Partial<Wire.Call>;
      intake?: Intake;
      /** Hashes of the direct intake. WebCrypto by default, as in production. */
      digest?: Layer.Layer<Digest.Digest>;
    } = {}
  ) {
    this.strait = new InMemoryStrait(
      options.script ?? {},
      options.journal ?? []
    );
    this.over = options.call ?? {};
    this.intake = options.intake ?? "direct";
    this.digest = options.digest ?? Digest.layerWebCrypto;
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
      Effect.provide(this.strait.layer.pipe(Layer.provideMerge(this.digest)))
    );
  }

  /** Runs one call of the workflow and returns its outcome. */
  call(
    workflow: AnyWorkflow,
    over: Partial<Wire.Call> = {}
  ): Promise<Wire.Outcome> {
    return this.send(this.nextCall(over), workflow);
  }

  /** Runs this exact call of the workflow, through the intake of this drive, and returns its outcome. */
  async send(call: Wire.Call, workflow: AnyWorkflow): Promise<Wire.Outcome> {
    let outcome: Wire.Outcome;
    if (this.intake === "http") {
      outcome = await this.sendHttp(call, workflow);
    } else if (this.intake === "stream") {
      outcome = await this.sendStream(call, workflow);
    } else {
      outcome = await Effect.runPromise(this.program(call, workflow));
    }
    this.outcomes.push(outcome);
    return outcome;
  }

  /** This Strait behind the fake Strait API, once. */
  private async expose(): Promise<ExposedStrait> {
    if (this.exposed === undefined) {
      this.exposed = await exposeStrait(this.strait);
      this.seen = this.exposed.seen;
    }
    return this.exposed;
  }

  /** The signed request of a call, as Strait sends it to `serve()`. */
  async request(call: Wire.Call): Promise<Request> {
    const { token } = await this.expose();
    const body = JSON.stringify(call);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const headers: Record<string, string> = {
      "content-type": "application/vnd.strait.workflow-call+json",
      "x-run-id": call.run_id,
      "x-strait-timestamp": timestamp,
      "x-strait-signature": await signV1(
        WORKFLOW_SECRET,
        timestamp,
        call.run_id,
        body
      ),
      "x-run-token": token,
      "strait-idempotency-key": call.idempotency_key,
      ...(call.deadline === undefined
        ? {}
        : { "strait-deadline": call.deadline }),
    };
    return new Request("https://app.example.com/api/strait", {
      method: "POST",
      headers,
      body,
    });
  }

  /** One call through `serve()`, against the fake Strait API over HTTP. */
  private async sendHttp(
    call: Wire.Call,
    workflow: AnyWorkflow
  ): Promise<Wire.Outcome> {
    const handler = serve({
      workflows: [workflow],
      signingSecret: WORKFLOW_SECRET,
      apiUrl: STRAIT_API,
      codeVersion: call.code_version,
    });
    const response = await handler(await this.request(call));
    const text = await response.text();
    if (
      response.status !== 200 ||
      response.headers.get("content-type") !==
        "application/vnd.strait.workflow-outcome+json"
    ) {
      throw new Error(`serve() answered ${response.status}: ${text}`);
    }
    return JSON.parse(text) as Wire.Outcome;
  }

  /** One call to a worker over its stream: saves on the stream, the rest against the fake Strait API. */
  private async sendStream(
    call: Wire.Call,
    workflow: AnyWorkflow
  ): Promise<Wire.Outcome> {
    const { token, save } = await this.expose();
    const sent = await sendOnStream({
      call,
      workflow,
      token,
      save,
      apiUrl: STRAIT_API,
    });
    return sent.outcome;
  }

  /** The save requests Strait got, parsed. */
  requests(): readonly Wire.SaveRequest[] {
    return this.strait.requests.map(
      (body) => JSON.parse(body) as Wire.SaveRequest
    );
  }
}
