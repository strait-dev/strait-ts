import { describe, expect, test } from "bun:test";

/**
 * Guards the public export surface of every package entry point. If you add,
 * remove, or rename a public export, update the matching list here in the same
 * PR — a failure here means the surface changed (intentionally or not).
 *
 * Imports the `bun`-field source so no build is required.
 */
const SURFACE: Record<
  string,
  { readonly path: string; readonly exports: readonly string[] }
> = {
  "@strait/ts": {
    path: "../src/index.ts",
    exports: [
      "DeclaredErrorTypeId",
      "DeploymentId",
      "ENDED_RUN_STATUSES",
      "EnvironmentId",
      "EventSourceId",
      "JobId",
      "PipelineId",
      "ProjectId",
      "RUN_STATUSES",
      "RunId",
      "SDK_ERROR_CODES",
      "SERVER_ERROR_CODES",
      "SIGNATURE_TOLERANCE_SECONDS",
      "ScheduleId",
      "ServeConfigError",
      "SignatureRefusal",
      "StandardSchemaValidationError",
      "StraitError",
      "WorkerId",
      "WorkflowError",
      "WorkflowId",
      "createClient",
      "createPipelineRequest",
      "createRunContextFromClient",
      "customSchema",
      "defineError",
      "defineJob",
      "definePipeline",
      "defineWorkflow",
      "detachedRunContext",
      "errorLink",
      "isRunEnded",
      "isStandardSchema",
      "jobEndpointUrl",
      "register",
      "registerPipeline",
      "registerWorkflows",
      "resolveCodeVersion",
      "serve",
      "standardSchema",
      "straitError",
      "syncJobs",
      "valibotSchema",
      "verifyRequest",
      "zodSchema",
    ],
  },
  "@strait/ts/effect": {
    path: "../src/effect/index.ts",
    exports: [
      "DeploymentId",
      "ENDED_RUN_STATUSES",
      "EnvironmentId",
      "EventSourceId",
      "HandlerFailed",
      "JobId",
      "PipelineId",
      "ProjectId",
      "RUN_STATUSES",
      "RunApi",
      "RunId",
      "SDK_ERROR_CODES",
      "SERVER_ERROR_CODES",
      "ScheduleId",
      "StraitClient",
      "StraitError",
      "WorkerId",
      "WorkflowError",
      "WorkflowId",
      "clientLayer",
      "createPipelineRequest",
      "defineError",
      "defineJob",
      "definePipeline",
      "defineWorkflow",
      "effectSchema",
      "errorLink",
      "executeAttempt",
      "httpRunApiLayer",
      "inputJsonSchema",
      "isRunEnded",
      "isStraitError",
      "jobEndpointUrl",
      "makeClient",
      "makeHttpRunApi",
      "makeMemoryRunApi",
      "register",
      "registerWorkflows",
      "resolveCodeVersion",
      "runJob",
      "straitError",
      "syncJobs",
    ],
  },
  "@strait/ts/node": {
    path: "../src/node/index.ts",
    exports: [
      "createClientFromEnv",
      "createRecordingFetch",
      "createReplayFetch",
      "readStraitEnv",
      "registerFromEnv",
      "writeBundle",
    ],
  },
  "@strait/ts/serve": {
    path: "../src/serve/index.ts",
    exports: [
      "DeclaredErrorTypeId",
      "SIGNATURE_TOLERANCE_SECONDS",
      "ServeConfigError",
      "SignatureRefusal",
      "serve",
      "verifyRequest",
    ],
  },
  "@strait/ts/serve/cloudflare": {
    path: "../src/serve/cloudflare.ts",
    exports: ["toCloudflareHandler"],
  },
  "@strait/ts/serve/lambda": {
    path: "../src/serve/lambda.ts",
    exports: ["toLambdaHandler"],
  },
  "@strait/ts/serve/express": {
    path: "../src/serve/express.ts",
    exports: ["toExpressHandler"],
  },
  "@strait/ts/serve/next-pages": {
    path: "../src/serve/next-pages.ts",
    exports: ["toNextPagesHandler"],
  },
  "@strait/ts/serve/sveltekit": {
    path: "../src/serve/sveltekit.ts",
    exports: ["toSvelteKitHandler"],
  },
  "@strait/ts/serve/fastify": {
    path: "../src/serve/fastify.ts",
    exports: ["toFastifyPlugin"],
  },
  "@strait/ts/worker": {
    path: "../src/worker/index.ts",
    exports: [
      "DeclaredErrorTypeId",
      "PROTOCOL_VERSION",
      "WorkerError",
      "createWorker",
      "defineTool",
    ],
  },
  "@strait/ts/testing": {
    path: "../src/testing/index.ts",
    exports: ["TestEngineError", "testJob", "testWorkflow"],
  },

  "@strait/ts/ai": {
    path: "../src/ai/index.ts",
    exports: ["createStraitProvider", "withStrait"],
  },
  "@strait/ts/otel": { path: "../src/otel.ts", exports: ["createOtelConfig"] },
};

describe("public API surface", () => {
  for (const [name, { path, exports }] of Object.entries(SURFACE)) {
    test(`${name} exports are unchanged`, async () => {
      const mod = await import(path);
      expect(Object.keys(mod).sort()).toEqual([...exports]);
    });
  }
});
