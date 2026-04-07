import { describe, expect, test } from "bun:test";

import { withStrait } from "../src/ai/with-strait";
import type { RunContext } from "../src/authoring/job";

const mockRunContext: RunContext = {
  runId: "run_test",
  attempt: 1,
  signal: new AbortController().signal,
  logger: {
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
  },
  checkpoint: () => Promise.resolve(),
  reportProgress: () => Promise.resolve(),
  heartbeat: () => Promise.resolve(),
};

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
