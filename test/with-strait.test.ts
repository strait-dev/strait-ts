import { describe, expect, test } from "bun:test";

import { withStrait } from "../src/ai/with-strait";
import { RunId } from "../src/client/ids";
import type { RunContext } from "../src/job/promise";
import { detachedRunContext } from "../src/job/promise";

const mockRunContext: RunContext = detachedRunContext({
  runId: RunId("run_test"),
  attempt: 1,
});

const mockModel = {
  specificationVersion: "v3" as const,
  provider: "test-provider",
  modelId: "test-model",
  defaultObjectGenerationMode: "json" as const,
  doGenerate: () => Promise.resolve({} as never),
  doStream: () => Promise.resolve({} as never),
};

describe("withStrait", () => {
  test("returns a LanguageModel object", () => {
    const wrapped = withStrait(mockModel as never, mockRunContext);
    expect(wrapped).toBeDefined();
    expect(typeof (wrapped as Record<string, unknown>).doGenerate).toBe(
      "function"
    );
    expect(typeof (wrapped as Record<string, unknown>).doStream).toBe(
      "function"
    );
  });

  test("wrapped model has same modelId as original", () => {
    const wrapped = withStrait(mockModel as never, mockRunContext);
    expect((wrapped as Record<string, unknown>).modelId).toBe("test-model");
  });

  test("wrapped model has same provider as original", () => {
    const wrapped = withStrait(mockModel as never, mockRunContext);
    expect((wrapped as Record<string, unknown>).provider).toBe("test-provider");
  });
});
