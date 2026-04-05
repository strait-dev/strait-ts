import { describe, expect, test } from "bun:test";

import { createOtelConfig } from "../src/otel";

describe("createOtelConfig", () => {
  test("returns default serviceName when not provided", () => {
    const config = createOtelConfig();
    expect(config.serviceName).toBe("strait-sdk");
  });

  test("uses custom serviceName when provided", () => {
    const config = createOtelConfig({ serviceName: "my-worker" });
    expect(config.serviceName).toBe("my-worker");
  });

  test("sets default trace and metrics endpoints", () => {
    const config = createOtelConfig();
    expect(config.traceEndpoint).toBe("http://localhost:4318/v1/traces");
    expect(config.metricsEndpoint).toBe("http://localhost:4318/v1/metrics");
  });

  test("merges custom resourceAttributes with SDK defaults", () => {
    const config = createOtelConfig({
      resourceAttributes: { "deployment.env": "staging" },
    });
    expect(config.resourceAttributes?.["sdk.name"]).toBe("@strait/ts");
    expect(config.resourceAttributes?.["sdk.language"]).toBe("typescript");
    expect(config.resourceAttributes?.["deployment.env"]).toBe("staging");
  });
});
